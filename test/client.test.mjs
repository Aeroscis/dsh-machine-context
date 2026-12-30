import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('client module loads and registers sidebar panel + main panel + settings section', () => {
  let loaded
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          loaded = definition
        },
      },
    },
    fetch: async () => { throw new Error('not used in this test') },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.equal(loaded?.id, 'dsh-machine-context')
  const factory = loaded.factory
  const moduleExports = factory((name) => {
    if (name === 'react') {
      return { createElement: () => null, useState: () => [null, () => {}], useEffect: () => {}, useCallback: fn => fn }
    }
    throw new Error(`unexpected require ${name}`)
  })
  assert.deepEqual(Array.from(moduleExports.inject), ['slots', 'locale'])
  const entries = []
  const effects = []
  const selectedPanels = []
  const ctx = {
    effect(callback, label) {
      effects.push(label)
      return callback()
    },
    locale: {
      register(namespace, dictionaries) {
        assert.equal(namespace, 'machineContext')
        assert.ok(dictionaries.zh && dictionaries.en)
        return () => {}
      },
      bind() {
        return key => key
      },
      getLocale() {
        return { active: 'en' }
      },
    },
    layout: {
      selectPanel(id) {
        selectedPanels.push(id)
      },
    },
    slots: {
      inject(owner, fn) {
        assert.ok(owner === 'sidebar.panellist' || owner === 'main' || owner === 'shell.overlay' || owner === 'settings.section' || owner === 'settings.section.icon')
        return fn()
      },
      register(options, component) {
        entries.push({ options, component })
        return () => {}
      },
    },
  }
  moduleExports.apply(ctx)
  const sidebar = entries.find(entry => entry.options.name === 'sidebar.panellist')
  assert.ok(sidebar)
  assert.equal(sidebar.options.id, 'machine-context')
  assert.equal(sidebar.options.label(), 'panel')
  const main = entries.find(entry => entry.options.name === 'main')
  assert.ok(main)
  assert.equal(main.options.key, 'machine-context')
  assert.equal(typeof main.component, 'function')
  const settings = entries.find(entry => entry.options.name === 'settings.section')
  assert.ok(settings)
  assert.equal(settings.options.id, 'machine-context')
  assert.equal(settings.options.order, 50)
  assert.equal(settings.options.label(), 'panel')
  assert.equal(typeof settings.component, 'function')
  const injected = settings.options.inject()
  assert.equal(injected.openPanel(), true)
  assert.deepEqual(Array.from(selectedPanels), ['machine-context'])
  assert.equal(injected.getLocaleCode(), 'en')
  const settingsIcon = entries.find(entry => entry.options.name === 'settings.section.icon')
  assert.ok(settingsIcon)
  assert.equal(settingsIcon.options.id, 'machine-context')
  assert.equal(typeof settingsIcon.component, 'function')
  assert.ok(effects.includes('machine-context: dictionaries'))
})

test('client dictionaries cover both languages with the same keys', () => {
  let loaded
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    fetch: async () => {},
  })
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return { createElement: () => null }
    throw new Error(`unexpected require ${name}`)
  })
  const { zh, en, emptyMachine, emptyService, normalizeDraft, normalizeServiceDraft, chooseMachine, mergeDetectedFacts } = moduleExports.__test
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.equal(zh.close, '关闭')
  assert.equal(en.close, 'Close')
  assert.equal(zh.dragSort, '拖动调整顺序')
  assert.equal(en.dragSort, 'Drag to reorder')
  assert.equal(zh.errorReorder, '调整顺序失败')
  assert.equal(en.errorReorder, 'Reorder failed')
  assert.equal(zh.landropAcceptMerge, '接收')
  assert.equal(zh.landropAcceptTrust, '接收并信任')
  assert.equal(en.landropAcceptMerge, 'Accept')
  assert.equal(en.landropAcceptTrust, 'Accept and trust')
  assert.match(zh.landropIncomingHint, /按主机名合并/)
  assert.match(zh.landropIncomingHint, /区别只在是否信任/)
  assert.equal(zh.windowsAuxButton, 'Windows 辅助')
  assert.equal(en.windowsAuxButton, 'Windows tools')
  assert.equal(zh.windowsSshInstallTitle, '本机 SSH 安装')
  assert.match(zh.windowsSshInstallDesc, /OpenSSH Server/)
  assert.match(zh.windowsSshUacHint, /UAC/)
  const empty = emptyMachine()
  assert.equal(empty.hostname, '')
  assert.equal(normalizeDraft({ name: 'A' }).name, 'A')
  assert.ok(Array.isArray(normalizeDraft({ name: 'A' }).custom))
  assert.ok(Array.isArray(normalizeDraft({ name: 'A' }).services))
  assert.equal(emptyService().authMode, '')
  assert.ok(Array.isArray(emptyService().custom))
  assert.equal(normalizeServiceDraft({ name: 'jellyfin' }).name, 'jellyfin')
  assert.ok(Array.isArray(normalizeServiceDraft({ name: 'jellyfin' }).custom))
  const legacyAccess = normalizeDraft({
    name: 'L',
    access: [
      { protocol: 'ssh', keyPath: '~/.ssh/id_ed25519' },
      { protocol: 'ssh', authRef: 'SSH_L' },
      { protocol: 'ssh', alias: 'l-alias' },
    ],
  })
  assert.deepEqual(Array.from(legacyAccess.access.map(row => row.authType)), ['privateKey', 'password', 'alias'])
  assert.equal(legacyAccess.access[0].keyPath, '~/.ssh/id_ed25519')
  const snapshot = { machines: [{ id: '1' }], currentMachineId: null }
  assert.equal(chooseMachine(snapshot).id, '1')
  assert.equal(chooseMachine({ machines: [], currentMachineId: null }), null)
  const merged = mergeDetectedFacts(emptyMachine(), {
    hostname: 'box',
    role: 'laptop',
    os: 'Linux',
    cpu: 'CPU',
    addresses: [{ type: 'lan', value: '10.0.0.2' }],
    storage: [{ mount: '/', capacity: '100 GB', media: 'ssd', usage: '' }],
  })
  assert.equal(merged.hostname, 'box')
  assert.equal(merged.role, 'laptop')
  assert.equal(merged.os, 'Linux')
  assert.equal(merged.addresses.length, 1)
  assert.equal(merged.storage[0].mount, '/')
})


test('settings view, machine panel and remote modal render without throwing in smoke mode', () => {
  let loaded
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    fetch: async () => { throw new Error('not used') },
    document: { visibilityState: 'visible' },
  })
  const reactMock = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useCallback: fn => fn,
    useRef: initial => ({ current: initial }),
  }
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return reactMock
    throw new Error(`unexpected require ${name}`)
  })
  const { ActionIcon, WindowsLogoIcon, WindowsAuxModal, windowsAuxPhaseText, ToggleSwitch, SecretInput, MachineEditor, SettingsView, MachineContextSettingsSection, MachineContextPanel, RemoteConnectionModal, MissingCredentialsDialog, ImportPreviewModal, KeyPickerModal, LandropModal, LandropReceiveModal, LandropIncomingOverlay, collectMissingCredentialRefs, collectMissingKeyPaths, missingKeyPathRows, cleanAccessRowForSave, CredentialEditModal, CredentialRefInput, accessAuthTypeOf, zh } = moduleExports.__test
  const t = key => zh[key] ?? key
  const settingsTree = SettingsView({ t, localeCode: 'zh', onBack: () => {} })
  assert.equal(settingsTree.props.className, 'mc-settings')
  let panelOpened = null
  let settingsClosed = false
  const settingsSectionTree = MachineContextSettingsSection({
    t,
    getLocaleCode: () => 'zh',
    openPanel: () => { panelOpened = 'machine-context'; return true },
    close: () => { settingsClosed = true },
  })
  assert.equal(settingsSectionTree.props.className, 'mc-settings-host')
  const hostbar = settingsSectionTree.children.flat().find(child => child?.props?.className === 'mc-settings-hostbar')
  const openButton = hostbar.children.flat().find(child => child?.type === 'button')
  openButton.props.onClick()
  assert.equal(panelOpened, 'machine-context')
  assert.equal(settingsClosed, true)
  let closedWithoutPanel = false
  const blockedSectionTree = MachineContextSettingsSection({
    t,
    openPanel: () => false,
    close: () => { closedWithoutPanel = true },
  })
  const blockedBar = blockedSectionTree.children.flat().find(child => child?.props?.className === 'mc-settings-hostbar')
  blockedBar.children.flat().find(child => child?.type === 'button').props.onClick()
  assert.equal(closedWithoutPanel, false)
  const panelTree = MachineContextPanel({ t, localeCode: 'zh', openSession: () => {} })
  assert.equal(panelTree.props.className, 'mc-panel')
  const modalTree = RemoteConnectionModal({
    form: {
      mode: 'init',
      method: 'ssh',
      host: '10.0.0.2',
      port: '22',
      user: 'dev',
      authType: 'keyFile',
      keyName: 'id_ed25519',
      keys: [{ name: 'id_ed25519', path: '~/.ssh/id_ed25519', encrypted: false }],
      secret: '',
      privateKey: '',
      alias: '',
      error: null,
    },
    t,
    busy: false,
    onChange: () => {},
    onSubmit: () => {},
    onCancel: () => {},
  })
  assert.ok(modalTree)
  assert.deepEqual(
    Array.from(collectMissingCredentialRefs({ access: [{ authRef: 'A' }, { authRef: '' }], services: [{ authRef: 'B' }] }, { authStatus: { A: { configured: false }, B: { configured: true } } })),
    ['A'],
  )
  assert.deepEqual(
    Array.from(collectMissingKeyPaths(
      { access: [{ authType: 'privateKey', keyPath: '/bad' }, { authType: 'password', authRef: 'R' }, { authType: 'privateKey', keyPath: '/good' }] },
      { '/bad': { ok: false, reason: 'not-found' }, '/good': { ok: true } },
    )),
    ['/bad'],
  )
  assert.deepEqual(
    Array.from(missingKeyPathRows({ access: [{ authType: 'password', authRef: 'R' }, { authType: 'privateKey', keyPath: '/bad' }] }, { '/bad': { ok: false } })).map(item => ({ ...item })),
    [{ path: '/bad', rowIndex: 1 }],
  )
  assert.deepEqual(
    JSON.parse(JSON.stringify(cleanAccessRowForSave({ authType: 'privateKey', keyPath: '~/.ssh/id_ed25519', authRef: 'R', alias: 'A' }))),
    { authType: 'privateKey', keyPath: '~/.ssh/id_ed25519', authRef: '', alias: '' },
  )
  const missingTree = MissingCredentialsDialog({
    dialog: { machineName: 'box', refs: ['SSH_Z'] },
    t,
    credentialsAvailable: true,
    onSave: async () => null,
    onClose: () => {},
  })
  assert.ok(missingTree)
  const missingKeyTree = MissingCredentialsDialog({
    dialog: { machineName: 'box', refs: [], keyPaths: [{ path: '/bad/key', rowIndex: 0 }] },
    t,
    credentialsAvailable: true,
    onSave: async () => null,
    onClose: () => {},
    onPickKeyPath: () => {},
  })
  assert.ok(missingKeyTree)
  const importTree = ImportPreviewModal({
    doc: {
      preview: {
        exportedFrom: { hostname: 'a', machineName: 'A' },
        exportedAt: '2026-12-24T00:00:00.000Z',
        machineCount: 2,
        machines: [{ name: 'A', hostname: 'a' }, { name: 'B', hostname: 'b' }],
        localMatch: { found: true, name: 'B', hostname: 'b' },
        existingLocal: { name: 'B', hostname: 'b' },
        existingCount: 1,
        mergeMatches: [{ imported: 'B', existing: 'B', hostname: 'b' }],
        nameConflicts: [],
        credentialRefs: [{ ref: 'SSH_Z', configured: false, sources: ['登录凭据 · A'] }],
        keyPaths: [{ path: '~/.ssh/id_ed25519', valid: true, sources: ['登录凭据 · A'] }, { path: '/bad/key', valid: false, sources: ['登录凭据 · B'] }],
        settings: { customFieldCount: 1, promptOverrideLocales: ['zh'], aiConfig: { provider: 'p', model: 'm' } },
      },
    },
    t,
    mode: 'merge',
    onModeChange: () => {},
    keepCredentialRefs: false,
    onKeepChange: () => {},
    busy: false,
    error: null,
    onConfirm: () => {},
    onCancel: () => {},
  })
  assert.ok(importTree)
  assert.ok(MissingCredentialsDialog)
  const credTree = CredentialEditModal({
    ref: 'SSH_Z',
    t,
    configured: false,
    info: undefined,
    credentialsAvailable: true,
    secret: '',
    busy: false,
    confirmClear: false,
    error: null,
    onChangeSecret: () => {},
    onSave: () => {},
    onCancel: () => {},
    onRequestClear: () => {},
    onConfirmClear: () => {},
    onCancelClear: () => {},
  })
  assert.ok(credTree)
  assert.ok(CredentialRefInput({ value: 'SSH_Z', onChange: () => {}, actionLabel: '设置', onAction: () => {} }))
  assert.equal(accessAuthTypeOf({ keyPath: '~/.ssh/id_ed25519' }), 'privateKey')
  assert.equal(accessAuthTypeOf({ authRef: 'SSH_Z' }), 'password')
  assert.equal(accessAuthTypeOf({ alias: 'box' }), 'alias')
  const keyTree = KeyPickerModal({
    t,
    target: { current: '~/.ssh/id_ed25519', keys: [{ name: 'id_ed25519', path: '~/.ssh/id_ed25519', encrypted: false }] },
    busy: false,
    error: null,
    onChoose: () => {},
    onBrowse: () => {},
    onCancel: () => {},
  })
  assert.ok(keyTree)
  assert.equal(typeof LandropIncomingOverlay, 'function')
  const landropTree = LandropModal({
    t,
    machines: [{ id: 'm1', name: 'A', hostname: 'a.local' }],
    onClose: () => {},
  })
  assert.ok(landropTree)
  const landropReceiveTree = LandropReceiveModal({ t, onClose: () => {} })
  assert.ok(landropReceiveTree)
  const switchTree = ToggleSwitch({ checked: true, onChange: () => {}, label: 'switch' })
  assert.equal(switchTree.props.role, 'switch')
  assert.equal(switchTree.props['aria-checked'], 'true')

  const flattenNodes = value => {
    if (value === null || typeof value !== 'object') return []
    if (Array.isArray(value)) return value.flatMap(flattenNodes)
    return [value]
  }
  const kidsOf = node => [
    ...flattenNodes(node?.props?.children),
    ...flattenNodes(node?.children),
  ]
  const hasIconNamed = (node, name) => {
    if (node === null || typeof node !== 'object') return false
    if (node.type === ActionIcon && node.props?.name === name) return true
    return kidsOf(node).some(child => hasIconNamed(child, name))
  }
  const findButton = (node, key) => {
    if (node === null || typeof node !== 'object') return null
    if (node.type === 'button' && node.props?.key === key) return node
    for (const child of kidsOf(node)) {
      const found = findButton(child, key)
      if (found !== null) return found
    }
    return null
  }
  assert.ok(ActionIcon({ name: 'add' })?.type === 'svg')
  assert.ok(ActionIcon({ name: 'cancel' })?.type === 'svg')
  assert.ok(ActionIcon({ name: 'grip' })?.type === 'svg')
  assert.ok(ActionIcon({ name: 'eye' })?.type === 'svg')
  assert.ok(ActionIcon({ name: 'eyeOff' })?.type === 'svg')
  const secretTree = SecretInput({
    value: 'previous-secret',
    placeholder: 'secret',
    ariaLabel: 'secret',
    onChange: () => {},
    t,
  })
  assert.equal(secretTree.props.className, 'mc-secret-wrap')
  const secretInputNode = kidsOf(secretTree).find(child => child?.type === 'input')
  assert.equal(secretInputNode?.props?.type, 'password')
  assert.equal(secretInputNode?.props?.value, 'previous-secret')
  const secretToggleNode = kidsOf(secretTree).find(child => child?.type === 'button')
  assert.equal(secretToggleNode?.props?.className, 'mc-secret-toggle')
  assert.equal(secretToggleNode?.props?.['aria-label'], zh.secretShow)
  assert.ok(hasIconNamed(secretToggleNode, 'eye'))
  const findNodeOfType = (node, type) => {
    if (node === null || typeof node !== 'object') return null
    if (node.type === type) return node
    for (const child of kidsOf(node)) {
      const found = findNodeOfType(child, type)
      if (found !== null) return found
    }
    return null
  }
  const credSecretNode = findNodeOfType(credTree, SecretInput)
  assert.ok(credSecretNode)
  assert.equal(credSecretNode.props.autoFocus, true)
  assert.equal(credSecretNode.props.t, t)
  const missingSecretNode = findNodeOfType(missingTree, SecretInput)
  assert.ok(missingSecretNode)
  assert.equal(missingSecretNode.props.autoFocus, true)
  const remotePasswordTree = RemoteConnectionModal({
    form: {
      mode: 'init',
      method: 'ssh',
      host: '10.0.0.2',
      port: '22',
      user: 'dev',
      authType: 'password',
      keys: [],
      secret: 'remote-secret',
      privateKey: '',
      alias: '',
      error: null,
    },
    t,
    busy: false,
    onChange: () => {},
    onSubmit: () => {},
    onCancel: () => {},
  })
  const remoteSecretNode = findNodeOfType(remotePasswordTree, SecretInput)
  assert.ok(remoteSecretNode)
  assert.equal(remoteSecretNode.props.value, 'remote-secret')
  assert.equal(remoteSecretNode.props.autoFocus, true)
  assert.equal(WindowsLogoIcon({})?.type, 'svg')
  assert.equal(windowsAuxPhaseText(t, 'service'), zh.windowsAuxPhaseService)
  const windowsAuxTree = WindowsAuxModal({ t, onClose: () => {} })
  assert.equal(windowsAuxTree.props.className, 'mc-modal-overlay')
  const listAddButton = (function walk(node) {
    if (node === null || typeof node !== 'object') return null
    if (node.type === 'button' && node.props?.key === 'add' && node.props?.className === 'mc-btn') return node
    for (const child of kidsOf(node)) {
      const found = walk(child)
      if (found !== null) return found
    }
    return null
  })(panelTree)
  assert.ok(hasIconNamed(listAddButton, 'add'))
  assert.ok(hasIconNamed(findButton(credTree, 'cancel'), 'cancel'))
  assert.ok(hasIconNamed(findButton(credTree, 'save'), 'save'))
  const receiveCloseLabel = kidsOf(findButton(landropReceiveTree, 'close')).find(child => child?.type === 'span')
  assert.equal(receiveCloseLabel?.props?.children, '关闭')
  const newMachineTree = MachineEditor({
    draft: moduleExports.__test.emptyMachine(),
    tagsText: '',
    t,
    state: { authStatus: {}, currentHostname: 'box' },
    busy: false,
    isNew: true,
    confirmDelete: false,
  })
  assert.ok(hasIconNamed(findButton(newMachineTree, 'save'), 'save'))
  assert.ok(hasIconNamed(findButton(newMachineTree, 'cancel'), 'cancel'))
  const accessDraft = {
    ...moduleExports.__test.emptyMachine(),
    name: 'W',
    access: [
      { protocol: 'ssh', port: '22', user: 'u', authType: 'privateKey', keyPath: '~/.ssh/missing', alias: '', authRef: '' },
      { protocol: 'ssh', port: '22', user: 'u', authType: 'password', keyPath: '', alias: '', authRef: 'REF' },
    ],
  }
  const accessTree = MachineEditor({
    draft: accessDraft,
    tagsText: '',
    t,
    state: { authStatus: {}, keyStatus: { '~/.ssh/missing': { ok: false, exists: false, reason: 'missing' } }, currentHostname: 'box' },
    busy: false,
    isNew: false,
    confirmDelete: false,
  })
  const walkTree = node => {
    if (node === null || typeof node !== 'object') return []
    return [node, ...kidsOf(node).flatMap(walkTree)]
  }
  const accessList = walkTree(accessTree).find(node => Array.isArray(node?.props?.columns) && node.props.columns.some(column => column.key === 'authType'))
  assert.ok(accessList)
  const credentialColumn = accessList.props.columns.find(column => column.key === 'credential')
  assert.ok(credentialColumn)
  const credentialCell = credentialColumn.renderCell(accessDraft.access[0], () => {}, () => {}, 0)
  const keyInputNode = walkTree(credentialCell).find(node => node?.props?.ariaLabel === t('fieldKeyPath'))
  assert.ok(keyInputNode)
  assert.equal(keyInputNode.props.invalid, true)
})

test('landrop incoming confirmation is portaled to document.body above the receive modal', async () => {
  let loaded
  const body = { nodeType: 1 }
  const documentMock = { body, visibilityState: 'visible' }
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    document: documentMock,
    fetch: async () => ({
      status: 200,
      json: async () => ({
        ok: true,
        state: {
          pending: [{
            requestId: 'req-1',
            sender: { name: 'Other PC', hostname: 'other.local', address: '192.168.5.20', shortFingerprint: 'abcd1234' },
            preview: { machineCount: 1, machines: [{ name: 'B', hostname: 'b.local' }], mergeMatches: [], nameConflicts: [] },
          }],
          lastNotice: null,
        },
      }),
    }),
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  })
  const cells = []
  let cursor = 0
  let effects = []
  let started = false
  let latestTree = null
  const render = () => {
    cursor = 0
    effects = []
    latestTree = LandropIncomingOverlay({ t })
    return latestTree
  }
  const reactMock = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { value: typeof initial === 'function' ? initial() : initial }
      const setValue = next => {
        const value = typeof next === 'function' ? next(cells[index].value) : next
        if (value === cells[index].value) return
        cells[index].value = value
        if (started) render()
      }
      return [cells[index].value, setValue]
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { current: initial }
      return cells[index]
    },
    useEffect(callback) {
      effects.push(callback)
    },
  }
  const portals = []
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return reactMock
    if (name === 'react-dom') {
      return { createPortal: (node, container) => { const portal = { type: 'PORTAL', node, container }; portals.push(portal); return portal } }
    }
    throw new Error(`unexpected require ${name}`)
  })
  const { LandropIncomingOverlay, zh } = moduleExports.__test
  const t = key => zh[key] ?? key
  started = true
  render()
  const cleanups = effects.map(callback => callback())
  await new Promise(resolve => setTimeout(resolve, 20))
  for (const cleanup of cleanups) {
    if (typeof cleanup === 'function') cleanup()
  }
  assert.equal(portals.length, 1)
  assert.equal(portals[0].container, body)
  const walk = node => {
    if (node === null || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(walk)
    const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
    return [node, ...walk(kids)]
  }
  const textOf = node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node !== null && typeof node === 'object') {
      const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
      return textOf(kids)
    }
    return ''
  }
  const nodes = walk(portals[0].node)
  const overlay = nodes.find(node => typeof node.props?.className === 'string' && node.props.className.includes('mc-landrop-incoming-overlay'))
  assert.ok(overlay)
  const buttonLabels = nodes.filter(node => node.type === 'button').map(textOf)
  assert.deepEqual(Array.from(buttonLabels), [
    '拒绝并拉黑',
    '拒绝',
    '接收并信任',
    '接收',
  ])
})

test('machine list drag-sort geometry follows measured rows and pointer delta', () => {
  let loaded
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    fetch: async () => { throw new Error('not used in this test') },
  })
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return { createElement: () => null }
    throw new Error(`unexpected require ${name}`)
  })
  const { restTops, moveInOrder, dropIndexFor, previewOffsets } = moduleExports.__test
  const eq = (actual, expected) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected)
  eq(restTops([30, 30, 30], 0), [0, 30, 60])
  eq(moveInOrder(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a'])
  eq(moveInOrder(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b'])
  eq(moveInOrder(['a', 'b', 'c'], 1, 1), ['a', 'b', 'c'])

  const heights = [30, 30, 30]
  assert.equal(dropIndexFor(heights, 0, 0, 0), 0)
  assert.equal(dropIndexFor(heights, 0, 0, 16), 0)
  assert.equal(dropIndexFor(heights, 0, 0, 31), 1)
  assert.equal(dropIndexFor(heights, 0, 0, 61), 2)
  assert.equal(dropIndexFor(heights, 0, 2, -31), 1)
  assert.equal(dropIndexFor(heights, 0, 2, -61), 0)
  // 底部夹取多给 1px，抵消「中心刚好打平」的严格小于判断，让最后一位可达。
  assert.equal(dropIndexFor(heights, 0, 0, 60), 1)
  assert.equal(dropIndexFor(heights, 0, 0, 61), 2)

  eq(previewOffsets(heights, 0, 0, 0), [0, 0, 0])
  eq(previewOffsets(heights, 0, 0, 1), [30, -30, 0])
  eq(previewOffsets(heights, 0, 0, 2), [60, -30, -30])
  eq(previewOffsets(heights, 0, 2, 0), [30, 30, -60])

  // 展开服务的机器行高度不同，其余行也让出等高位置。
  const uneven = [20, 40, 30]
  assert.equal(dropIndexFor(uneven, 0, 1, 40), 2)
  eq(previewOffsets(uneven, 0, 1, 2), [0, 30, -40])
})

test('machine panel renders drag grips and persists keyboard reorder through /reorder', async () => {
  let loaded
  const storedMachines = [
    { id: 'm1', name: 'Alpha', hostname: 'alpha.local', services: [], access: [], tags: [], custom: [] },
    { id: 'm2', name: 'Beta', hostname: 'beta.local', services: [], access: [], tags: [], custom: [] },
  ]
  let serverState = {
    dataFile: 'machines.json',
    currentHostname: 'alpha.local',
    currentMachineId: 'm1',
    ambiguousCurrent: false,
    machines: storedMachines,
    authStatus: {},
    keyStatus: {},
    landrop: { enabled: false, listening: false, listenError: '' },
  }
  const calls = []
  const jsonResponse = payload => ({ status: 200, json: async () => payload })
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    document: { visibilityState: 'visible' },
    fetch: async (url, init) => {
      calls.push({ url, init })
      if (String(url).endsWith('/state')) return jsonResponse({ ok: true, state: serverState })
      if (String(url).endsWith('/reorder')) {
        const order = JSON.parse(init.body).ids
        const byId = new Map(serverState.machines.map(machine => [machine.id, machine]))
        serverState = { ...serverState, machines: order.map(id => byId.get(id)).filter(Boolean) }
        return jsonResponse({ ok: true, order, state: serverState })
      }
      throw new Error(`unexpected request ${url}`)
    },
    setInterval: () => 0,
    clearInterval: () => {},
  })
  const cells = []
  let cursor = 0
  let effects = []
  let started = false
  let latestTree = null
  const render = () => {
    cursor = 0
    effects = []
    latestTree = MachineContextPanel({ t, localeCode: 'zh', openSession: () => {} })
    return latestTree
  }
  const reactMock = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { value: typeof initial === 'function' ? initial() : initial }
      const setValue = next => {
        const value = typeof next === 'function' ? next(cells[index].value) : next
        if (value === cells[index].value) return
        cells[index].value = value
        if (started) render()
      }
      return [cells[index].value, setValue]
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { current: initial }
      return cells[index]
    },
    useCallback(callback) {
      return callback
    },
    useEffect(callback) {
      effects.push(callback)
    },
  }
  const moduleExports = loaded.factory((name) => {
    if (name === 'react') return reactMock
    throw new Error(`unexpected require ${name}`)
  })
  const { MachineContextPanel, zh } = moduleExports.__test
  const t = key => zh[key] ?? key
  const walk = node => {
    if (node === null || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(walk)
    const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
    return [node, ...walk(kids)]
  }
  started = true
  render()
  const cleanups = effects.map(callback => callback())
  await new Promise(resolve => setTimeout(resolve, 20))

  const itemIds = () => walk(latestTree)
    .filter(node => typeof node.props?.['data-mc-machine-id'] === 'string')
    .map(node => node.props['data-mc-machine-id'])
  assert.deepEqual(itemIds(), ['m1', 'm2'])
  const grips = walk(latestTree).filter(node => node.type === 'button' && node.props?.className === 'mc-drag-grip')
  assert.equal(grips.length, 2)
  assert.equal(grips[0].props.title, '拖动调整顺序')
  assert.equal(typeof grips[0].props.onPointerDown, 'function')

  let prevented = false
  grips[0].props.onKeyDown({ key: 'ArrowDown', preventDefault() { prevented = true } })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(prevented, true)
  const reorderCall = calls.find(call => String(call.url).endsWith('/reorder'))
  assert.ok(reorderCall)
  assert.deepEqual(JSON.parse(reorderCall.init.body), { ids: ['m2', 'm1'] })
  assert.deepEqual(itemIds(), ['m2', 'm1'])
  assert.deepEqual(serverState.machines.map(machine => machine.id), ['m2', 'm1'])
  for (const cleanup of cleanups) {
    if (typeof cleanup === 'function') cleanup()
  }
})

test('Windows tools button sits right of the current hostname on Windows only and opens its modal', async () => {
  const renderPanel = async platform => {
    let loaded
    vm.runInNewContext(source, {
      window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
      document: { visibilityState: 'visible' },
      fetch: async url => {
        if (String(url).endsWith('/state')) {
          return {
            status: 200,
            json: async () => ({
              ok: true,
              state: {
                platform,
                dataFile: 'machines.json',
                currentHostname: 'AeroscisR9KP2021H',
                currentMachineId: null,
                ambiguousCurrent: false,
                machines: [],
                authStatus: {},
                keyStatus: {},
                landrop: { enabled: false, listening: false, listenError: '' },
              },
            }),
          }
        }
        throw new Error(`unexpected request ${url}`)
      },
      setInterval: () => 0,
      clearInterval: () => {},
    })
    const cells = []
    let cursor = 0
    let effects = []
    let started = false
    let latestTree = null
    const reactMock = {
      Fragment: Symbol('Fragment'),
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
      useState(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = { value: typeof initial === 'function' ? initial() : initial }
        const setValue = next => {
          const value = typeof next === 'function' ? next(cells[index].value) : next
          if (value === cells[index].value) return
          cells[index].value = value
          if (started) render()
        }
        return [cells[index].value, setValue]
      },
      useRef(initial) {
        const index = cursor++
        if (!(index in cells)) cells[index] = { current: initial }
        return cells[index]
      },
      useCallback(fn) {
        return fn
      },
      useEffect(callback) {
        effects.push(callback)
      },
    }
    const moduleExports = loaded.factory(name => {
      if (name === 'react') return reactMock
      throw new Error(`unexpected require ${name}`)
    })
    const { MachineContextPanel, zh } = moduleExports.__test
    const t = key => zh[key] ?? key
    const render = () => {
      cursor = 0
      effects = []
      latestTree = MachineContextPanel({ t, localeCode: 'zh', openSession: () => {} })
      return latestTree
    }
    started = true
    render()
    const cleanups = effects.map(callback => callback())
    await new Promise(resolve => setTimeout(resolve, 20))
    return { moduleExports, getTree: () => latestTree, cleanups }
  }
  const walk = node => {
    if (node === null || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(walk)
    const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
    return [node, ...walk(kids)]
  }
  const flatten = value => {
    if (value === null || value === undefined) return []
    if (Array.isArray(value)) return value.flatMap(flatten)
    return [value]
  }
  const textOf = node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node !== null && typeof node === 'object') {
      const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
      return textOf(kids)
    }
    return ''
  }

  const win = await renderPanel('win32')
  const winNodes = walk(win.getTree())
  const currentRow = winNodes.find(node => node.type === 'div' && node.props?.key === 'current')
  assert.ok(currentRow)
  assert.match(currentRow.props.className, /mc-current-status/)
  const rowChildren = flatten(currentRow.children).filter(item => typeof item === 'object' && item !== null)
  assert.equal(rowChildren[0]?.props?.key, 'host')
  const auxButton = rowChildren[1]
  assert.equal(auxButton?.type, 'button')
  assert.equal(auxButton.props.key, 'windows-aux')
  assert.equal(textOf(auxButton), 'Windows 辅助')
  const { WindowsLogoIcon, WindowsAuxModal, zh } = win.moduleExports.__test
  assert.ok(walk(auxButton).some(node => node.type === WindowsLogoIcon))
  assert.equal(zh.windowsAuxButton, 'Windows 辅助')

  auxButton.props.onClick()
  const openedModal = walk(win.getTree()).find(node => node.type === WindowsAuxModal)
  assert.ok(openedModal)
  assert.equal(openedModal.props.key, 'windows-aux-modal')
  assert.equal(typeof openedModal.props.onClose, 'function')
  for (const cleanup of win.cleanups) {
    if (typeof cleanup === 'function') cleanup()
  }

  const other = await renderPanel('darwin')
  const otherNodes = walk(other.getTree())
  assert.equal(otherNodes.some(node => node.type === 'button' && node.props?.key === 'windows-aux'), false)
  for (const cleanup of other.cleanups) {
    if (typeof cleanup === 'function') cleanup()
  }
})

test('Windows Aux modal shows SSH state, starts install, and follows the job to completion', async () => {
  let loaded
  let intervalCb = null
  const calls = []
  const jsonResponse = payload => ({ status: 200, json: async () => payload })
  let server = {
    ok: true,
    supported: true,
    platform: 'win32',
    ssh: { installed: false, service: 'absent', listening: false },
    login: { username: 'aeroscis', addresses: [{ interface: 'WLAN', address: '192.168.5.30' }, { interface: 'vEthernet (Default Switch)', address: '172.22.112.1' }] },
    job: null,
  }
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load(definition) { loaded = definition } } },
    document: { visibilityState: 'visible' },
    fetch: async (url, init) => {
      if (String(url).endsWith('/windows/aux/status')) {
        calls.push({ path: 'status' })
        return jsonResponse(server)
      }
      if (String(url).endsWith('/windows/aux/ssh/install')) {
        calls.push({ path: 'install', method: init?.method })
        server = {
          ...server,
          job: { id: 'job-1', state: 'running', phase: 'waiting-admin', startedAt: 1, finishedAt: null, exitCode: null, error: '' },
        }
        return jsonResponse(server)
      }
      throw new Error(`unexpected request ${url}`)
    },
    setInterval: callback => {
      intervalCb = callback
      return 1
    },
    clearInterval: () => {},
  })
  const cells = []
  let cursor = 0
  let effects = []
  let started = false
  let latestTree = null
  const render = () => {
    cursor = 0
    effects = []
    latestTree = WindowsAuxModal({ t, onClose: () => { closed = true } })
    return latestTree
  }
  const reactMock = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { value: typeof initial === 'function' ? initial() : initial }
      const setValue = next => {
        const value = typeof next === 'function' ? next(cells[index].value) : next
        if (value === cells[index].value) return
        cells[index].value = value
        if (started) render()
      }
      return [cells[index].value, setValue]
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in cells)) cells[index] = { current: initial }
      return cells[index]
    },
    useEffect(callback) {
      effects.push(callback)
    },
  }
  const moduleExports = loaded.factory(name => {
    if (name === 'react') return reactMock
    throw new Error(`unexpected require ${name}`)
  })
  const { WindowsAuxModal, WindowsLogoIcon, zh } = moduleExports.__test
  const t = (key, vars) => {
    const text = zh[key] ?? key
    return vars === undefined ? text : text.replace(/\{(\w+)\}/gu, (whole, name) => name in vars ? String(vars[name]) : whole)
  }
  let closed = false
  const walk = node => {
    if (node === null || typeof node !== 'object') return []
    if (Array.isArray(node)) return node.flatMap(walk)
    const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
    return [node, ...walk(kids)]
  }
  const textOf = node => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(textOf).join('')
    if (node !== null && typeof node === 'object') {
      const kids = node.children && node.children.length > 0 ? node.children : node.props?.children
      return textOf(kids)
    }
    return ''
  }
  const nodes = () => walk(latestTree)
  const installButton = () => nodes().find(node => node.type === 'button' && node.props?.key === 'install')

  started = true
  render()
  const cleanups = effects.map(callback => callback())
  await new Promise(resolve => setTimeout(resolve, 20))

  assert.equal(nodes().find(node => node.props?.className === 'mc-modal mc-windows-aux-modal')?.props?.role, 'dialog')
  assert.ok(nodes().some(node => node.type === WindowsLogoIcon))
  assert.equal(textOf(installButton()), '一键安装')
  assert.equal(installButton().props.disabled, false)
  assert.ok(nodes().some(node => typeof node.props?.className === 'string' && node.props.className.includes('mc-status') && textOf(node).includes('尚未安装 OpenSSH Server')))
  assert.ok(nodes().some(node => textOf(node).includes('本机 SSH 安装')))
  assert.ok(nodes().some(node => textOf(node).includes('如何从其他机器登录这台 Windows')))
  const commandNode = nodes().find(node => node.type === 'code' && node.props?.className === 'mc-aux-command')
  assert.ok(commandNode)
  assert.equal(textOf(commandNode), 'ssh aeroscis@192.168.5.30')
  assert.ok(nodes().some(node => textOf(node).includes('本机当前账户名：aeroscis')))
  assert.ok(nodes().some(node => textOf(node).includes('用 Microsoft 账户登录 Windows') && textOf(node).includes('Microsoft 账户密码') && textOf(node).includes('不是 Windows Hello PIN')))
  assert.ok(nodes().some(node => textOf(node).includes('没有登录 Microsoft 账户（本地账户）') && textOf(node).includes('本地账户凭据')))
  assert.ok(nodes().some(node => textOf(node).includes('改用公钥登录') && textOf(node).includes('administrators_authorized_keys')))
  assert.ok(nodes().some(node => textOf(node).includes('密码只在终端提示符里由本人输入')))

  installButton().props.onClick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(calls.filter(call => call.path === 'install').length, 1)
  assert.equal(calls.find(call => call.path === 'install').method, 'POST')
  assert.equal(textOf(installButton()), '安装中…')
  assert.equal(installButton().props.disabled, true)
  const runningJob = nodes().find(node => node.props?.['data-mc-job-state'] === 'running')
  assert.ok(runningJob)
  assert.match(textOf(runningJob), /UAC/)

  server = {
    ...server,
    ssh: { installed: true, service: 'running', listening: true },
    job: { id: 'job-1', state: 'succeeded', phase: 'done', startedAt: 1, finishedAt: 2, exitCode: 0, error: '' },
  }
  assert.equal(typeof intervalCb, 'function')
  await intervalCb()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(textOf(installButton()), '重新安装 / 修复')
  assert.equal(installButton().props.disabled, false)
  const doneJob = nodes().find(node => node.props?.['data-mc-job-state'] === 'succeeded')
  assert.ok(doneJob)
  assert.match(textOf(doneJob), /安装完成/)
  assert.ok(nodes().some(node => textOf(node).includes('SSH 服务运行中，22 端口正在监听')))

  nodes().find(node => node.type === 'button' && node.props?.key === 'close').props.onClick()
  assert.equal(closed, true)
  for (const cleanup of cleanups) {
    if (typeof cleanup === 'function') cleanup()
  }
})
