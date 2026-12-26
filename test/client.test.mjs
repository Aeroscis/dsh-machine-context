import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('client module loads and registers sidebar panel + main panel', () => {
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
    },
    slots: {
      inject(owner, fn) {
        assert.ok(owner === 'sidebar.panellist' || owner === 'main' || owner === 'shell.overlay')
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
  const { ActionIcon, ToggleSwitch, MachineEditor, SettingsView, MachineContextPanel, RemoteConnectionModal, MissingCredentialsDialog, ImportPreviewModal, KeyPickerModal, LandropModal, LandropReceiveModal, LandropIncomingOverlay, collectMissingCredentialRefs, collectMissingKeyPaths, missingKeyPathRows, cleanAccessRowForSave, CredentialEditModal, CredentialRefInput, accessAuthTypeOf, zh } = moduleExports.__test
  const t = key => zh[key] ?? key
  const settingsTree = SettingsView({ t, localeCode: 'zh', onBack: () => {} })
  assert.equal(settingsTree.props.className, 'mc-settings')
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
