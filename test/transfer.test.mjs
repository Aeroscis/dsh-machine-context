import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { loadAiConfig, saveAiConfig } from '../lib/ai.js'
import { CustomFieldStore } from '../lib/custom-fields.js'
import { loadPromptOverrides, savePromptOverride } from '../lib/prompts.js'
import { loadInjectionSettings, saveInjectionSettings } from '../lib/settings.js'
import { MachineContextStore, StoreError } from '../lib/store.js'
import { applyImport, buildExport, previewImport } from '../lib/transfer.js'

function makeEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'mc-transfer-'))
  const store = new MachineContextStore({ dataFile: join(dir, 'machines.json') })
  const fieldStore = new CustomFieldStore({ dataDir: dir })
  return { dir, store, fieldStore }
}

function sampleExport() {
  const local = {
    name: 'A',
    hostname: 'host-a',
    role: 'laptop',
    access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: 'alias-z', authRef: 'SSH_Z' }],
    services: [{ name: 'api', protocol: 'http', port: '8080', authMode: 'own', authRef: 'API_TOKEN' }],
    custom: [{ key: '备注', text: 'share me' }],
  }
  const b = { name: 'B', hostname: 'host-b', role: 'server' }
  return {
    format: 'dsh-machine-context',
    formatVersion: 1,
    exportedAt: '2026-12-24T00:00:00.000Z',
    exportedFrom: { hostname: 'host-a', machineName: 'A', machineId: 'id-a' },
    machines: [local, b],
    settings: {
      customFields: [{ key: 'battery', label: '电池', collect: 'async function collect() { return "95%" }' }],
      promptOverrides: { zh: '# 自定义策略' },
      aiConfig: { provider: 'p', model: 'm' },
      injection: { serviceLimit: 5 },
    },
  }
}

test('export includes machines and plugin settings but only credential refs', () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    store.upsert({
      name: 'A',
      hostname: 'host-a',
      access: [
        { protocol: 'ssh', port: '22', user: 'dev', alias: 'z', authRef: 'SSH_Z' },
        { protocol: 'ssh', port: '22', user: 'dev', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519' },
      ],
    })
    fieldStore.write([{ key: 'battery', label: '电池', collect: 'async function collect() { return "1" }' }])
    savePromptOverride(dir, 'zh', '# 本地策略')
    saveAiConfig(dir, { provider: 'p', model: 'm' })
    saveInjectionSettings(dir, { serviceLimit: 'all' })
    const exported = buildExport({ store, fieldStore, dataDir: dir, hostname: 'host-a' })
    assert.equal(exported.format, 'dsh-machine-context')
    assert.equal(exported.formatVersion, 1)
    assert.equal(exported.exportedFrom.hostname, 'host-a')
    assert.equal(exported.exportedFrom.machineName, 'A')
    assert.equal(exported.machines.length, 1)
    assert.equal(exported.machines[0].access[0].authRef, 'SSH_Z')
    assert.equal('secret' in exported.machines[0].access[0], false)
    assert.equal(exported.machines[0].access[1].authType, 'privateKey')
    assert.equal(exported.machines[0].access[1].keyPath, '~/.ssh/id_ed25519')
    assert.equal('privateKey' in exported.machines[0].access[1], false)
    assert.equal(exported.settings.customFields[0].key, 'battery')
    assert.deepEqual(exported.settings.promptOverrides, { zh: '# 本地策略' })
    assert.deepEqual(exported.settings.aiConfig, { provider: 'p', model: 'm' })
    assert.deepEqual(exported.settings.injection, { serviceLimit: 'all' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('previewImport detects local match, credential refs, settings and merge candidates', async () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    store.upsert({ name: 'B', hostname: 'host-b', role: 'server' })
    const preview = await previewImport({
      raw: sampleExport(),
      store,
      hostname: 'Host-B',
      describeCredential: async ref => ({ configured: ref === 'SSH_Z' }),
    })
    assert.equal(preview.machineCount, 2)
    assert.equal(preview.localMatch.found, true)
    assert.equal(preview.localMatch.name, 'B')
    assert.equal(preview.existingCount, 1)
    assert.equal(preview.mergeMatches.length, 1)
    assert.equal(preview.mergeMatches[0].imported, 'B')
    assert.deepEqual(preview.credentialRefs.map(item => [item.ref, item.configured]), [['SSH_Z', true], ['API_TOKEN', false]])
    assert.equal(preview.settings.customFieldCount, 1)
    assert.deepEqual(preview.settings.promptOverrideLocales, ['zh'])
    assert.deepEqual(preview.settings.injection, { serviceLimit: 5 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('previewImport reports private-key paths with local validity', async () => {
  const { dir, store } = makeEnv()
  try {
    const raw = sampleExport()
    raw.machines = [{
      name: 'K',
      hostname: 'host-k',
      access: [
        { protocol: 'ssh', port: '22', user: 'k', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519' },
        { protocol: 'ssh', port: '22', user: 'k2', authType: 'privateKey', keyPath: '/nope/id_rsa' },
      ],
    }]
    const preview = await previewImport({
      raw,
      store,
      hostname: 'other',
      describeKeyPath: async path => ({ ok: path === '~/.ssh/id_ed25519' }),
    })
    assert.equal(preview.keyPathsAvailable, true)
    assert.deepEqual(preview.keyPaths.map(item => [item.path, item.valid]), [
      ['~/.ssh/id_ed25519', true],
      ['/nope/id_rsa', false],
    ])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('overwrite import clears host-local credentials by default, preserves missing local record and imports settings', () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    store.upsert({ name: 'B', hostname: 'host-b', role: 'server', access: [{ protocol: 'ssh', port: '22', user: 'b-user', alias: 'b-alias', authRef: 'B_REF' }] })
    const raw = sampleExport()
    raw.machines = raw.machines.filter(machine => machine.hostname !== 'host-b')
    const result = applyImport({
      raw,
      store,
      fieldStore,
      dataDir: dir,
      hostname: 'host-b',
      options: { mode: 'overwrite', keepCredentialRefs: false },
    })
    assert.equal(result.mode, 'overwrite')
    assert.equal(result.preservedLocal, true)
    assert.equal(result.localMachineName, 'B')
    assert.equal(result.settingsApplied, true)
    assert.ok(existsSync(result.backupDir))
    const machines = store.read().machines
    assert.equal(machines.length, 2)
    const a = machines.find(machine => machine.name === 'A')
    assert.equal(a.access[0].protocol, 'ssh')
    assert.equal(a.access[0].port, '22')
    assert.equal(a.access[0].user, 'dev')
    assert.equal(a.access[0].alias, '')
    assert.equal(a.access[0].authRef, '')
    assert.equal(a.services[0].name, 'api')
    assert.equal(a.services[0].authMode, 'own')
    assert.equal(a.services[0].authRef, '')
    const b = machines.find(machine => machine.name === 'B')
    assert.equal(b.access[0].alias, 'b-alias')
    assert.equal(fieldStore.read()[0].key, 'battery')
    assert.deepEqual(loadPromptOverrides(dir), { zh: '# 自定义策略' })
    assert.deepEqual(loadAiConfig(dir), { provider: 'p', model: 'm' })
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 5 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('merge import matches by normalized hostname, preserves other local records and can keep credential refs', () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    const existingB = store.upsert({ name: '本机B', hostname: 'host-b', role: 'server', notes: 'keep local' })
    const existingLocal = store.upsert({ name: 'A', hostname: 'host-a', role: 'local', purpose: 'old purpose' })
    const raw = sampleExport()
    raw.settings.aiConfig = { provider: '', model: '' }
    const result = applyImport({
      raw,
      store,
      fieldStore,
      dataDir: dir,
      hostname: 'host-b',
      options: { mode: 'merge', keepCredentialRefs: true },
    })
    assert.equal(result.mode, 'merge')
    assert.equal(result.importedCount, 2)
    assert.equal(result.preservedLocal, false)
    const machines = store.read().machines
    assert.equal(machines.length, 2)
    const a = machines.find(machine => machine.hostname === 'host-a')
    assert.equal(a.id, existingLocal.id)
    assert.equal(a.purpose, '')
    assert.equal(a.access[0].alias, 'alias-z')
    assert.equal(a.access[0].authRef, 'SSH_Z')
    const b = machines.find(machine => machine.hostname === 'host-b')
    assert.equal(b.name, 'B')
    assert.equal(b.id, existingB.id)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('import rejects invalid envelopes and name conflicts', () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    assert.throws(() => applyImport({
      raw: { format: 'other' }, store, fieldStore, dataDir: dir, hostname: 'x', options: { mode: 'overwrite' },
    }), StoreError)
    store.upsert({ name: 'A', hostname: 'host-a' })
    const raw = sampleExport()
    raw.machines = [{ name: 'A', hostname: 'host-c' }]
    assert.throws(() => applyImport({
      raw, store, fieldStore, dataDir: dir, hostname: 'host-b', options: { mode: 'merge' },
    }), error => error instanceof StoreError && error.code === 'conflict')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('import keeps credential refs, aliases and private-key paths by default; explicit false clears them', () => {
  const { dir, store, fieldStore } = makeEnv()
  try {
    const raw = {
      format: 'dsh-machine-context',
      formatVersion: 1,
      exportedAt: '2026-12-26T00:00:00.000Z',
      exportedFrom: { hostname: 'src' },
      machines: [{
        name: 'W',
        hostname: 'winbox',
        access: [
          { protocol: 'ssh', port: '22', user: 'Aeroscis', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519', alias: '', authRef: '' },
          { protocol: 'ssh', port: '22', user: 'dev', authType: 'password', keyPath: '', alias: 'al', authRef: 'REF_W' },
        ],
      }],
    }
    applyImport({ raw, store, fieldStore, dataDir: dir, hostname: 'other', options: { mode: 'merge' } })
    let w = store.read().machines.find(machine => machine.name === 'W')
    assert.equal(w.access[0].authType, 'privateKey')
    assert.equal(w.access[0].keyPath, '~/.ssh/id_ed25519')
    assert.equal(w.access[1].authType, 'password')
    assert.equal(w.access[1].alias, 'al')
    assert.equal(w.access[1].authRef, 'REF_W')

    applyImport({ raw, store, fieldStore, dataDir: dir, hostname: 'other', options: { mode: 'overwrite', keepCredentialRefs: false } })
    w = store.read().machines.find(machine => machine.name === 'W')
    assert.equal(w.access[0].authType, 'privateKey')
    assert.equal(w.access[0].keyPath, '')
    assert.equal(w.access[1].authType, 'password')
    assert.equal(w.access[1].alias, '')
    assert.equal(w.access[1].authRef, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
