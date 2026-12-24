import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { MachineContextStore } from '../lib/store.js'
import { createMachineContextTool, dispatchMachineContext } from '../lib/tool.js'

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-tool-'))
  const store = new MachineContextStore({ dataFile: join(dir, 'machines.json') })
  store.upsert({
    name: 'A',
    hostname: 'desk-win11',
    role: 'local',
    purpose: 'daily dev',
    notes: 'do not put build output on D:',
    access: [
      { protocol: 'ssh', port: '22', user: 'dev', alias: 'homelab', authRef: 'SSH_HOMELAB' },
      { protocol: 'smb', port: '445', user: '', alias: '', authRef: '' },
    ],
    custom: [{ key: '备份说明', text: 'use backup script' }],
  })
  store.upsert({
    name: 'B',
    hostname: 'server-01',
    role: 'server',
    custom: [],
  })
  const deps = {
    store,
    getHostname: () => 'desk-win11',
    describeCredential: async ref => ref === 'SSH_HOMELAB'
      ? { configured: true, source: 'store' }
      : { configured: false, writable: true },
    detectFacts: async () => ({
      hostname: 'desk-win11',
      role: 'laptop',
      os: 'Arch Linux',
      cpu: 'Example CPU',
      storage: [{ mount: '/', device: 'nvme0n1p1', model: 'Example SSD', capacity: '1 TB', media: 'nvme', usage: '' }],
      custom: [{ key: '电池', label: '电池', value: '98%', text: '98%' }],
    }),
  }
  return { dir, store, deps }
}

test('list returns only machine index fields and current marker', async () => {
  const { dir, deps } = setup()
  try {
    const result = await dispatchMachineContext({ action: 'list' }, deps)
    assert.equal(result.ok, true)
    assert.equal(result.currentMachine, 'A')
    assert.deepEqual(result.machines.find(m => m.name === 'A'), { name: 'A', hostname: 'desk-win11', isCurrent: true, role: 'local' })
    const b = result.machines.find(m => m.name === 'B')
    assert.deepEqual(b, { name: 'B', hostname: 'server-01', role: 'server' })
    assert.equal(JSON.stringify(result).includes('do not put build output'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('keys lists only filled built-in fields plus custom keys, without values', async () => {
  const { dir, deps } = setup()
  try {
    const result = await dispatchMachineContext({ action: 'keys', machine: 'A' }, deps)
    assert.equal(result.ok, true)
    const keys = result.fields.map(field => field.key)
    assert.deepEqual(keys, ['name', 'hostname', 'role', 'purpose', 'access', 'notes', '备份说明'])
    assert.equal(JSON.stringify(result).includes('do not put build output'), false)
    assert.equal(JSON.stringify(result).includes('backup script'), false)
    const field = result.fields.find(item => item.key === '备份说明')
    assert.equal(field.kind, 'custom')
    assert.equal(field.label, '备份说明')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('get returns one built-in field, and access carries credential configured status without value', async () => {
  const { dir, deps } = setup()
  try {
    const notes = await dispatchMachineContext({ action: 'get', machine: 'A', key: 'notes' }, deps)
    assert.equal(notes.ok, true)
    assert.equal(notes.value, 'do not put build output on D:')

    const access = await dispatchMachineContext({ action: 'get', machine: 'A', key: 'access' }, deps)
    assert.equal(access.ok, true)
    assert.equal(access.value[0].authRef, 'SSH_HOMELAB')
    assert.equal(access.value[0].authRefConfigured, true)
    assert.equal('secret' in access.value[0], false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('get returns a single custom field, and all_custom returns all fallback text fields', async () => {
  const { dir, deps } = setup()
  try {
    const one = await dispatchMachineContext({ action: 'get', machine: 'A', key: '备份说明' }, deps)
    assert.equal(one.ok, true)
    assert.equal(one.value, 'use backup script')
    assert.equal(one.custom, true)

    const all = await dispatchMachineContext({ action: 'all_custom', machine: 'A' }, deps)
    assert.equal(all.ok, true)
    assert.deepEqual(all.fields, [{ key: '备份说明', text: 'use backup script' }])

    const none = await dispatchMachineContext({ action: 'all_custom', machine: 'B' }, deps)
    assert.equal(none.ok, true)
    assert.deepEqual(none.fields, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('unknown machine/key/action produce clear errors', async () => {
  const { dir, deps } = setup()
  try {
    const unknownMachine = await dispatchMachineContext({ action: 'keys', machine: 'Z' }, deps)
    assert.equal(unknownMachine.ok, false)
    assert.match(unknownMachine.error, /A、B/u)

    const unknownKey = await dispatchMachineContext({ action: 'get', machine: 'A', key: 'nope' }, deps)
    assert.equal(unknownKey.ok, false)

    const emptyField = await dispatchMachineContext({ action: 'get', machine: 'A', key: 'forbidden' }, deps)
    assert.equal(emptyField.ok, false)

    const badAction = await dispatchMachineContext({ action: 'nope' }, deps)
    assert.equal(badAction.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tool definition exposes bounded actions and returns json text', async () => {
  const { dir, deps } = setup()
  try {
    const tool = createMachineContextTool(deps)
    assert.equal(tool.name, 'machine_context')
    assert.deepEqual(tool.parameters.properties.action.enum, ['list', 'services', 'all_services', 'find_service', 'keys', 'get', 'all_custom', 'detect', 'remote_facts', 'save', 'save_service', 'delete_service', 'save_remote_credential', 'discard_remote_credential'])
    assert.deepEqual(tool.parameters.required, ['action'])
    assert.equal(tool.parameters.additionalProperties, false)
    const result = await tool.execute({ action: 'get', machine: 'A', key: 'purpose' })
    assert.equal(typeof result.text, 'string')
    assert.equal(JSON.parse(result.text).value, 'daily dev')
    assert.equal(tool.output.render({}, result)[0].type, 'text')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detect action returns rigid local facts including custom script results', async () => {
  const { dir, deps } = setup()
  try {
    const result = await dispatchMachineContext({ action: 'detect' }, deps)
    assert.equal(result.ok, true)
    assert.equal(result.facts.hostname, 'desk-win11')
    assert.equal(result.facts.storage[0].model, 'Example SSD')
    assert.equal(result.facts.custom[0].key, '电池')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('all_services lists services across machines and find_service locates the machine', async () => {
  const { dir, store, deps } = setup()
  try {
    const machines = store.read().machines
    const a = machines.find(machine => machine.name === 'A')
    const b = machines.find(machine => machine.name === 'B')
    store.upsertService(a.id, {
      name: 'jellyfin',
      kind: 'http',
      protocol: 'http',
      port: '8096',
      endpoint: 'http://192.168.1.20:8096',
      description: 'media server',
      authMode: 'own',
      authRef: 'JELLYFIN_TOKEN',
    })
    store.upsertService(a.id, { name: 'piscellum', kind: 'http', port: '25000', description: 'scheduler' })
    store.upsertService(b.id, { name: 'piscellum', kind: 'http', port: '25000', description: 'scheduler' })

    const all = await dispatchMachineContext({ action: 'all_services' }, deps)
    assert.equal(all.ok, true)
    assert.equal(all.services.length, 3)
    const jellyfin = all.services.find(service => service.name === 'jellyfin')
    assert.equal(jellyfin.machine, 'A')
    assert.equal(jellyfin.port, '8096')
    assert.equal(jellyfin.authRefConfigured, false)
    assert.equal(all.services.filter(service => service.name === 'piscellum').length, 2)

    const unique = await dispatchMachineContext({ action: 'find_service', service: 'jellyfin' }, deps)
    assert.equal(unique.ok, true)
    assert.equal(unique.matches.length, 1)
    assert.equal(unique.matches[0].machine.name, 'A')
    assert.equal(unique.matches[0].machine.hostname, 'desk-win11')
    assert.equal(unique.matches[0].machine.isCurrent, true)
    assert.equal(unique.matches[0].service.port, '8096')

    const ambiguous = await dispatchMachineContext({ action: 'find_service', service: 'piscellum' }, deps)
    assert.equal(ambiguous.ok, true)
    assert.equal(ambiguous.matches.length, 2)
    assert.deepEqual(ambiguous.matches.map(item => item.machine.name).sort(), ['A', 'B'])

    const scoped = await dispatchMachineContext({ action: 'find_service', service: 'piscellum', machine: 'B' }, deps)
    assert.equal(scoped.ok, true)
    assert.equal(scoped.matches.length, 1)
    assert.equal(scoped.matches[0].machine.name, 'B')

    const partial = await dispatchMachineContext({ action: 'find_service', service: 'jell' }, deps)
    assert.equal(partial.ok, true)
    assert.equal(partial.matchedBy, 'partial')
    assert.equal(partial.matches[0].service.name, 'jellyfin')

    const missing = await dispatchMachineContext({ action: 'find_service', service: 'nope' }, deps)
    assert.equal(missing.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('save action creates a new machine and partially merges updates by name/id', async () => {
  const { dir, store, deps } = setup()
  try {
    const created = await dispatchMachineContext({
      action: 'save',
      machineData: {
        name: 'C',
        hostname: 'new-host',
        role: 'server',
        storage: [{ mount: '/data', device: 'sda1', model: 'ST4000DM004', capacity: '4 TB', media: 'hdd', usage: '' }],
      },
    }, deps)
    assert.equal(created.ok, true)
    assert.equal(created.name, 'C')
    const saved = store.read().machines.find(machine => machine.name === 'C')
    assert.equal(saved.storage[0].model, 'ST4000DM004')

    const updated = await dispatchMachineContext({
      action: 'save',
      machineData: {
        name: 'C',
        notes: 'researched: SMR',
        storage: [{ mount: '/data', device: 'sda1', model: 'ST4000DM004', capacity: '4 TB', media: 'smr', usage: 'SMR 叠瓦盘：仅作冷存储' }],
      },
    }, deps)
    assert.equal(updated.ok, true)
    assert.equal(updated.created, false)
    const after = store.read().machines.find(machine => machine.name === 'C')
    assert.equal(after.notes, 'researched: SMR')
    assert.equal(after.role, 'server')
    assert.equal(after.hostname, 'new-host')
    assert.equal(after.storage[0].media, 'smr')
    assert.equal(after.storage[0].device, 'sda1')

    const missing = await dispatchMachineContext({
      action: 'save',
      machineData: { id: 'nope', name: 'C' },
    }, deps)
    assert.equal(missing.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('services are child entities with scoped progressive lookup and separate save/delete actions', async () => {
  const { dir, store, deps } = setup()
  try {
    const created = await dispatchMachineContext({
      action: 'save_service',
      machine: 'A',
      serviceData: {
        name: 'jellyfin',
        kind: 'http',
        protocol: 'http',
        port: '8096',
        endpoint: 'http://192.168.1.22:8096',
        description: '家庭影音',
        usage: 'GET /api/info；管理页 /web/',
        notes: '只在内网使用',
        authMode: 'own',
        authRef: 'JELLYFIN_TOKEN',
        custom: [{ key: '看板', text: 'http://192.168.1.22:8096/web/' }],
      },
    }, deps)
    assert.equal(created.ok, true)
    assert.equal(created.created, true)
    assert.equal(created.service.name, 'jellyfin')
    assert.ok(created.id)

    const index = await dispatchMachineContext({ action: 'services', machine: 'A' }, deps)
    assert.equal(index.ok, true)
    assert.equal(index.services.length, 1)
    assert.equal(index.services[0].name, 'jellyfin')
    assert.equal(index.services[0].port, '8096')
    assert.equal(index.services[0].description, '家庭影音')
    assert.equal(index.services[0].authMode, 'own')
    assert.equal(index.services[0].authRef, 'JELLYFIN_TOKEN')
    assert.equal(index.services[0].authRefConfigured, false)
    assert.deepEqual(index.services[0].customKeys, ['看板'])
    assert.equal(JSON.stringify(index).includes('/api/info'), false)
    assert.equal(JSON.stringify(index).includes('内网使用'), false)

    const keys = await dispatchMachineContext({ action: 'keys', machine: 'A', service: 'jellyfin' }, deps)
    assert.equal(keys.ok, true)
    assert.equal(keys.service, 'jellyfin')
    const keyNames = keys.fields.map(field => field.key)
    assert.ok(keyNames.includes('usage'))
    assert.ok(keyNames.includes('看板'))
    assert.equal(JSON.stringify(keys).includes('/api/info'), false)

    const usage = await dispatchMachineContext({ action: 'get', machine: 'A', service: 'jellyfin', key: 'usage' }, deps)
    assert.equal(usage.ok, true)
    assert.equal(usage.value, 'GET /api/info；管理页 /web/')

    const custom = await dispatchMachineContext({ action: 'get', machine: 'A', service: 'jellyfin', key: '看板' }, deps)
    assert.equal(custom.ok, true)
    assert.equal(custom.custom, true)
    assert.equal(custom.value, 'http://192.168.1.22:8096/web/')

    const allCustom = await dispatchMachineContext({ action: 'all_custom', machine: 'A', service: 'jellyfin' }, deps)
    assert.equal(allCustom.ok, true)
    assert.deepEqual(allCustom.fields, [{ key: '看板', text: 'http://192.168.1.22:8096/web/' }])

    const machineServices = await dispatchMachineContext({ action: 'get', machine: 'A', key: 'services' }, deps)
    assert.equal(machineServices.ok, true)
    assert.equal(machineServices.value[0].name, 'jellyfin')
    assert.equal(JSON.stringify(machineServices).includes('/api/info'), false)

    const updated = await dispatchMachineContext({
      action: 'save_service',
      machine: 'A',
      serviceData: { id: created.id, name: 'jellyfin', port: '8097', authMode: 'inherit', authRef: '' },
    }, deps)
    assert.equal(updated.ok, true)
    assert.equal(updated.created, false)
    assert.equal(updated.service.id, created.id)
    assert.equal(updated.service.port, '8097')
    assert.equal(updated.service.usage, 'GET /api/info；管理页 /web/')
    assert.equal(updated.service.authMode, 'inherit')

    const missingService = await dispatchMachineContext({ action: 'get', machine: 'A', service: 'nope', key: 'port' }, deps)
    assert.equal(missingService.ok, false)
    assert.match(missingService.error, /jellyfin/u)

    const removed = await dispatchMachineContext({ action: 'delete_service', machine: 'A', service: 'jellyfin' }, deps)
    assert.equal(removed.ok, true)
    assert.equal(removed.deletedService, 'jellyfin')
    assert.deepEqual(store.read().machines.find(machine => machine.name === 'A').services, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('remote probe actions return facts and save/discard the temporary credential', async () => {
  const { dir, deps } = setup()
  try {
    const calls = []
    const remoteDeps = {
      ...deps,
      getRemoteFacts: async probeId => probeId === 'probe-1' ? { hostname: 'remote-box', os: 'Linux' } : undefined,
      saveRemoteCredential: async (probeId, ref) => {
        calls.push(['save', probeId, ref])
        return probeId === 'probe-1' && ref === 'SSH_REMOTE' ? { ref, configured: true } : undefined
      },
      discardRemoteCredential: async probeId => {
        calls.push(['discard', probeId])
        return { discarded: true }
      },
    }
    const facts = await dispatchMachineContext({ action: 'remote_facts', probeId: 'probe-1' }, remoteDeps)
    assert.equal(facts.ok, true)
    assert.equal(facts.facts.hostname, 'remote-box')

    const missing = await dispatchMachineContext({ action: 'remote_facts', probeId: 'nope' }, remoteDeps)
    assert.equal(missing.ok, false)

    const badRef = await dispatchMachineContext({ action: 'save_remote_credential', probeId: 'probe-1', ref: 'bad-ref' }, remoteDeps)
    assert.equal(badRef.ok, false)

    const saved = await dispatchMachineContext({ action: 'save_remote_credential', probeId: 'probe-1', ref: 'SSH_REMOTE' }, remoteDeps)
    assert.equal(saved.ok, true)
    assert.equal(saved.ref, 'SSH_REMOTE')
    assert.deepEqual(calls[0], ['save', 'probe-1', 'SSH_REMOTE'])

    const noSecret = await dispatchMachineContext({ action: 'save_remote_credential', probeId: 'probe-1', ref: 'SSH_OTHER' }, { ...remoteDeps, getRemoteFacts: remoteDeps.getRemoteFacts })
    assert.equal(noSecret.ok, false)

    const discarded = await dispatchMachineContext({ action: 'discard_remote_credential', probeId: 'probe-1' }, remoteDeps)
    assert.equal(discarded.ok, true)
    assert.deepEqual(calls.at(-1), ['discard', 'probe-1'])

    const unavailable = await dispatchMachineContext({ action: 'remote_facts', probeId: 'probe-1' }, deps)
    assert.equal(unavailable.ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
