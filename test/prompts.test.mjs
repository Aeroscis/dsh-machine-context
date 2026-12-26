import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { listAvailableModels, loadAiConfig, resolveAiRoute, saveAiConfig, translateMarkdown } from '../lib/ai.js'
import {
  DEFAULT_POLICY_TEXT,
  FIXED_INIT_FLOW,
  FIXED_REMOTE_INIT_FLOW,
  FIXED_REMOTE_UPDATE_FLOW,
  FIXED_UPDATE_FLOW,
  PROMPT_SEGMENTS,
  composeFlowBase,
  renderRemoteRuntimeSegment,
  buildSessionGreeting,
  buildSessionInstructions,
  getEffectivePolicy,
  getFixedFlow,
  getFlowComposition,
  loadPromptOverrides,
  resetPromptOverride,
  savePromptOverride,
} from '../lib/prompts.js'
import { StoreError } from '../lib/store.js'

function fakeCtx(options = {}) {
  const calls = []
  const selection = options.selection ?? { provider: 'default-p', model: 'default-m' }
  const llm = options.llm ?? {
    async *stream(request) {
      calls.push(request)
      const target = /Target language: ([^\n]+)/u.exec(request.messages[0].content[0].text)?.[1] ?? 'xx'
      yield { type: 'text-delta', text: `[${target}] translated` }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  return {
    calls,
    ctx: {
      get(name) {
        if (name === 'agentDefaultModel') return { currentSelection: () => selection }
        if (name === 'llm') return llm
        return undefined
      },
    },
  }
}

test('AI config saves provider/model and falls back to DSH default model', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-ai-'))
  try {
    assert.deepEqual(loadAiConfig(dir), { provider: '', model: '' })
    const { ctx } = fakeCtx()
    assert.equal(resolveAiRoute(ctx, dir).source, 'default')
    assert.equal(resolveAiRoute(ctx, dir).provider, 'default-p')

    saveAiConfig(dir, { provider: 'custom-p', model: 'custom-m' })
    assert.deepEqual(loadAiConfig(dir), { provider: 'custom-p', model: 'custom-m' })
    const route = resolveAiRoute(ctx, dir)
    assert.deepEqual(route, { provider: 'custom-p', model: 'custom-m', source: 'plugin' })

    assert.throws(() => saveAiConfig(dir, { provider: 'only-p', model: '' }), StoreError)
    saveAiConfig(dir, { provider: '', model: '' })
    assert.equal(resolveAiRoute(ctx, dir).source, 'default')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('translateMarkdown skips Chinese and caches translated text in memory', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-ai-'))
  try {
    const { ctx, calls } = fakeCtx()
    assert.equal(await translateMarkdown(ctx, dir, '原文', 'zh-CN'), '原文')
    const once = await translateMarkdown(ctx, dir, '策略', 'en')
    assert.equal(once, '[en] translated')
    const twice = await translateMarkdown(ctx, dir, '策略', 'en')
    assert.equal(twice, once)
    assert.equal(calls.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prompt overrides are stored per locale and reset falls back to base', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-prompts-'))
  try {
    const { ctx } = fakeCtx()
    const base = await getEffectivePolicy(ctx, dir, 'zh')
    assert.equal(base.source, 'base')
    assert.equal(base.text, DEFAULT_POLICY_TEXT)
    assert.match(base.text, /SMR/u)

    savePromptOverride(dir, 'zh', '# 我的策略')
    assert.deepEqual(loadPromptOverrides(dir), { zh: '# 我的策略' })
    const overridden = await getEffectivePolicy(ctx, dir, 'zh')
    assert.equal(overridden.source, 'override')
    assert.equal(overridden.text, '# 我的策略')

    resetPromptOverride(dir, 'zh')
    assert.equal((await getEffectivePolicy(ctx, dir, 'zh')).source, 'base')

    const translated = await getEffectivePolicy(ctx, dir, 'en')
    assert.equal(translated.source, 'translated')
    assert.match(translated.text, /translated/u)

    savePromptOverride(dir, 'en', '# My policy')
    const enOverride = await getEffectivePolicy(ctx, dir, 'en')
    assert.equal(enOverride.source, 'override')
    assert.equal(enOverride.text, '# My policy')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fixed flows are separate from editable policy and session instructions include both', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-prompts-'))
  try {
    const { ctx } = fakeCtx()
    assert.match(FIXED_INIT_FLOW, /固定流程：以本机信息初始化机器上下文/u)
    assert.match(FIXED_UPDATE_FLOW, /固定流程：以本机信息更新机器上下文/u)
    assert.match(FIXED_INIT_FLOW, /machineData/u)
    assert.match(FIXED_UPDATE_FLOW, /machineData/u)
    assert.match(FIXED_INIT_FLOW, /不要自己添加「跳过」选项/u)
    assert.match(FIXED_INIT_FLOW, /顺手更新或删除那条过时记忆/u)
    assert.match(FIXED_UPDATE_FLOW, /顺手更新或删除那条过时记忆/u)
    assert.match(FIXED_INIT_FLOW, /不要重复 purpose/u)
    assert.match(FIXED_INIT_FLOW, /save_service/u)
    assert.match(FIXED_INIT_FLOW, /authMode/u)
    assert.match(FIXED_UPDATE_FLOW, /save_service/u)
    assert.match(FIXED_UPDATE_FLOW, /delete_service/u)

    const fixed = await getFixedFlow(ctx, dir, 'init', 'zh')
    assert.equal(fixed, FIXED_INIT_FLOW)
    const instructions = await buildSessionInstructions(ctx, dir, 'init', 'zh')
    assert.match(instructions, /固定流程：以本机信息初始化机器上下文/u)
    assert.match(instructions, /SMR 叠瓦盘/u)
    assert.equal((await buildSessionGreeting(ctx, dir, 'init', 'zh')), '请初始化当前这台机器的机器上下文。')

    const enInstructions = await buildSessionInstructions(ctx, dir, 'update', 'en')
    assert.match(enInstructions, /translated/u)
    const enGreeting = await buildSessionGreeting(ctx, dir, 'update', 'en')
    assert.match(enGreeting, /Update/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('no configured model gives a clear no-model error for translation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-ai-'))
  try {
    const ctx = { get: name => name === 'agentDefaultModel' ? { currentSelection: () => undefined } : undefined }
    await assert.rejects(() => translateMarkdown(ctx, dir, '未配置模型专用文本', 'en'), error => error instanceof StoreError && error.code === 'no-model')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('listAvailableModels degrades to empty lists without llm', async () => {
  const ctx = { get: () => undefined }
  assert.deepEqual(await listAvailableModels(ctx, 'p'), { providers: [], models: [] })
})


test('prompts are composed from reusable segments across local/remote and init/update modes', async () => {
  const localInit = composeFlowBase('init', 'local')
  const localUpdate = composeFlowBase('update', 'local')
  const remoteInit = composeFlowBase('init', 'remote')
  const remoteUpdate = composeFlowBase('update', 'remote')
  assert.deepEqual(localInit.segments.map(s => s.id), ['common', 'sourceLocal', 'credentialLocal', 'initWorkflow'])
  assert.deepEqual(remoteInit.segments.map(s => s.id), ['common', 'sourceRemote', 'remoteRuntime', 'credentialRemote', 'initWorkflow'])
  assert.deepEqual(localUpdate.segments.map(s => s.id), ['common', 'sourceLocal', 'credentialLocal', 'updateWorkflow'])
  assert.deepEqual(remoteUpdate.segments.map(s => s.id), ['common', 'sourceRemote', 'remoteRuntime', 'credentialRemote', 'updateWorkflow'])
  for (const flow of [localInit, localUpdate, remoteInit, remoteUpdate]) {
    assert.equal(flow.segments.filter(s => s.id === 'common').length, 1)
    assert.ok(flow.segments.find(s => s.id === 'common').text.includes(PROMPT_SEGMENTS.common.text))
  }
  assert.match(FIXED_REMOTE_INIT_FLOW, /固定流程：以远程信息初始化机器上下文/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /remote_facts/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /save_remote_credential/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /discard_remote_credential/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /keyPath/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /privateKey/u)
  assert.match(FIXED_REMOTE_UPDATE_FLOW, /固定流程：以远程信息更新机器上下文/u)
  assert.match(FIXED_REMOTE_INIT_FLOW, /不要调用.*detect/u)
  const runtime = renderRemoteRuntimeSegment({
    probeId: 'p-123',
    targetLabel: 'box（id: m1）',
    targetId: 'm1',
    connectionLabel: '10.0.0.5:22，用户 dev',
    canSaveCredential: true,
    credentialReused: false,
    defaultRefName: 'SSH_BOX',
  })
  assert.match(runtime, /p-123/u)
  assert.match(runtime, /SSH_BOX/u)
  assert.match(runtime, /remote_facts/u)
  const keyRuntime = renderRemoteRuntimeSegment({
    probeId: 'p-456',
    targetLabel: 'winbox',
    connectionLabel: '192.168.5.20:22，用户 Aeroscis',
    authType: 'privateKey',
    keyPath: '~/.ssh/id_ed25519',
    credentialSource: 'keyFile',
    canSaveCredential: false,
    credentialReused: false,
  })
  assert.match(keyRuntime, /privateKey/u)
  assert.match(keyRuntime, /~\/\.ssh\/id_ed25519/u)
  assert.match(keyRuntime, /无需保存凭据/u)

  const dir = mkdtempSync(join(tmpdir(), 'mc-prompts-'))
  try {
    const { ctx } = fakeCtx()
    const composition = await getFlowComposition(ctx, dir, {
      kind: 'init',
      source: 'remote',
      locale: 'en',
      runtime: { probeId: 'p-123', targetLabel: 'box', targetId: 'm1', connectionLabel: 'host', canSaveCredential: false },
    })
    assert.equal(composition.mode, 'remote-init')
    assert.ok(composition.segments.every(segment => /translated/u.test(segment.text)))
    assert.match(await getFixedFlow(ctx, dir, 'init', 'en', 'remote'), /translated/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
