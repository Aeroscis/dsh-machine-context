import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { renderInjection, createMachineContextMessage, hasMachineContextMessage } from '../lib/inject.js'
import { MachineContextStore, StoreError, normalizeHostname, normalizeMachine, sanitizeAuthRef, isValidAuthRef } from '../lib/store.js'

function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mc-store-'))
  const store = new MachineContextStore({ dataFile: join(dir, 'machines.json') })
  try {
    return fn(store, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function sampleMachine(overrides = {}) {
  return {
    name: 'A',
    hostname: 'desk-win11',
    role: 'local',
    purpose: 'daily dev',
    os: 'Windows 11',
    arch: 'x86_64',
    cpu: 'i5-12400',
    memory: '32 GB',
    gpu: 'RTX 3060',
    performance: 'main',
    storage: [
      { mount: 'C:', capacity: '1 TB', media: 'nvme', usage: 'system' },
      { mount: 'D:', capacity: '4 TB', media: 'smr', usage: 'cold storage' },
    ],
    addresses: [{ type: 'lan', value: '192.168.1.20' }],
    access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: 'homelab', authRef: 'SSH_HOMELAB' }],
    power: 'always on',
    services: [{ name: 'share', kind: 'SMB', endpoint: '\\\\nas\\cold' }],
    notes: 'weak-ish cpu; keep builds on SSD',
    forbidden: 'no temp files on D:',
    confirm_before: 'any delete',
    maintenance: 'ask before reboot',
    tags: ['home', 'dev'],
    custom: [{ key: 'GPU 驱动说明', text: 'use vendor driver' }],
    ...overrides,
  }
}

test('empty store reads as empty list and snapshot has no current machine', () => {
  withStore((store) => {
    assert.deepEqual(store.read().machines, [])
    const snap = store.snapshot('desk-win11')
    assert.equal(snap.currentMachineId, null)
    assert.equal(snap.ambiguousCurrent, false)
    assert.equal(snap.currentHostname, 'desk-win11')
  })
})

test('upsert normalizes fields and preserves id/createdAt on update', () => {
  withStore((store) => {
    const first = store.upsert(sampleMachine({ extra: 'ignore me' }))
    assert.equal(first.name, 'A')
    assert.equal(first.hostname, 'desk-win11')
    assert.equal(first.storage.length, 2)
    assert.equal(first.custom[0].key, 'GPU 驱动说明')
    assert.equal('extra' in first, false)

    const updated = store.upsert({ ...first, name: 'A2', purpose: 'updated' })
    assert.equal(updated.id, first.id)
    assert.equal(updated.createdAt, first.createdAt)
    assert.equal(updated.name, 'A2')
    assert.equal(store.read().machines.length, 1)
  })
})

test('duplicate machine names are rejected case-insensitively', () => {
  withStore((store) => {
    store.upsert(sampleMachine({ name: 'A' }))
    assert.throws(
      () => store.upsert(sampleMachine({ name: ' a ', hostname: 'other' })),
      error => error instanceof StoreError && error.code === 'conflict',
    )
  })
})

test('custom field validation rejects missing keys/text/duplicates and reserved names', () => {
  withStore((store) => {
    assert.throws(() => store.upsert(sampleMachine({ custom: [{ key: '', text: 'x' }] })), StoreError)
    assert.throws(() => store.upsert(sampleMachine({ custom: [{ key: 'x', text: '  ' }] })), StoreError)
    assert.throws(() => store.upsert(sampleMachine({ custom: [{ key: 'notes', text: 'x' }] })), StoreError)
    assert.throws(() => store.upsert(sampleMachine({ custom: [{ key: 'K', text: '1' }, { key: 'k', text: '2' }] })), StoreError)
    const saved = store.upsert(sampleMachine({
      custom: [{ key: 'K', text: '1' }, { key: '', text: '' }],
    }))
    assert.deepEqual(saved.custom, [{ key: 'K', text: '1' }])
  })
})

test('hostname matching marks exactly one current machine and flags ambiguity', () => {
  withStore((store) => {
    store.upsert(sampleMachine({ name: 'A', hostname: 'Desk-Win11.' }))
    store.upsert(sampleMachine({ name: 'B', hostname: 'server-01', custom: [] }))
    let snap = store.snapshot(' desk-win11 ')
    assert.equal(snap.machines[snap.machines.findIndex(m => m.name === 'A')].id, snap.currentMachineId)
    assert.equal(snap.ambiguousCurrent, false)

    store.upsert(sampleMachine({ name: 'C', hostname: 'DESK-WIN11', custom: [] }))
    snap = store.snapshot('desk-win11')
    assert.equal(snap.currentMachineId, null)
    assert.equal(snap.ambiguousCurrent, true)
  })
})

test('remove deletes a machine and unknown id throws not-found', () => {
  withStore((store) => {
    const saved = store.upsert(sampleMachine())
    store.remove(saved.id)
    assert.equal(store.read().machines.length, 0)
    assert.throws(() => store.remove('missing'), error => error instanceof StoreError && error.code === 'not-found')
  })
})

test('reorder persists the requested machine order and validates ids', () => {
  withStore((store) => {
    const a = store.upsert(sampleMachine({ name: 'A', hostname: 'a-host', custom: [] }))
    const b = store.upsert(sampleMachine({ name: 'B', hostname: 'b-host', custom: [] }))
    const c = store.upsert(sampleMachine({ name: 'C', hostname: 'c-host', custom: [] }))
    assert.deepEqual(store.reorder([c.id, a.id, b.id]), [c.id, a.id, b.id])
    assert.deepEqual(store.read().machines.map(machine => machine.name), ['C', 'A', 'B'])
    // 顺序落盘后重新读取仍保持；机器内容不被改写。
    const reopened = new MachineContextStore({ dataFile: store.dataFile })
    assert.deepEqual(reopened.read().machines.map(machine => machine.name), ['C', 'A', 'B'])
    assert.equal(reopened.read().machines[0].hostname, 'c-host')

    // 只列出部分 id：列出的按给定顺序在前，未列出的按原相对顺序接在后面。
    assert.deepEqual(store.reorder([b.id]), [b.id, c.id, a.id])
    assert.deepEqual(store.read().machines.map(machine => machine.name), ['B', 'C', 'A'])

    assert.throws(() => store.reorder('not-an-array'), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.reorder([]), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.reorder([c.id, c.id]), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.reorder(['missing']), error => error instanceof StoreError && error.code === 'not-found')
    assert.deepEqual(store.read().machines.map(machine => machine.name), ['B', 'C', 'A'])
  })
})

test('corrupt data file reports StoreError', () => {
  withStore((store, dir) => {
    writeFileSync(join(dir, 'machines.json'), '{ not json', 'utf8')
    assert.throws(() => store.read(), error => error instanceof StoreError && error.code === 'corrupt')
  })
})

test('hostname normalization strips whitespace, trailing dot, and case', () => {
  assert.equal(normalizeHostname('  Desk-Win11. '), 'desk-win11')
  assert.equal(normalizeHostname(undefined), '')
})

test('normalizeMachine trims editable fields and keeps internal fields out', () => {
  const machine = normalizeMachine({ name: '  A  ', hostname: ' host ', notes: '  line1\r\nline2  ' })
  assert.equal(machine.name, 'A')
  assert.equal(machine.hostname, 'host')
  assert.equal(machine.notes, 'line1\nline2')
  assert.equal(Array.isArray(machine.storage), true)
})

test('injection text is a names and services index with current marker', () => {
  const machines = [
    normalizeMachine(sampleMachine({ name: 'A', hostname: 'desk-win11' }), { now: '2026-01-01T00:00:00.000Z' }),
    normalizeMachine(sampleMachine({ name: 'B', hostname: 'server-01', notes: 'secret note', custom: [] }), { now: '2026-01-01T00:00:00.000Z' }),
  ]
  const text = renderInjection(machines, 'desk-win11')
  assert.match(text, /A（本机；share）/u)
  assert.match(text, /B/u)
  assert.equal(text.includes('secret note'), false)
  assert.equal(text.includes('192.168.1.20'), false)
  assert.equal(text.includes('machine_context'), true)
})

test('injection caps service names per machine and supports all or zero', () => {
  const services = names => names.map(name => ({ name }))
  const machines = [
    normalizeMachine(sampleMachine({ name: 'A', hostname: 'desk-win11', services: services(['a', 'b', 'c']) }), { now: '2026-01-01T00:00:00.000Z' }),
    normalizeMachine(sampleMachine({ name: 'B', hostname: 'server-01', services: services(['x', 'y']), custom: [] }), { now: '2026-01-01T00:00:00.000Z' }),
    normalizeMachine(sampleMachine({ name: 'C', hostname: 'other-01', services: [], custom: [] }), { now: '2026-01-01T00:00:00.000Z' }),
  ]
  const defaultText = renderInjection(machines, 'desk-win11')
  assert.match(defaultText, /A（本机；a、b 等 3 个服务）/u)
  assert.match(defaultText, /B（x、y）/u)
  assert.match(defaultText, /C/u)

  const allText = renderInjection(machines, 'desk-win11', { serviceLimit: 'all' })
  assert.match(allText, /A（本机；a、b、c）/u)

  const zeroText = renderInjection(machines, 'desk-win11', { serviceLimit: 0 })
  assert.match(zeroText, /A（本机；3 个服务）/u)
  assert.match(zeroText, /B（2 个服务）/u)
})

test('injection warns when no machines are registered', () => {
  const text = renderInjection([], 'desk-win11')
  assert.match(text, /尚未初始化/u)
  assert.equal(text.includes('desk-win11'), false)
})

test('message shape carries snapshot source and detects itself in history', () => {
  const message = createMachineContextMessage('## 机器上下文\nhello')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'machine-context')
  assert.equal(message.source.form, 'snapshot')
  assert.equal(message.source.sections[0].name, 'machine-context')
  assert.match(message.content[0].text, /<system-reminder>/u)
  const session = { deriveMessages: () => [message] }
  assert.equal(hasMachineContextMessage(session), true)
  assert.equal(hasMachineContextMessage({ deriveMessages: () => [] }), false)
  assert.equal(hasMachineContextMessage({}), false)
})

test('authRef validation rejects invalid new values and sanitizes legacy values on read', () => {
  assert.equal(isValidAuthRef('SSH_HOMELAB'), true)
  assert.equal(isValidAuthRef('my-laptop-ssh'), false)
  assert.equal(sanitizeAuthRef('my-laptop-ssh'), 'my_laptop_ssh')
  assert.equal(sanitizeAuthRef('-1bad'), '_1bad')

  withStore((store) => {
    assert.throws(() => store.upsert(sampleMachine({
      access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: '', authRef: 'my-laptop-ssh' }],
    })), error => error instanceof StoreError && error.code === 'invalid-input')
    const saved = store.upsert(sampleMachine({
      access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: '', authRef: 'SSH_LAPTOP' }],
    }))
    assert.equal(saved.access[0].authRef, 'SSH_LAPTOP')
  })
})


test('services upgrade to child entities with builtin fields, custom fields and validation', () => {
  withStore((store) => {
    const saved = store.upsert(sampleMachine({
      services: [
        { name: 'share', kind: 'SMB', endpoint: '\\\\nas\\cold' },
        { name: 'grafana', port: '3000', authMode: 'own', authRef: 'GRAFANA_TOKEN', custom: [{ key: '看板', text: 'http://nas:3000' }] },
      ],
    }))
    assert.equal(saved.services.length, 2)
    assert.ok(saved.services[0].id)
    assert.equal(saved.services[0].name, 'share')
    assert.equal(saved.services[0].protocol, '')
    assert.equal(saved.services[0].custom.length, 0)
    assert.equal(saved.services[1].authMode, 'own')
    assert.equal(saved.services[1].authRef, 'GRAFANA_TOKEN')
    assert.deepEqual(saved.services[1].custom, [{ key: '看板', text: 'http://nas:3000' }])

    assert.throws(() => store.upsert(sampleMachine({
      services: [{ name: 'x' }, { name: ' X ' }],
    })), error => error instanceof StoreError && error.code === 'conflict')
    assert.throws(() => store.upsert(sampleMachine({
      services: [{ name: 'x', authMode: 'other' }],
    })), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.upsert(sampleMachine({
      services: [{ name: 'x', authRef: 'bad-ref' }],
    })), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.upsert(sampleMachine({
      services: [{ name: 'x', custom: [{ key: 'usage', text: 'dup' }] }],
    })), error => error instanceof StoreError && error.code === 'invalid-input')
    assert.throws(() => store.upsert(sampleMachine({
      services: [{ port: '80' }],
    })), error => error instanceof StoreError && error.code === 'invalid-input')
  })
})

test('access rows keep authType and keyPath, drop empty rows, and reject invalid authType', () => {
  const machine = normalizeMachine({
    name: 'win',
    hostname: 'winbox',
    access: [
      { protocol: 'ssh', port: '22', user: 'Aeroscis', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519' },
      { protocol: 'ssh', port: '22', user: 'dev', authType: 'password', authRef: 'SSH_WIN' },
      { protocol: 'ssh', port: '22', user: 'dev', authType: 'alias', alias: 'win-alias' },
      { protocol: '', port: '', user: '', authType: 'password', keyPath: '', alias: '', authRef: '' },
    ],
  })
  assert.equal(machine.access.length, 3)
  assert.deepEqual(machine.access[0], { protocol: 'ssh', port: '22', user: 'Aeroscis', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519', alias: '', authRef: '' })
  assert.equal(machine.access[1].authType, 'password')
  assert.equal(machine.access[2].authType, 'alias')
  assert.equal(machine.access[2].alias, 'win-alias')
  assert.throws(
    () => normalizeMachine({ name: 'bad', access: [{ protocol: 'ssh', authType: 'magic' }] }),
    error => error instanceof StoreError && error.code === 'invalid-input' && /认证方式/u.test(error.message),
  )
})

test('upsertService adds and updates one service without touching others; removeService deletes', () => {
  withStore((store) => {
    const machine = store.upsert(sampleMachine({
      services: [
        { name: 'first', port: '80' },
        { name: 'second', port: '443' },
      ],
    }))
    const added = store.upsertService(machine.id, { name: 'third', port: '8080', authMode: 'inherit' })
    assert.equal(added.created, true)
    assert.equal(added.machine.services.length, 3)
    assert.equal(added.service.name, 'third')
    assert.equal(added.service.authMode, 'inherit')

    const byName = store.upsertService(machine.id, { name: 'Second', usage: 'how to use' })
    assert.equal(byName.created, false)
    assert.equal(byName.machine.services.find(service => service.name.toLowerCase() === 'second').usage, 'how to use')
    assert.equal(byName.machine.services.find(service => service.name === 'first').port, '80')

    const second = byName.machine.services.find(service => service.name.toLowerCase() === 'second')
    const byId = store.upsertService(machine.id, { id: second.id, port: '8443' })
    assert.equal(byId.service.port, '8443')
    assert.equal(byId.service.name, second.name)

    assert.throws(() => store.upsertService('missing', { name: 'x' }), error => error instanceof StoreError && error.code === 'not-found')
    assert.throws(() => store.upsertService(machine.id, { id: 'missing-id', port: '1' }), error => error instanceof StoreError && error.code === 'not-found')
    assert.throws(() => store.upsertService(machine.id, { id: second.id, name: 'first' }), error => error instanceof StoreError && error.code === 'conflict')

    const removed = store.removeService(machine.id, added.service.id)
    assert.equal(removed.removed.name, 'third')
    assert.equal(removed.machine.services.length, 2)
    assert.throws(() => store.removeService(machine.id, added.service.id), error => error instanceof StoreError && error.code === 'not-found')
  })
})
