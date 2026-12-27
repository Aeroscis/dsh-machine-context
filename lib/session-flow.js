/**
 * dsh-machine-context — 初始化/更新会话流程。
 *
 * 面板按钮触发：插件新建一个普通 DSH 会话（落在默认工作区），把固定流程 +
 * 策略区作为 instructions 上下文在第一步注入，再发一条用户可见的开场消息唤醒它。
 * 不再注册 `/machine-context-init` 之类的斜杠命令/skill。
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'

import { resolveAiRoute } from './ai.js'
import { buildSessionGreeting, buildSessionInstructions } from './prompts.js'
import { StoreError } from './store.js'

/**
 * 读工作区的主目录。DSH 0.4 起 Workspace 实体不再带 path，目录由默认环境的主目录给出
 * （registry.environments.mainDirectory(workspace.defaultEnvironmentId)）；
 * 更早的宿主没有 environments，仍读 workspace.path。
 * @param {object|undefined} registry 宿主 workspaceRegistry 服务。
 * @param {object|undefined} workspace 宿主 Workspace 实体。
 * @returns {string} 主目录路径；宿主没有给出时返回空字符串。
 */
export function workspaceMainDirectory(registry, workspace) {
  const environments = registry?.environments
  if (workspace?.defaultEnvironmentId !== undefined
    && environments !== undefined
    && typeof environments.mainDirectory === 'function') {
    try {
      const directory = environments.mainDirectory(workspace.defaultEnvironmentId)
      if (typeof directory === 'string' && directory.length > 0) return directory
    } catch {
      /* 环境记录读不到时退回旧宿主的 workspace.path */
    }
  }
  return typeof workspace?.path === 'string' ? workspace.path : ''
}

/** 取默认工作区：优先官方默认工作区，其次第一个工作区，最后回退 workingDirectory.defaultDirectory。 */
export async function resolveDefaultWorkspace(ctx) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.list !== 'function') {
    throw new StoreError('no-workspace', '宿主没有工作区服务，无法创建会话')
  }
  const controller = ctx.get('workspaceController')
  if (controller !== undefined && typeof controller.initializeDefault === 'function') {
    try {
      const result = await controller.initializeDefault(AbortSignal.timeout(5000))
      const id = result?.workspace?.workspaceId
      if (typeof id === 'string' && id.length > 0) {
        const workspace = registry.get(id)
        if (workspace !== undefined) return workspace
      }
    } catch {
      /* 回退到已有工作区列表 */
    }
  }
  const list = registry.list()
  if (Array.isArray(list) && list.length > 0) return list[0]
  const workingDirectory = ctx.get('workingDirectory')
  const dir = workingDirectory?.defaultDirectory
  if (typeof dir === 'string' && dir.length > 0) {
    try {
      mkdirSync(dir, { recursive: true })
      return await registry.create(dir, 'default-workspace')
    } catch {
      /* fall through */
    }
  }
  throw new StoreError('no-workspace', '找不到默认工作区，也没有可用的默认目录')
}

function makeUserMessage(text) {
  return {
    id: `msg-mc-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

/** 构造注入给初始化/更新会话的 instructions 消息。 */
export function createPromptInstructionsMessage(instructions, kind) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: instructions }],
    source: {
      kind: 'machine-context-prompt',
      form: 'instructions',
      mode: kind,
    },
  }
}

/**
 * 启动初始化/更新会话。
 * @param ctx host Cordis 上下文。
 * @param options.dataDir 插件数据目录。
 * @param options.pendingPrompts index.js 持有的 Map<sessionId, {instructions, kind}>。
 * @param options.kind 'init' | 'update'。
 * @param options.source 'local' | 'remote'（默认 local）。
 * @param options.runtime 远程流程的运行时上下文（probeId、连接信息等，不含秘密）。
 * @param options.locale 客户端语言。
 */
export async function startMachineContextSession(ctx, options) {
  const { dataDir, pendingPrompts, kind, locale } = options
  const source = options.source === 'remote' ? 'remote' : 'local'
  const runtime = options.runtime
  if (kind !== 'init' && kind !== 'update') {
    throw new StoreError('invalid-input', 'kind 只能是 init 或 update')
  }
  const instructions = await buildSessionInstructions(ctx, dataDir, kind, locale, { source, runtime })
  const greeting = await buildSessionGreeting(ctx, dataDir, kind, locale, source)
  const workspace = await resolveDefaultWorkspace(ctx)
  const registry = ctx.get('workspaceRegistry')
  const controller = ctx.get('sessionController')
  if (controller === undefined || typeof controller.create !== 'function') {
    throw new StoreError('unavailable', '宿主没有提供 sessionController，无法创建会话')
  }
  const created = await controller.create({ workspaceId: workspace.id })
  const sessionId = created?.sessionId
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    throw new StoreError('failed', '会话创建失败：sessionController 没有返回 sessionId')
  }
  pendingPrompts.set(sessionId, { instructions, kind })
  const cleanupTimer = setTimeout(() => { pendingPrompts.delete(sessionId) }, 10 * 60 * 1000)
  cleanupTimer.unref?.()
  const agents = ctx.get('agents')
  const agent = typeof agents?.get === 'function' ? agents.get(sessionId) : undefined
  if (agent === undefined) {
    pendingPrompts.delete(sessionId)
    throw new StoreError('failed', '会话已创建但找不到活动 Agent')
  }
  // 插件单独配置了模型路由时，仅修改这个新会话的选择，不改用户默认模型。
  const route = resolveAiRoute(ctx, dataDir)
  if (route?.source === 'plugin' && typeof agent.model?.select === 'function') {
    try {
      agent.model.select({ provider: route.provider, model: route.model })
    } catch {
      /* 路由选择失败时退回会话默认模型 */
    }
  }
  try {
    agent.followup(makeUserMessage(greeting))
  } catch (error) {
    pendingPrompts.delete(sessionId)
    throw new StoreError('failed', `开场消息未能送入会话：${error instanceof Error ? error.message : String(error)}`)
  }
  return {
    sessionId,
    workspaceId: workspace.id,
    workspacePath: workspaceMainDirectory(registry, workspace),
    title: typeof workspace.title === 'string' ? workspace.title : '',
  }
}

/** 给会话设置一个容易辨认的标题（尽力而为，失败不影响流程）。 */
export async function tryRenameSession(ctx, sessionId, title) {
  const controller = ctx.get('sessionController')
  if (controller === undefined || typeof controller.rename !== 'function') return false
  try {
    await controller.rename({ sessionId, title })
    return true
  } catch {
    return false
  }
}
