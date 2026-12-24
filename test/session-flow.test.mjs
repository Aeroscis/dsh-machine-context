import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { saveAiConfig } from '../lib/ai.js'
import {
  createPromptInstructionsMessage,
  resolveDefaultWorkspace,
  startMachineContextSession,
  tryRenameSession,
} from '../lib/session-flow.js'

function createMockContext(options = {}) {
  const state = {
    created: [],
    sent: [],
    selected: [],
    renamed: [],
  }
  const workspace = { id: 'w-default', path: '/tmp/default-workspace', title: 'default-workspace' }
  const agent = {
    model: { select(selection) { state.selected.push(selection) } },
    followup(message) { state.sent.push(message) },
  }
  const ctx = {
    get(name) {
      if (name === 'workspaceRegistry') {
        return {
          list: () => options.workspaces ?? [workspace],
          get: id => id === workspace.id ? workspace : undefined,
          create: async () => workspace,
        }
      }
      if (name === 'workspaceController') {
        return {
          initializeDefault: async () => options.defaultWorkspace === false
            ? undefined
            : { workspace: { workspaceId: workspace.id } },
        }
      }
      if (name === 'sessionController') {
        return {
          create: async request => {
            state.created.push(request)
            return { sessionId: options.sessionId ?? 'session-flow-1' }
          },
          rename: async request => {
            state.renamed.push(request)
            return { title: request.title, seq: 1 }
          },
        }
      }
      if (name === 'agents') return { get: id => id === (options.sessionId ?? 'session-flow-1') ? agent : undefined }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'default-p', model: 'default-m' }) }
      if (name === 'workingDirectory') return { defaultDirectory: '/tmp/default-dir' }
      if (name === 'llm') return undefined
      return undefined
    },
  }
  return { ctx, workspace, state }
}

test('resolveDefaultWorkspace prefers initializeDefault then falls back to workspace list', async () => {
  let { ctx } = createMockContext()
  const workspace = await resolveDefaultWorkspace(ctx)
  assert.equal(workspace.id, 'w-default')

  const fallback = createMockContext({ defaultWorkspace: false })
  const fallbackWorkspace = await resolveDefaultWorkspace(fallback.ctx)
  assert.equal(fallbackWorkspace.id, 'w-default')
})

test('startMachineContextSession creates a session, queues injected instructions, and sends greeting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-flow-'))
  try {
    const { ctx, state } = createMockContext()
    const pendingPrompts = new Map()
    const result = await startMachineContextSession(ctx, {
      dataDir: dir,
      pendingPrompts,
      kind: 'init',
      locale: 'zh',
    })
    assert.equal(result.sessionId, 'session-flow-1')
    assert.equal(result.workspaceId, 'w-default')
    assert.equal(state.created[0].workspaceId, 'w-default')
    const pending = pendingPrompts.get('session-flow-1')
    assert.ok(pending)
    assert.equal(pending.kind, 'init')
    assert.match(pending.instructions, /固定流程：以本机信息初始化/u)
    assert.match(pending.instructions, /SMR 叠瓦盘/u)
    assert.equal(state.sent.length, 1)
    assert.equal(state.sent[0].source.kind, 'user')
    assert.match(state.sent[0].content[0].text, /初始化/u)

    // 插件单独配置模型时，只对本次会话选择模型，不保存默认
    saveAiConfig(dir, { provider: 'custom-p', model: 'custom-m' })
    const second = await startMachineContextSession(ctx, {
      dataDir: dir,
      pendingPrompts,
      kind: 'update',
      locale: 'zh',
    })
    assert.equal(second.sessionId, 'session-flow-1')
    assert.deepEqual(state.selected, [{ provider: 'custom-p', model: 'custom-m' }])
    assert.match(pendingPrompts.get('session-flow-1').instructions, /固定流程：以本机信息更新/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('prompt instructions message has instructions source and session rename is best effort', async () => {
  const message = createPromptInstructionsMessage('<system-reminder>hi</system-reminder>', 'init')
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'machine-context-prompt')
  assert.equal(message.source.form, 'instructions')
  assert.equal(message.source.mode, 'init')

  const { ctx, state } = createMockContext()
  assert.equal(await tryRenameSession(ctx, 'session-flow-1', 'title'), true)
  assert.equal(state.renamed[0].title, 'title')
  assert.equal(await tryRenameSession({ get: () => undefined }, 'x', 'y'), false)
})
