import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { CustomFieldStore } from '../lib/custom-fields.js'
import { createLandropService, shortFingerprint } from '../lib/landrop.js'
import { MachineContextStore, StoreError } from '../lib/store.js'

function freeUdpPort() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', reject)
    socket.bind(0, '127.0.0.1', () => {
      const port = socket.address().port
      socket.close(() => resolve(port))
    })
  })
}

async function waitFor(fn, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const value = await fn()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error('timeout waiting for condition')
}

function makePeer(label, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), `mc-landrop-${label}-`))
  const store = new MachineContextStore({ dataFile: join(dir, 'machines.json') })
  const fieldStore = new CustomFieldStore({ dataDir: dir })
  const landrop = createLandropService({
    dataDir: dir,
    store,
    fieldStore,
    getHostname: () => `${label}.local`,
    displayName: label,
    scanTimeoutMs: 600,
    offerTimeoutMs: 900,
    ...options,
  })
  return { dir, store, fieldStore, landrop }
}

test('LanDrop identity persists, receiver defaults to disabled and trusted lists update', async () => {
  const peer = makePeer('solo')
  try {
    let state = peer.landrop.state()
    assert.equal(state.enabled, false)
    assert.equal(state.listening, false)
    assert.match(state.fingerprint, /^[0-9a-f]{64}$/u)
    assert.equal(state.shortFingerprint, shortFingerprint(state.fingerprint))
    assert.deepEqual(state.trusted, [])
    assert.deepEqual(state.pending, [])
    assert.equal(state.job, null)

    const identity = peer.landrop.publicIdentity()
    const fingerprint = identity.fingerprint
    state = peer.landrop.updateTrust(fingerprint, 'block')
    assert.equal(state.blocked.length, 1)
    assert.equal(state.blocked[0].fingerprint, fingerprint)
    state = peer.landrop.updateTrust(fingerprint, 'unblock')
    assert.equal(state.blocked.length, 0)
    state = peer.landrop.updateTrust(fingerprint, 'trust')
    assert.equal(state.trusted.length, 1)
    state = peer.landrop.updateTrust(fingerprint, 'untrust')
    assert.equal(state.trusted.length, 0)
    assert.throws(
      () => peer.landrop.updateTrust(fingerprint, 'bogus'),
      error => error instanceof StoreError && error.code === 'invalid-input',
    )

    const restored = createLandropService({
      dataDir: peer.dir,
      store: peer.store,
      fieldStore: peer.fieldStore,
      getHostname: () => 'solo.local',
    })
    assert.equal(restored.publicIdentity().deviceId, identity.deviceId)
    assert.equal(restored.publicIdentity().fingerprint, fingerprint)
    restored.dispose()
  } finally {
    peer.landrop.dispose()
    rmSync(peer.dir, { recursive: true, force: true })
  }
})

test('LanDrop receiving auto-disables after the receive window', async () => {
  const peer = makePeer('window', { udpPort: await freeUdpPort(), receiveWindowMs: 250 })
  try {
    const state = await peer.landrop.setEnabled(true)
    assert.equal(state.enabled, true)
    assert.equal(state.listening, true)
    assert.equal(state.receiveWindowMs, 250)
    assert.ok(state.enabledUntil > Date.now())
    assert.ok(state.remainingMs > 0 && state.remainingMs <= 250)
    const closed = await waitFor(() => peer.landrop.state().enabled === false ? peer.landrop.state() : null, 3000)
    assert.equal(closed.listening, false)
    assert.equal(closed.enabledUntil, 0)
    assert.equal(closed.remainingMs, 0)
    const saved = JSON.parse(readFileSync(join(peer.dir, 'landrop.json'), 'utf8'))
    assert.equal(saved.enabled, false)
    assert.equal(saved.enabledUntil, 0)
  } finally {
    peer.landrop.dispose()
    rmSync(peer.dir, { recursive: true, force: true })
  }
})

test('LanDrop receiving window persists across restart when still valid', async () => {
  const port = await freeUdpPort()
  const peer = makePeer('persist', { udpPort: port, receiveWindowMs: 60000 })
  let restored = null
  try {
    await peer.landrop.setEnabled(true)
    const until = peer.landrop.state().enabledUntil
    peer.landrop.dispose()
    restored = createLandropService({
      dataDir: peer.dir,
      store: peer.store,
      fieldStore: peer.fieldStore,
      getHostname: () => 'persist.local',
      displayName: 'persist',
      udpPort: port,
      receiveWindowMs: 60000,
    })
    await restored.startIfEnabled()
    assert.equal(restored.state().enabled, true)
    assert.equal(restored.state().listening, true)
    assert.equal(restored.state().enabledUntil, until)
    await restored.setEnabled(false)
    assert.equal(restored.state().enabled, false)
    assert.equal(restored.state().listening, false)
  } finally {
    restored?.dispose()
    peer.landrop.dispose()
    rmSync(peer.dir, { recursive: true, force: true })
  }
})

test('LanDrop discovery, encrypted transfer, manual trust, auto-accept and blocking work over loopback', async () => {
  const receiver = makePeer('receiver', { udpPort: await freeUdpPort() })
  const sender = makePeer('sender', {
    discoveryTargets: () => [{ address: '127.0.0.1', port: receiver.landrop.state().udpPort }],
  })
  const sentinel = makePeer('sentinel', {
    discoveryTargets: () => [{ address: '127.0.0.1', port: receiver.landrop.state().udpPort }],
  })
  try {
    const machineA = sender.store.upsert({ name: 'A', hostname: 'host-a', role: 'server' })
    const machineB = sender.store.upsert({ name: 'B', hostname: 'host-b', role: 'laptop' })

    await receiver.landrop.setEnabled(true)
    assert.equal(receiver.landrop.state().enabled, true)
    assert.equal(receiver.landrop.state().listening, true)

    const scan = await sender.landrop.scan()
    assert.equal(scan.error, '')
    assert.equal(scan.devices.length, 1)
    const device = scan.devices[0]
    assert.equal(device.name, 'receiver')
    assert.equal(device.hostname, 'receiver.local')
    assert.equal(device.fingerprint, receiver.landrop.publicIdentity().fingerprint)
    assert.equal(device.address, '127.0.0.1')
    const manualScan = await sender.landrop.scan({ targets: [{ address: '127.0.0.1', port: receiver.landrop.state().udpPort }] })
    assert.equal(manualScan.error, '')
    assert.equal(manualScan.devices.length, 1)
    assert.equal(manualScan.devices[0].deviceId, device.deviceId)

    const firstJob = sender.landrop.send({ deviceIds: [device.deviceId], machineIds: [machineA.id] })
    assert.equal(firstJob.status, 'running')
    const pending = await waitFor(() => receiver.landrop.state().pending.length === 1 ? receiver.landrop.state().pending : null)
    assert.equal(pending[0].sender.name, 'sender')
    assert.equal(pending[0].sender.fingerprint, sender.landrop.publicIdentity().fingerprint)
    assert.equal(pending[0].preview.machineCount, 1)
    assert.equal(pending[0].preview.machines[0].name, 'A')

    const accepted = await receiver.landrop.respond(pending[0].requestId, 'acceptTrust')
    assert.equal(accepted.accepted, true)
    const done = await waitFor(() => {
      const current = sender.landrop.state().job
      return current?.status === 'done' ? current : null
    })
    assert.equal(done.targets[0].status, 'accepted')
    assert.equal(receiver.store.read().machines.some(machine => machine.hostname === 'host-a'), true)
    assert.equal(receiver.landrop.state().trusted.some(entry => entry.fingerprint === sender.landrop.publicIdentity().fingerprint), true)
    assert.ok(receiver.landrop.state().lastNotice)
    assert.equal(receiver.landrop.state().lastNotice.senderName, 'sender')
    assert.equal(receiver.landrop.state().recent.length, 1)
    assert.equal(receiver.landrop.state().recent[0].kind, 'manual')
    assert.equal(receiver.landrop.state().recent[0].senderName, 'sender')

    const secondJob = sender.landrop.send({ deviceIds: [device.deviceId], machineIds: [machineB.id] })
    assert.equal(secondJob.status, 'running')
    const autoDone = await waitFor(() => {
      const current = sender.landrop.state().job
      return current?.status === 'done' && current.id === secondJob.id ? current : null
    })
    assert.equal(autoDone.targets[0].status, 'accepted')
    assert.equal(receiver.landrop.state().pending.length, 0)
    assert.equal(receiver.store.read().machines.length, 2)
    assert.equal(receiver.landrop.state().recent.length, 2)
    assert.equal(receiver.landrop.state().recent[0].kind, 'auto')

    const sentinelScan = await sentinel.landrop.scan()
    assert.equal(sentinelScan.devices.length, 1)
    const sentinelDevice = sentinelScan.devices[0]
    const sentinelMachine = sentinel.store.upsert({ name: 'C', hostname: 'host-c', role: 'server' })
    const blockedJob = sentinel.landrop.send({ deviceIds: [sentinelDevice.deviceId], machineIds: [sentinelMachine.id] })
    const blockedPending = await waitFor(() => receiver.landrop.state().pending.length === 1 ? receiver.landrop.state().pending : null)
    await receiver.landrop.respond(blockedPending[0].requestId, 'block')
    const blockedDone = await waitFor(() => {
      const current = sentinel.landrop.state().job
      return current?.status === 'done' && current.id === blockedJob.id ? current : null
    })
    assert.equal(blockedDone.targets[0].status, 'blocked')
    assert.equal(receiver.landrop.state().blocked.some(entry => entry.fingerprint === sentinel.landrop.publicIdentity().fingerprint), true)

    const againJob = sentinel.landrop.send({ deviceIds: [sentinelDevice.deviceId], machineIds: [sentinelMachine.id] })
    const againDone = await waitFor(() => {
      const current = sentinel.landrop.state().job
      return current?.status === 'done' && current.id === againJob.id ? current : null
    })
    assert.equal(againDone.targets[0].status, 'blocked')

    await receiver.landrop.setEnabled(false)
    assert.equal(receiver.landrop.state().enabled, false)
    assert.equal(receiver.landrop.state().listening, false)
  } finally {
    receiver.landrop.dispose()
    sender.landrop.dispose()
    sentinel.landrop.dispose()
    rmSync(receiver.dir, { recursive: true, force: true })
    rmSync(sender.dir, { recursive: true, force: true })
    rmSync(sentinel.dir, { recursive: true, force: true })
  }
})
