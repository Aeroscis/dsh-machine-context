import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'

import { CustomFieldStore } from '../lib/custom-fields.js'
import { MachineContextStore } from '../lib/store.js'
import { createRoutes } from '../lib/routes.js'

function fakeRequest(method, body, headers = {}) {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  stream.method = method
  stream.headers = { host: '127.0.0.1:42501', ...headers }
  stream.url = '/'
  return stream
}

function fakeResponse() {
  const res = {
    status: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value
    },
    writeHead(status, headers) {
      this.status = status
      this.headers = { ...this.headers, ...(headers ?? {}) }
    },
    end(chunk) {
      this.body = chunk === undefined ? '' : String(chunk)
    },
  }
  return res
}

function setup(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mc-routes-'))
  const dataDir = dir
  const sshDir = join(dir, 'ssh')
  mkdirSync(sshDir, { recursive: true })
  const store = new MachineContextStore({ dataFile: join(dir, 'machines.json') })
  const fieldStore = new CustomFieldStore({ dataDir })
  const logs = []
  const credentials = new Map()
  const pendingPrompts = new Map()
  const pendingProbes = new Map()
  const remoteConnections = []
  const createdSessions = []
  const sentMessages = []
  const selectedModels = []
  // DSH 0.4（workspace 存储 v3）：Workspace 实体只带 defaultEnvironmentId，目录从环境里读。
  const workspace = { id: 'w-default', defaultEnvironmentId: 'env-default', title: 'default-workspace' }
  const environmentDirectories = new Map([['env-default', '/tmp/default-workspace']])
  const agent = {
    model: { select(selection) { selectedModels.push(selection) } },
    followup(message) { sentMessages.push(message) },
  }
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') return {
        list: () => [workspace],
        get: id => id === workspace.id ? workspace : undefined,
        environments: {
          mainDirectory(environmentId) {
            if (!environmentDirectories.has(environmentId)) throw new Error(`unknown environment ${environmentId}`)
            return environmentDirectories.get(environmentId)
          },
        },
      }
      if (name === 'workspaceController') return { initializeDefault: async () => ({ workspace: { workspaceId: workspace.id } }) }
      if (name === 'sessionController') return {
        create: async request => {
          createdSessions.push(request)
          return { sessionId: 'session-test-1' }
        },
        rename: async () => ({ title: 'x', seq: 1 }),
      }
      if (name === 'agents') return { get: id => id === 'session-test-1' ? agent : undefined }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p-default', model: 'm-default' }) }
      return undefined
    },
  }
  const routes = createRoutes({
    ctx,
    dataDir,
    store,
    fieldStore,
    pendingPrompts,
    pendingProbes,
    sshDir,
    getHostname: () => 'desk-win11',
    log: (level, message) => logs.push(`${level}:${message}`),
    trustedHosts: () => [],
    setCredential: async (ref, value) => {
      credentials.set(ref, value)
    },
    unsetCredential: async (ref) => {
      credentials.delete(ref)
    },
    describeCredential: async ref => credentials.has(ref) ? { configured: true, source: 'file', writable: true } : { configured: false, writable: true },
    resolveCredential: async ref => credentials.has(ref) ? { value: credentials.get(ref), source: 'file' } : undefined,
    probeRemote: async connection => {
      remoteConnections.push(connection)
      return {
        platform: 'posix',
        facts: {
          hostname: 'remote-host',
          os: 'Arch Linux (kernel 7.0.0)',
          arch: 'x86_64',
          cpu: 'Remote CPU (4 logical CPUs)',
          memory: '8 GB',
          addresses: [{ type: 'lan', value: '10.0.0.9' }],
          storage: [{ mount: '/', device: 'sda1', model: 'Example SSD', capacity: '500 GB', media: 'ssd', usage: '' }],
          custom: [],
        },
      }
    },
    detect: () => ({
      hostname: 'desk-win11',
      role: 'laptop',
      os: 'Windows 11',
      arch: 'x86_64',
      cpu: 'Example CPU (8 logical CPUs)',
      memory: '16 GB',
      addresses: [{ type: 'lan', value: '192.168.1.20' }],
      storage: [{ mount: 'C:', device: 'disk0', model: 'Example NVMe', capacity: '1 TB', media: 'nvme', usage: '' }],
      custom: [{ key: 'battery', label: 'Battery', value: '95%', text: '95%' }],
    }),
    state: async () => ({
      ...store.snapshot('desk-win11'),
      authStatus: Object.fromEntries([...credentials.keys()].map(ref => [ref, { configured: true }])),
    }),
    ...overrides,
  })
  const byPath = path => routes.find(route => route.path.endsWith(path))
  return { dir, dataDir, sshDir, store, fieldStore, routes, byPath, logs, credentials, pendingPrompts, pendingProbes, remoteConnections, createdSessions, sentMessages, selectedModels, ctx }
}

async function call(route, method, body, headers) {
  const res = fakeResponse()
  await route.handle(fakeRequest(method, body, headers), res)
  return { status: res.status, body: JSON.parse(res.body) }
}

test('state/save/delete routes round-trip through the store', async () => {
  const { dir, byPath } = setup()
  try {
    let response = await call(byPath('/state'), 'GET')
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    assert.equal(response.body.state.currentHostname, 'desk-win11')
    assert.deepEqual(response.body.state.machines, [])

    response = await call(byPath('/save'), 'POST', {
      machine: {
        name: 'A',
        hostname: 'desk-win11',
        role: 'local',
        notes: 'keep builds on SSD',
        access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: 'box', authRef: 'SSH_HOMELAB' }],
        custom: [{ key: '备份', text: 'nightly' }],
      },
    })
    assert.equal(response.body.ok, true)
    const savedId = response.body.machine.id
    assert.equal(response.body.state.currentMachineId, savedId)
    assert.deepEqual(response.body.state.authStatus, {})

    response = await call(byPath('/save'), 'POST', {
      machine: { id: savedId, name: 'A2', hostname: 'desk-win11' },
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.state.machines.length, 1)
    assert.equal(response.body.state.machines[0].name, 'A2')

    response = await call(byPath('/delete'), 'POST', { id: savedId })
    assert.equal(response.body.ok, true)
    assert.deepEqual(response.body.state.machines, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('credential routes store and clear values through the credential service only', async () => {
  const { dir, byPath, credentials, store } = setup()
  try {
    let response = await call(byPath('/credentials/set'), 'POST', { ref: 'SSH_HOMELAB', value: 'secret-value' })
    assert.equal(response.body.ok, true)
    assert.equal(credentials.get('SSH_HOMELAB'), 'secret-value')
    assert.equal(response.body.state.authStatus.SSH_HOMELAB.configured, true)
    // 机密值不会写进机器上下文文件
    assert.equal(JSON.stringify(store.read()).includes('secret-value'), false)

    response = await call(byPath('/credentials/resolve'), 'POST', { ref: 'SSH_HOMELAB' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.value, 'secret-value')
    response = await call(byPath('/credentials/resolve'), 'POST', { ref: 'bad ref!' })
    assert.equal(response.body.ok, false)
    response = await call(byPath('/credentials/resolve'), 'POST', { ref: 'SSH_MISSING' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.value, '')

    response = await call(byPath('/credentials/set'), 'POST', { ref: 'bad ref!', value: 'x' })
    assert.equal(response.body.ok, false)
    response = await call(byPath('/credentials/set'), 'POST', { ref: 'SSH_HOMELAB', value: '  ' })
    assert.equal(response.body.ok, false)

    response = await call(byPath('/credentials/unset'), 'POST', { ref: 'SSH_HOMELAB' })
    assert.equal(response.body.ok, true)
    assert.equal(credentials.has('SSH_HOMELAB'), false)
    assert.equal(response.body.state.authStatus.SSH_HOMELAB.configured, false)
    response = await call(byPath('/credentials/resolve'), 'POST', { ref: 'SSH_HOMELAB' })
    assert.equal(response.body.value, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('reorder route persists machine order and returns the updated state', async () => {
  const { dir, byPath, store } = setup()
  try {
    const a = store.upsert({ name: 'A', hostname: 'a-host' })
    const b = store.upsert({ name: 'B', hostname: 'b-host' })
    const c = store.upsert({ name: 'C', hostname: 'c-host' })

    let response = await call(byPath('/reorder'), 'POST', { ids: [c.id, a.id, b.id] })
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    assert.deepEqual(response.body.order, [c.id, a.id, b.id])
    assert.deepEqual(response.body.state.machines.map(machine => machine.id), [c.id, a.id, b.id])
    assert.deepEqual(store.read().machines.map(machine => machine.id), [c.id, a.id, b.id])

    response = await call(byPath('/state'), 'GET')
    assert.deepEqual(response.body.state.machines.map(machine => machine.name), ['C', 'A', 'B'])

    response = await call(byPath('/reorder'), 'POST', { ids: [a.id, a.id] })
    assert.equal(response.body.ok, false)
    assert.equal(response.body.code, 'invalid-input')
    response = await call(byPath('/reorder'), 'POST', { ids: ['missing'] })
    assert.equal(response.body.ok, false)
    assert.equal(response.body.code, 'not-found')
    response = await call(byPath('/reorder'), 'POST', {})
    assert.equal(response.body.ok, false)
    assert.equal(response.body.code, 'invalid-input')
    assert.deepEqual(store.read().machines.map(machine => machine.id), [c.id, a.id, b.id])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detect route returns local facts', async () => {
  const { dir, byPath } = setup()
  try {
    const response = await call(byPath('/detect'), 'GET')
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    assert.equal(response.body.facts.hostname, 'desk-win11')
    assert.equal(response.body.facts.role, 'laptop')
    assert.equal(response.body.facts.storage[0].mount, 'C:')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('invalid input and hostile origins return structured JSON errors', async () => {
  const { dir, byPath } = setup()
  try {
    let response = await call(byPath('/save'), 'POST', { machine: { name: '' } })
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, false)
    assert.equal(response.body.code, 'invalid-input')

    response = await call(byPath('/delete'), 'POST', {})
    assert.equal(response.body.ok, false)

    response = await call(byPath('/state'), 'GET', undefined, { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site' })
    assert.equal(response.status, 403)
    assert.equal(response.body.ok, false)

    response = await call(byPath('/state'), 'POST')
    assert.equal(response.status, 405)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fields/settings/policy routes persist plugin configuration', async () => {
  const { dir, byPath } = setup()
  try {
    let response = await call(byPath('/fields'), 'GET')
    assert.equal(response.body.ok, true)
    assert.deepEqual(response.body.fields, [])

    response = await call(byPath('/fields/save'), 'POST', {
      fields: [{ key: 'battery', label: '电池', description: '健康度', collect: 'async function collect(ctx) { return "95%" }' }],
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.fields.length, 1)
    assert.equal(response.body.fields[0].key, 'battery')
    response = await call(byPath('/fields'), 'GET')
    assert.equal(response.body.fields[0].label, '电池')

    response = await call(byPath('/settings'), 'GET')
    assert.equal(response.body.ok, true)
    assert.equal(response.body.config.provider, '')
    assert.equal(response.body.defaultSelection.provider, 'p-default')

    response = await call(byPath('/settings'), 'POST', { provider: 'p-default', model: 'm-default' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.config.model, 'm-default')
    response = await call(byPath('/settings'), 'GET')
    assert.equal(response.body.config.provider, 'p-default')

    response = await call(byPath('/policy'), 'GET')
    assert.equal(response.body.ok, true)
    assert.equal(response.body.source, 'base')
    assert.match(response.body.text, /SMR/u)

    response = await call(byPath('/policy'), 'POST', { locale: 'zh', text: '# 自定义策略\n只写测试' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.source, 'override')
    assert.match(response.body.text, /只写测试/u)

    response = await call(byPath('/policy/reset'), 'POST', { locale: 'zh' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.source, 'base')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('session routes start init and update sessions in the default workspace with injected prompts', async () => {
  const { dir, byPath, pendingPrompts, createdSessions, sentMessages } = setup()
  try {
    let response = await call(byPath('/sessions/init'), 'POST', { locale: 'zh' })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.sessionId, 'session-test-1')
    assert.equal(response.body.workspaceId, 'w-default')
    assert.equal(response.body.workspacePath, '/tmp/default-workspace')
    assert.equal(createdSessions[0].workspaceId, 'w-default')
    const pending = pendingPrompts.get('session-test-1')
    assert.ok(pending)
    assert.equal(pending.kind, 'init')
    assert.match(pending.instructions, /固定流程：以本机信息初始化机器上下文/u)
    assert.match(pending.instructions, /SMR 叠瓦盘/u)
    assert.match(pending.instructions, /machineData/u)
    assert.match(sentMessages[0].content[0].text, /初始化/u)

    response = await call(byPath('/sessions/update'), 'POST', { locale: 'zh' })
    assert.equal(response.body.ok, true)
    const updatePending = pendingPrompts.get('session-test-1')
    assert.equal(updatePending.kind, 'update')
    assert.match(updatePending.instructions, /固定流程：以本机信息更新机器上下文/u)
    assert.match(sentMessages[1].content[0].text, /更新/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('service save/delete routes update a machine child entity', async () => {
  const { dir, byPath, store } = setup()
  try {
    let response = await call(byPath('/save'), 'POST', {
      machine: {
        name: 'A',
        hostname: 'desk-win11',
        access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: 'box', authRef: 'SSH_HOMELAB' }],
      },
    })
    assert.equal(response.body.ok, true)
    const machineId = response.body.machine.id

    response = await call(byPath('/service/save'), 'POST', {
      machineId,
      service: {
        name: 'jellyfin',
        kind: 'http',
        protocol: 'http',
        port: '8096',
        usage: 'GET /api/info',
        authMode: 'own',
        authRef: 'JELLYFIN_TOKEN',
        custom: [{ key: '看板', text: 'http://box:8096/web/' }],
      },
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.created, true)
    assert.equal(response.body.service.name, 'jellyfin')
    const serviceId = response.body.service.id
    assert.equal(response.body.state.machines[0].services.length, 1)
    assert.equal(response.body.state.machines[0].services[0].port, '8096')

    response = await call(byPath('/service/save'), 'POST', {
      machineId,
      service: { id: serviceId, name: 'jellyfin', port: '8097', authMode: 'inherit', authRef: '' },
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.created, false)
    assert.equal(response.body.service.port, '8097')
    assert.equal(response.body.service.usage, 'GET /api/info')
    assert.equal(response.body.state.machines[0].services.length, 1)

    response = await call(byPath('/service/save'), 'POST', { machineId, service: { name: '' } })
    assert.equal(response.body.ok, false)

    response = await call(byPath('/service/delete'), 'POST', { machineId, serviceId })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.deletedId, serviceId)
    assert.deepEqual(store.read().machines[0].services, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('prompt route returns composed segments and current policy', async () => {
  const { dir, byPath } = setup()
  try {
    const response = await call(byPath('/prompt'), 'GET', undefined)
    // GET route reads query from url; build a request with query
    const res = fakeResponse()
    const req = fakeRequest('GET')
    req.url = '/dsh-machine-context/api/prompt?mode=remote-init&locale=zh'
    await byPath('/prompt').handle(req, res)
    const body = JSON.parse(res.body)
    assert.equal(body.ok, true)
    assert.equal(body.mode, 'remote-init')
    assert.equal(body.title, '以远程信息初始化机器上下文')
    assert.ok(Array.isArray(body.segments))
    assert.deepEqual(body.segments.map(segment => segment.id), ['common', 'sourceRemote', 'remoteRuntime', 'credentialRemote', 'initWorkflow'])
    assert.ok(body.segments.some(segment => segment.scope === 'all' && segment.id === 'common'))
    assert.ok(body.segments.some(segment => segment.scope === 'runtime'))
    assert.match(body.policy.text, /SMR/u)
    assert.equal(response.status, 200)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remote start route probes via form credential, starts remote init session and keeps secret out of prompt', async () => {
  const { dir, byPath, pendingProbes, remoteConnections, createdSessions, pendingPrompts } = setup()
  try {
    const response = await call(byPath('/remote/start'), 'POST', {
      mode: 'init',
      locale: 'zh',
      targetName: 'newbox',
      connection: {
        method: 'ssh',
        host: '192.168.1.50',
        port: '2222',
        user: 'dev',
        authType: 'password',
        secret: 'top-secret-password',
      },
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.sessionId, 'session-test-1')
    assert.ok(response.body.probeId)
    assert.equal(remoteConnections.length, 1)
    assert.equal(remoteConnections[0].host, '192.168.1.50')
    assert.equal(remoteConnections[0].port, '2222')
    assert.equal(remoteConnections[0].secret, 'top-secret-password')
    const entry = pendingProbes.get(response.body.probeId)
    assert.ok(entry)
    assert.equal(entry.facts.hostname, 'remote-host')
    assert.equal(entry.secret, 'top-secret-password')
    assert.equal(entry.canSaveCredential, true)
    const pending = pendingPrompts.get('session-test-1')
    assert.ok(pending)
    assert.match(pending.instructions, /固定流程：以远程信息初始化机器上下文/u)
    assert.match(pending.instructions, /newbox/u)
    assert.match(pending.instructions, /remote_facts/u)
    assert.match(pending.instructions, /save_remote_credential/u)
    assert.equal(pending.instructions.includes('top-secret-password'), false)
    assert.equal(createdSessions.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remote update reuses existing SSH access credential without asking and marks non-saveable', async () => {
  const { dir, store, credentials, byPath, pendingProbes, remoteConnections, pendingPrompts } = setup()
  try {
    const machine = store.upsert({
      name: 'nas',
      hostname: 'nas.local',
      addresses: [{ type: 'lan', value: '192.168.1.10' }],
      access: [{ protocol: 'ssh', port: '22', user: 'admin', alias: '', authRef: 'SSH_NAS' }],
    })
    credentials.set('SSH_NAS', 'stored-secret')
    const response = await call(byPath('/remote/start'), 'POST', {
      mode: 'update',
      locale: 'zh',
      machineId: machine.id,
    })
    assert.equal(response.body.ok, true, JSON.stringify(response.body))
    assert.equal(remoteConnections.length, 1)
    assert.equal(remoteConnections[0].host, '192.168.1.10')
    assert.equal(remoteConnections[0].authType, 'password')
    assert.equal(remoteConnections[0].secret, 'stored-secret')
    const entry = pendingProbes.get(response.body.probeId)
    assert.equal(entry.credentialReused, true)
    assert.equal(entry.canSaveCredential, false)
    assert.equal(entry.secret, undefined)
    const pending = pendingPrompts.get('session-test-1')
    assert.match(pending.instructions, /固定流程：以远程信息更新机器上下文/u)
    assert.match(pending.instructions, /复用已有登录方式/u)
    assert.match(pending.instructions, new RegExp(machine.id, 'u'))

    const machineWithoutCred = store.upsert({
      name: 'box2',
      hostname: 'box2.local',
      access: [{ protocol: 'ssh', port: '22', user: 'dev', alias: '', authRef: 'MISSING_REF' }],
    })
    const missing = await call(byPath('/remote/start'), 'POST', { mode: 'update', locale: 'zh', machineId: machineWithoutCred.id })
    assert.equal(missing.body.ok, false)
    assert.match(missing.body.message, /尚未在 DSH 凭据服务中配置/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('remote ssh-keys route lists ~/.ssh keys and keyFile connection reads the selected key', async () => {
  const { dir, sshDir, byPath, remoteConnections, pendingProbes, pendingPrompts } = setup()
  try {
    writeFileSync(join(sshDir, 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nKEYDATA\n-----END OPENSSH PRIVATE KEY-----\n')
    let response = await call(byPath('/remote/ssh-keys'), 'GET')
    assert.equal(response.body.ok, true)
    assert.deepEqual(response.body.keys.map(key => key.name), ['id_ed25519'])

    response = await call(byPath('/remote/start'), 'POST', {
      mode: 'init',
      locale: 'zh',
      targetName: 'box',
      connection: { method: 'ssh', host: '10.0.0.8', port: '22', user: 'dev', authType: 'keyFile', keyName: 'id_ed25519' },
    })
    assert.equal(response.body.ok, true)
    assert.equal(remoteConnections.at(-1).authType, 'privateKey')
    assert.match(remoteConnections.at(-1).secret, /KEYDATA/u)
    const entry = pendingProbes.get(response.body.probeId)
    assert.equal(entry.canSaveCredential, false)
    assert.equal(entry.secret, undefined)
    assert.equal(entry.credentialSource, 'keyFile')
    assert.equal(entry.meta.connection.authType, 'privateKey')
    assert.equal(entry.meta.connection.keyPath, '~/.ssh/id_ed25519')
    const pending = pendingPrompts.get('session-test-1')
    assert.match(pending.instructions, /~\/\.ssh\/id_ed25519/u)
    assert.match(pending.instructions, /privateKey/u)

    const customKeyFile = join(dir, 'custom_key')
    writeFileSync(customKeyFile, '-----BEGIN OPENSSH PRIVATE KEY-----\nCUSTOMKEY\n-----END OPENSSH PRIVATE KEY-----\n')
    response = await call(byPath('/remote/start'), 'POST', {
      mode: 'init',
      locale: 'zh',
      targetName: 'box2',
      connection: { method: 'ssh', host: '10.0.0.9', port: '22', user: 'dev', authType: 'keyFile', keyName: '', keyPath: customKeyFile },
    })
    assert.equal(response.body.ok, true, JSON.stringify(response.body))
    assert.equal(remoteConnections.at(-1).authType, 'privateKey')
    assert.match(remoteConnections.at(-1).secret, /CUSTOMKEY/u)
    const customEntry = pendingProbes.get(response.body.probeId)
    assert.equal(customEntry.meta.connection.keyPath, customKeyFile)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('remote update reuses an access row private-key path and key-status route reports validity', async () => {
  const { dir, sshDir, store, byPath, remoteConnections, pendingProbes, pendingPrompts } = setup()
  try {
    writeFileSync(join(sshDir, 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nKEYDATA\n-----END OPENSSH PRIVATE KEY-----\n')
    writeFileSync(join(sshDir, 'notakey'), 'hello\n')
    const status = async path => {
      const route = byPath('/local/key-status')
      const res = fakeResponse()
      const req = fakeRequest('GET')
      req.url = `/dsh-machine-context/api/local/key-status?path=${encodeURIComponent(path)}`
      await route.handle(req, res)
      return JSON.parse(res.body)
    }
    assert.equal((await status('~/.ssh/id_ed25519')).status.ok, true)
    assert.equal((await status('~/.ssh/missing')).status.exists, false)
    assert.equal((await status('~/.ssh/notakey')).status.reason, 'not-private-key')

    const machine = store.upsert({
      name: 'winbox',
      hostname: 'winbox.local',
      addresses: [{ type: 'lan', value: '192.168.1.11' }],
      access: [{ protocol: 'ssh', port: '22', user: 'admin', authType: 'privateKey', keyPath: '~/.ssh/id_ed25519', alias: '', authRef: '' }],
    })
    const response = await call(byPath('/remote/start'), 'POST', {
      mode: 'update',
      locale: 'zh',
      machineId: machine.id,
    })
    assert.equal(response.body.ok, true, JSON.stringify(response.body))
    assert.equal(remoteConnections.at(-1).host, '192.168.1.11')
    assert.equal(remoteConnections.at(-1).authType, 'privateKey')
    assert.match(remoteConnections.at(-1).secret, /KEYDATA/u)
    const entry = pendingProbes.get(response.body.probeId)
    assert.equal(entry.credentialReused, true)
    assert.equal(entry.canSaveCredential, false)
    assert.equal(entry.secret, undefined)
    const pending = pendingPrompts.get('session-test-1')
    assert.match(pending.instructions, /~\/\.ssh\/id_ed25519/u)
    assert.match(pending.instructions, /复用已有登录方式/u)

    const broken = store.upsert({
      name: 'brokenbox',
      hostname: 'brokenbox.local',
      access: [{ protocol: 'ssh', port: '22', user: 'admin', authType: 'privateKey', keyPath: '~/.ssh/missing', alias: '', authRef: '' }],
    })
    const missing = await call(byPath('/remote/start'), 'POST', { mode: 'update', locale: 'zh', machineId: broken.id })
    assert.equal(missing.body.ok, false)
    assert.match(missing.body.message, /找不到私钥文件/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


test('export and import routes preview and apply a transfer payload', async () => {
  const { dir, store, byPath } = setup()
  try {
    store.upsert({ name: 'old', hostname: 'old-host', role: 'server' })
    let response = await call(byPath('/export'), 'GET')
    assert.equal(response.body.ok, true)
    assert.match(response.body.filename, /machine-context-desk-win11/u)
    assert.equal(response.body.data.format, 'dsh-machine-context')
    assert.equal(response.body.data.exportedFrom.hostname, 'desk-win11')
    assert.equal(response.body.data.machines.length, 1)

    const payload = {
      format: 'dsh-machine-context',
      formatVersion: 1,
      exportedAt: '2026-12-24T00:00:00.000Z',
      exportedFrom: { hostname: 'other', machineName: 'other' },
      machines: [
        { name: 'desk', hostname: 'desk-win11', role: 'local' },
        { name: 'nas', hostname: 'nas-host', role: 'server', access: [{ protocol: 'ssh', port: '22', user: 'u', alias: 'a', authRef: 'NAS_KEY' }] },
      ],
    }
    response = await call(byPath('/import/preview'), 'POST', { data: payload })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.preview.localMatch.found, true)
    assert.equal(response.body.preview.machineCount, 2)
    assert.equal(response.body.preview.credentialRefs[0].ref, 'NAS_KEY')

    response = await call(byPath('/import'), 'POST', {
      data: payload,
      mode: 'merge',
      keepCredentialRefs: false,
    })
    assert.equal(response.body.ok, true)
    assert.equal(response.body.mode, 'merge')
    assert.equal(response.body.machineCount, 3)
    const machines = store.read().machines
    assert.ok(machines.some(machine => machine.name === 'old' && machine.hostname === 'old-host'))
    const nas = machines.find(machine => machine.name === 'nas')
    assert.equal(nas.access[0].alias, '')
    assert.equal(nas.access[0].authRef, '')
    assert.equal(response.body.state.machines.length, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('landrop routes proxy state, enabled, scan, send, respond and trust', async () => {
  const calls = []
  const baseState = {
    enabled: false,
    listening: false,
    listenError: '',
    fingerprint: 'f'.repeat(64),
    shortFingerprint: 'ffff-ffff-ffff-ffff',
    trusted: [],
    blocked: [],
    pending: [],
    job: null,
    lastNotice: null,
  }
  const fake = {
    state: () => baseState,
    setEnabled: async enabled => {
      calls.push(['enabled', enabled])
      return { ...baseState, enabled }
    },
    scan: async options => {
      calls.push(['scan', options])
      return { devices: [], error: '' }
    },
    send: body => {
      calls.push(['send', body])
      return { id: 'job-1', status: 'running', targets: [] }
    },
    respond: async (requestId, action) => {
      calls.push(['respond', requestId, action])
      return { requestId, action, accepted: action === 'accept' }
    },
    updateTrust: (fingerprint, action) => {
      calls.push(['trust', fingerprint, action])
      return baseState
    },
  }
  const { dir, byPath } = setup({ landrop: fake })
  try {
    let response = await call(byPath('/landrop/state'), 'GET')
    assert.equal(response.body.ok, true)
    assert.equal(response.body.state.enabled, false)

    response = await call(byPath('/landrop/enabled'), 'POST', { enabled: true })
    assert.equal(response.body.state.enabled, true)

    response = await call(byPath('/landrop/scan'), 'POST', {})
    assert.deepEqual(response.body.devices, [])
    response = await call(byPath('/landrop/scan'), 'POST', { host: '192.168.5.9:53539' })
    assert.deepEqual(response.body.devices, [])

    response = await call(byPath('/landrop/send'), 'POST', { deviceIds: ['d1'], machineIds: ['m1'] })
    assert.equal(response.body.job.id, 'job-1')

    response = await call(byPath('/landrop/respond'), 'POST', { requestId: 'r1', action: 'accept' })
    assert.equal(response.body.result.accepted, true)

    response = await call(byPath('/landrop/trust'), 'POST', { fingerprint: 'abc', action: 'untrust' })
    assert.equal(response.body.ok, true)

    assert.deepEqual(calls.map(item => item[0]), ['enabled', 'scan', 'scan', 'send', 'respond', 'trust'])
    assert.deepEqual(calls.find(item => item[0] === 'scan' && item[1]?.targets), ['scan', { targets: [{ address: '192.168.5.9', port: 53539 }] }])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('windows aux routes report status and start install through host service', async () => {
  const calls = []
  let snapshot = {
    supported: true,
    platform: 'win32',
    ssh: { installed: false, service: 'absent', listening: false },
    job: null,
  }
  const fake = {
    status: async () => {
      calls.push('status')
      return snapshot
    },
    startSshInstall: async () => {
      calls.push('install')
      snapshot = { ...snapshot, job: { id: 'job-1', state: 'running', phase: 'waiting-admin' } }
      return snapshot
    },
  }
  const { dir, byPath } = setup({ windowsAux: fake })
  try {
    let response = await call(byPath('/windows/aux/status'), 'GET')
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    assert.equal(response.body.supported, true)
    assert.equal(response.body.ssh.service, 'absent')
    assert.equal(response.body.job, null)

    response = await call(byPath('/windows/aux/ssh/install'), 'POST', {})
    assert.equal(response.status, 200)
    assert.equal(response.body.ok, true)
    assert.equal(response.body.job.state, 'running')
    assert.equal(response.body.job.phase, 'waiting-admin')

    response = await call(byPath('/windows/aux/status'), 'GET')
    assert.equal(response.body.job.state, 'running')
    assert.deepEqual(calls, ['status', 'install', 'status'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
