/**
 * dsh-machine-context — Host 入口。
 *
 * 关键组成：
 *   1. 每个会话首个模型请求前注入一条很小的机器名字索引（渐进式披露，不注入详情）；
 *   2. 注册按需读取/初始化工具 `machine_context`（list/services/keys/get/all_custom/detect/save/save_service/delete_service）；
 *   3. 给面板用的 HTTP 路由：机器 CRUD、本机事实检测、自定义字段脚本、AI 配置、
 *      策略区覆盖、初始化/更新会话启动；
 *   4. 面板的「以本机信息初始化记录 / 以本机信息更新记录」按钮创建普通 DSH 会话（默认工作区），
 *      在第一步注入固定流程 + 策略区（不再注册斜杠命令/skill）。
 *
 * 没有强制依赖：tools / webServer / credentials / sessionController 等按可选服务接入。
 */

import { hostname as osHostname } from 'node:os'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { CustomFieldStore, collectCustomFields } from './lib/custom-fields.js'
import { detectLocalFacts } from './lib/detect.js'
import {
  createMachineContextMessage,
  hasMachineContextMessage,
  renderInjection,
  renderStorageErrorWarning,
} from './lib/inject.js'
import { API_PREFIX, createRoutes } from './lib/routes.js'
import { createLandropService } from './lib/landrop.js'
import { loadInjectionSettings } from './lib/settings.js'
import { createPromptInstructionsMessage } from './lib/session-flow.js'
import { MachineContextStore, StoreError } from './lib/store.js'
import { createMachineContextTool } from './lib/tool.js'
import { inspectPrivateKeyPath } from './lib/remote.js'

export const name = 'dsh-machine-context'
export const version = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
).version
export const inject = []

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

export function apply(ctx) {
  const store = new MachineContextStore()
  const dataDir = dirname(store.dataFile)
  const fieldStore = new CustomFieldStore({ dataDir })
  const getHostname = () => osHostname()
  const pendingPrompts = new Map()
  const pendingProbes = new Map()
  const log = (level, message) => {
    const logger = ctx.logger
    if (logger === undefined) return
    const write = logger[level] ?? logger.info
    try {
      write?.call(logger, `[machine-context] ${message}`)
    } catch {
      /* logging must never break business flow */
    }
  }
  const landrop = createLandropService({ dataDir, store, fieldStore, getHostname, log })
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => landrop.dispose(), 'dsh-machine-context: landrop')
  }
  void landrop.startIfEnabled().catch(error => log('warn', `LanDrop 启动失败：${messageOf(error)}`))

  /** 查一个凭据引用名的配置状态（不含值）；服务不存在或查询失败返回 undefined。 */
  async function describeCredential(ref) {
    const credentials = ctx.get('credentials')
    if (credentials === undefined || typeof credentials.describe !== 'function') return undefined
    try {
      return await credentials.describe(ref)
    } catch {
      return undefined
    }
  }

  /** 解析一个凭据引用名到当前值（给宿主进程做远程 SSH 认证，以及面板凭据弹窗回显当前值供覆盖输入；不进入 state、工具返回值或导出）。 */
  async function resolveCredential(ref) {
    const credentials = ctx.get('credentials')
    if (credentials === undefined || typeof credentials.resolve !== 'function') return undefined
    try {
      return await credentials.resolve(ref)
    } catch {
      return undefined
    }
  }

  /** 从内存里取本次远程探针结果；过期/不存在返回 undefined。 */
  function remoteProbeEntry(probeId) {
    const entry = pendingProbes.get(probeId)
    if (entry === undefined) return undefined
    if (Date.now() - entry.createdAt > 60 * 60 * 1000) {
      entry.secret = undefined
      pendingProbes.delete(probeId)
      return undefined
    }
    return entry
  }

  /** 汇总状态里所有登录凭据引用的凭据配置情况，只给 UI 显示是否已配置。 */
  async function collectAuthStatus(machines) {
    const authStatus = {}
    const refs = new Set()
    for (const machine of machines) {
      for (const row of Array.isArray(machine.access) ? machine.access : []) {
        const ref = typeof row?.authRef === 'string' ? row.authRef.trim() : ''
        if (ref.length > 0) refs.add(ref)
      }
      for (const service of Array.isArray(machine.services) ? machine.services : []) {
        const ref = typeof service?.authRef === 'string' ? service.authRef.trim() : ''
        if (ref.length > 0) refs.add(ref)
      }
    }
    for (const ref of refs) {
      const info = await describeCredential(ref)
      if (info === undefined) continue
      authStatus[ref] = {
        configured: info.configured === true,
        ...(typeof info.source === 'string' ? { source: info.source } : {}),
        ...(typeof info.masked === 'string' ? { masked: info.masked } : {}),
        ...(typeof info.writable === 'boolean' ? { writable: info.writable } : {}),
      }
    }
    return authStatus
  }

  /** 汇总所有登录凭据行引用的私钥路径是否可用（只含状态，不含文件内容）。 */
  function collectKeyStatus(machines) {
    const keyStatus = {}
    for (const machine of machines) {
      for (const row of Array.isArray(machine.access) ? machine.access : []) {
        const keyPath = typeof row?.keyPath === 'string' ? row.keyPath.trim() : ''
        if (keyPath.length === 0 || Object.prototype.hasOwnProperty.call(keyStatus, keyPath)) continue
        const status = inspectPrivateKeyPath(keyPath)
        keyStatus[keyPath] = { exists: status.exists === true, ok: status.ok === true, ...(status.reason.length > 0 ? { reason: status.reason } : {}) }
      }
    }
    return keyStatus
  }

  async function buildState() {
    const snapshot = store.snapshot(getHostname())
    const credentials = ctx.get('credentials')
    const landropState = landrop.state()
    return {
      ...snapshot,
      platform: process.platform,
      credentialsAvailable: credentials !== undefined && typeof credentials.describe === 'function',
      authStatus: await collectAuthStatus(snapshot.machines),
      keyStatus: collectKeyStatus(snapshot.machines),
      landrop: {
        enabled: landropState.enabled === true,
        listening: landropState.listening === true,
        listenError: landropState.listenError ?? '',
      },
    }
  }

  /** 刚性本机事实 + 用户自定义字段脚本结果。 */
  async function detectFacts() {
    const base = detectLocalFacts()
    let custom = []
    try {
      const definitions = fieldStore.read()
      custom = await collectCustomFields(definitions)
    } catch (error) {
      log('warn', `读取/执行自定义字段脚本失败：${messageOf(error)}`)
    }
    return { ...base, custom }
  }

  // ── 首步注入：机器名字索引 +（一次性）初始化/更新流程说明 ──────
  const checkedSessions = new WeakSet()
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal?.aborted === true) return decision
    try {
      const extra = []
      const pending = agent?.id === undefined ? undefined : pendingPrompts.get(agent.id)
      if (pending !== undefined) {
        pendingPrompts.delete(agent.id)
        extra.push(createPromptInstructionsMessage(pending.instructions, pending.kind))
      }
      const session = agent?.session
      if (session !== undefined && session !== null && !checkedSessions.has(session)) {
        checkedSessions.add(session)
        if (!hasMachineContextMessage(session)) {
          let text
          try {
            const serviceLimit = loadInjectionSettings(dataDir).serviceLimit
            text = renderInjection(store.read().machines, getHostname(), { serviceLimit })
          } catch (error) {
            log('warn', `读取机器上下文失败：${messageOf(error)}`)
            text = renderStorageErrorWarning(error)
          }
          extra.push(createMachineContextMessage(text))
        }
      }
      if (extra.length === 0) return decision
      return { ...decision, messages: [...decision.messages, ...extra] }
    } catch (error) {
      log('warn', `注入机器上下文失败：${messageOf(error)}`)
      return decision
    }
  }, { prepend: true })

  // ── 按需读取 / 初始化工具 ──────────────────────────────────────
  ctx.inject(['tools'], (sctx) => {
    const tools = sctx.get('tools')
    if (tools === undefined || typeof tools.register !== 'function') return
    const tool = createMachineContextTool({
      store,
      getHostname,
      describeCredential,
      detectFacts,
      getRemoteFacts: async probeId => remoteProbeEntry(probeId)?.facts,
      saveRemoteCredential: async (probeId, ref) => {
        const entry = remoteProbeEntry(probeId)
        if (entry === undefined || typeof entry.secret !== 'string' || entry.secret.length === 0) return undefined
        const credentials = ctx.get('credentials')
        if (credentials === undefined || typeof credentials.set !== 'function') {
          throw new StoreError('unavailable', '当前 profile 没有可用的凭据服务，无法保存远程凭据')
        }
        await credentials.set(ref, entry.secret)
        entry.secret = undefined
        entry.canSaveCredential = false
        entry.savedRef = ref
        return { ref, configured: true }
      },
      discardRemoteCredential: async probeId => {
        const entry = remoteProbeEntry(probeId)
        if (entry !== undefined) {
          entry.secret = undefined
          entry.canSaveCredential = false
        }
        return { discarded: true }
      },
    })
    const dispose = tools.register(tool)
    sctx.effect(() => dispose, 'dsh-machine-context: machine_context tool')
    log('info', '已注册 machine_context 工具')
  })

  // ── 面板 HTTP 路由 ────────────────────────────────────────────
  ctx.inject(['webServer'], (sctx) => {
    const webServer = sctx.get('webServer')
    if (webServer === undefined || typeof webServer.register !== 'function') return
    const routes = createRoutes({
      ctx,
      dataDir,
      store,
      fieldStore,
      pendingPrompts,
      pendingProbes,
      landrop,
      getHostname,
      state: buildState,
      detect: detectFacts,
      log,
      trustedHosts: () => {
        const connection = ctx.get('connection')
        const hosts = connection?.trustedHosts
        return Array.isArray(hosts) ? hosts.filter(host => typeof host === 'string') : []
      },
      setCredential: async (ref, value) => {
        const credentials = ctx.get('credentials')
        if (credentials === undefined || typeof credentials.set !== 'function') {
          throw new StoreError('unavailable', '当前 profile 没有可用的凭据服务，无法保存凭据')
        }
        await credentials.set(ref, value)
      },
      unsetCredential: async (ref) => {
        const credentials = ctx.get('credentials')
        if (credentials === undefined || typeof credentials.unset !== 'function') {
          throw new StoreError('unavailable', '当前 profile 没有可用的凭据服务，无法清除凭据')
        }
        await credentials.unset(ref)
      },
      describeCredential,
      resolveCredential,
    })
    const disposers = routes.map(item => webServer.register({
      kind: 'exact',
      path: item.path,
      handler: (req, res) => item.handle(req, res),
    }))
    log('info', `mounted ${routes.length} routes under ${API_PREFIX}/*`)
    sctx.effect(() => () => {
      for (const dispose of disposers) dispose()
    }, 'dsh-machine-context: http routes')
  })
}

export default { name, version, inject, apply }
