/**
 * dsh-machine-context — 前端面板用的 HTTP 路由。
 *
 *   GET  /state              — 机器清单、当前主机名、凭据配置状态
 *   POST /save               — 新增或修改一台机器
 *   POST /delete             — 按 id 删除一台机器
 *   POST /service/save       — 新增或修改某台机器下的一个服务
 *   POST /service/delete     — 从某台机器下删除一个服务
 *   POST /credentials/resolve — 读取当前凭据值（仅面板弹窗回显，供覆盖输入）
 *   POST /credentials/set    — 把凭据值写入宿主凭据服务
 *   POST /credentials/unset  — 从宿主凭据服务移除凭据
 *   GET  /detect             — 识别本机可自动读取的原始事实（含自定义脚本）
 *   GET  /fields             — 自定义字段定义列表
 *   POST /fields/save        — 保存自定义字段定义列表
 *   GET  /settings           — 插件 AI 配置与可用 provider/模型
 *   POST /settings           — 保存插件 AI 配置
 *   GET  /injection-settings — 首步注入设置（每台机器最多显示的服务数）
 *   POST /injection-settings — 保存首步注入设置
 *   GET  /models             — 某 provider 的可用模型
 *   GET  /policy             — 当前语言下的可编辑策略区（非中文按需翻译）
 *   POST /policy             — 保存某语言的用户策略覆盖版
 *   POST /policy/reset       — 清除某语言的覆盖版
 *   GET  /prompt             — 查看某模式的固定流程拼装片段 + 当前策略区
 *   POST /sessions/init      — 启动以本机信息初始化记录的 AI 会话
 *   POST /sessions/update    — 启动以本机信息更新记录的 AI 会话
 *   GET  /remote/ssh-keys    — 列出本机 ~/.ssh 下可选的私钥文件名
 *   GET  /local/key-status   — 检查某个私钥路径是否存在且是有效私钥（只返回状态）
 *   POST /local/key-pick     — 在宿主桌面打开文件选择框选私钥文件
 *   POST /remote/start       — 远程 SSH 采集后启动远程初始化/更新会话
 *   GET  /export             — 全量导出机器上下文（不含凭据值）
 *   POST /import/preview     — 导入前预览（校验、本机匹配、凭据引用、冲突）
 *   POST /import             — 应用导入（覆盖或按主机名增量合并）
 *   GET  /windows/aux/status — Windows 辅助：本机 OpenSSH 服务状态与最近一次安装任务
 *   POST /windows/aux/ssh/install — Windows 辅助：启动本机 OpenSSH Server 一键安装（会弹 UAC）
 *
 * 可信请求判断沿用本机回环 / 已声明 authority + 同源策略；所有响应一律 JSON。
 */

import { hostname as osHostname } from 'node:os'
import { randomUUID } from 'node:crypto'

import { listAvailableModels, loadAiConfig, saveAiConfig } from './ai.js'
import { accessAuthTypeOf } from './fields.js'
import { createLandropService, LANDROP_UDP_PORT } from './landrop.js'
import { getEffectivePolicy, getFlowComposition, PROMPT_MODES, resetPromptOverride, savePromptOverride } from './prompts.js'
import { collectRemoteFacts, connectionLabel, defaultRefName, inferSshAuthType, inspectPrivateKeyPath, listLocalSshPrivateKeys, normalizeRemoteConnection, pickPrivateKeyFile, readLocalSshPrivateKey, readPrivateKeyAtPath } from './remote.js'
import { startMachineContextSession, tryRenameSession } from './session-flow.js'
import { loadInjectionSettings, saveInjectionSettings } from './settings.js'
import { StoreError } from './store.js'
import { applyImport, buildExport, previewImport } from './transfer.js'
import { createWindowsAuxService } from './windows-aux.js'

export const API_PREFIX = '/dsh-machine-context/api'
const MAX_BODY_BYTES = 4 * 1024 * 1024

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify(payload))
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new StoreError('invalid-input', '请求体过大')
    chunks.push(buffer)
  }
  if (size === 0) return {}
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    throw new StoreError('invalid-input', '请求体不是合法的 JSON')
  }
}

function isLoopbackAuthority(host) {
  const lower = host.toLowerCase()
  const name = lower.startsWith('[')
    ? lower.slice(0, lower.indexOf(']') + 1)
    : (lower.split(':')[0] ?? '')
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

function isTrustedRequest(req, trustedHosts) {
  const host = req.headers.host
  if (typeof host === 'string' && host.length > 0) {
    const trusted = isLoopbackAuthority(host)
      || trustedHosts.some(entry => entry.toLowerCase() === host.toLowerCase())
    if (!trusted) return false
  }
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

function errorPayload(error) {
  if (error instanceof StoreError) return { ok: false, code: error.code, message: error.message }
  return { ok: false, code: 'error', message: error instanceof Error ? error.message : String(error) }
}

/**
 * 构造路由表。
 * @param {{
 *   ctx: import('@deepseek-ai/cordis').Context,
 *   dataDir: string,
 *   store: import('./store.js').MachineContextStore,
 *   fieldStore: import('./custom-fields.js').CustomFieldStore,
 *   pendingPrompts: Map<string, {instructions: string, kind: string}>,
 *   state: () => Promise<object>,
 *   detect: () => Promise<object>,
 *   log: (level: string, message: string) => void,
 *   trustedHosts: () => string[],
 *   setCredential: (ref: string, value: string) => Promise<void>,
 *   unsetCredential: (ref: string) => Promise<void>,
 *   describeCredential: (ref: string) => Promise<object | undefined>,
 * }} host
 */
export function createRoutes(host) {
  const { ctx, dataDir, store, state, log } = host
  const fieldStore = host.fieldStore
  const getHostname = typeof host.getHostname === 'function' ? host.getHostname : osHostname
  const pendingProbes = host.pendingProbes ?? new Map()
  const landrop = host.landrop ?? createLandropService({
    dataDir,
    store,
    fieldStore,
    getHostname,
    log: (level, message) => log(level, message),
  })
  const windowsAux = host.windowsAux ?? createWindowsAuxService({ dataDir, log })

  function pickConnectionHost(machine) {
    if (machine === null || machine === undefined) return ''
    const addresses = Array.isArray(machine.addresses) ? machine.addresses : []
    const lan = addresses.find(row => String(row?.type ?? '').toLowerCase() === 'lan' && typeof row?.value === 'string' && row.value.trim().length > 0)
    if (lan !== undefined) return lan.value.trim()
    return typeof machine.hostname === 'string' ? machine.hostname.trim() : ''
  }

  function sshAccessRows(machine) {
    const rows = []
    if (!Array.isArray(machine?.access)) return rows
    machine.access.forEach((row, index) => {
      if (row !== null && typeof row === 'object' && String(row.protocol ?? '').trim().toLowerCase() === 'ssh') {
        rows.push({ row, index })
      }
    })
    return rows
  }

  async function describeCredentialSafe(ref) {
    if (typeof host.describeCredential !== 'function') return undefined
    try { return await host.describeCredential(ref) } catch { return undefined }
  }

  async function resolveCredentialSafe(ref) {
    if (typeof host.resolveCredential !== 'function') return undefined
    try { return await host.resolveCredential(ref) } catch { return undefined }
  }

  async function connectionFromExistingAccess(machine, accessIndex) {
    const rows = sshAccessRows(machine)
    if (rows.length === 0) {
      throw new StoreError('remote-connection-needed', '这条记录还没有 SSH 登录方式，请填写远程连接信息')
    }
    let chosen
    if (Number.isInteger(accessIndex)) {
      chosen = rows.find(item => item.index === accessIndex)
      if (chosen === undefined) throw new StoreError('invalid-input', '所选登录方式不是有效的 SSH 行')
    } else {
      for (const item of rows) {
        const type = accessAuthTypeOf(item.row)
        if (type === 'privateKey') {
          const keyPath = typeof item.row.keyPath === 'string' ? item.row.keyPath.trim() : ''
          if (keyPath.length > 0 && inspectPrivateKeyPath(keyPath, { sshDir: host.sshDir }).ok) { chosen = item; break }
        } else if (type === 'password') {
          const ref = typeof item.row.authRef === 'string' ? item.row.authRef.trim() : ''
          if (ref.length > 0) {
            const info = await describeCredentialSafe(ref)
            if (info?.configured === true) { chosen = item; break }
          }
        } else {
          const alias = typeof item.row.alias === 'string' ? item.row.alias.trim() : ''
          if (alias.length > 0) { chosen = item; break }
        }
      }
      if (chosen === undefined) chosen = rows.find(item => typeof item.row.alias === 'string' && item.row.alias.trim().length > 0)
      if (chosen === undefined) chosen = rows[0]
    }
    const row = chosen.row
    const accessAuthType = accessAuthTypeOf(row)
    const authRef = typeof row.authRef === 'string' ? row.authRef.trim() : ''
    const keyPath = typeof row.keyPath === 'string' ? row.keyPath.trim() : ''
    const alias = typeof row.alias === 'string' ? row.alias.trim() : ''
    const targetHost = pickConnectionHost(machine)
    const port = typeof row.port === 'string' && row.port.trim().length > 0 ? row.port.trim() : '22'
    const user = typeof row.user === 'string' ? row.user.trim() : ''
    if (accessAuthType === 'privateKey') {
      if (keyPath.length === 0) {
        throw new StoreError('remote-connection-needed', '这条记录的私钥文件路径为空，请在面板填写或选择本机私钥路径')
      }
      let privateKey
      try {
        privateKey = readPrivateKeyAtPath(keyPath, { sshDir: host.sshDir })
      } catch (error) {
        throw new StoreError('remote-connection-needed', error instanceof Error ? error.message : String(error))
      }
      const connection = normalizeRemoteConnection({
        method: 'ssh',
        host: targetHost,
        port,
        user,
        authType: 'privateKey',
        privateKey,
      })
      return {
        connection,
        credentialValue: undefined,
        credentialSource: 'reused',
        canSaveCredential: false,
        accessIndex: chosen.index,
        accessAuthType,
        keyPath,
      }
    }
    if (authRef.length > 0) {
      const resolved = await resolveCredentialSafe(authRef)
      if (resolved !== undefined && typeof resolved.value === 'string' && resolved.value.length > 0) {
        const authType = inferSshAuthType(resolved.value)
        const connection = normalizeRemoteConnection({
          method: 'ssh',
          host: targetHost,
          port,
          user,
          alias,
          authType,
          ...(authType === 'privateKey' ? { privateKey: resolved.value } : { secret: resolved.value }),
        })
        return { connection, credentialValue: resolved.value, credentialSource: 'reused', canSaveCredential: false, accessIndex: chosen.index, accessAuthType, keyPath }
      }
      if (alias.length === 0) {
        throw new StoreError('remote-credential-missing', `登录凭据「${authRef}」尚未在 DSH 凭据服务中配置，请先在面板设置凭据或重新填写远程连接信息`)
      }
    }
    if (alias.length > 0) {
      const connection = normalizeRemoteConnection({
        method: 'ssh',
        host: targetHost.length > 0 ? targetHost : 'alias',
        port,
        user,
        alias,
        authType: 'agent',
      })
      return { connection, credentialValue: undefined, credentialSource: 'reused', canSaveCredential: false, accessIndex: chosen.index, accessAuthType, keyPath }
    }
    throw new StoreError('remote-connection-needed', '这条记录的 SSH 登录方式没有可用的凭据引用或别名，请填写远程连接信息')
  }

  function promptForMode(mode) {
    return PROMPT_MODES[mode] ?? PROMPT_MODES['local-init']
  }

  function publicCredentialInfo(info) {
    return {
      configured: info.configured === true,
      ...(typeof info.source === 'string' ? { source: info.source } : {}),
      ...(typeof info.masked === 'string' ? { masked: info.masked } : {}),
      ...(typeof info.writable === 'boolean' ? { writable: info.writable } : {}),
    }
  }

  async function stateWithCredential(ref) {
    const next = await state()
    if (typeof host.describeCredential !== 'function') return next
    const info = await host.describeCredential(ref)
    const authStatus = { ...next.authStatus }
    if (info === undefined) delete authStatus[ref]
    else authStatus[ref] = publicCredentialInfo(info)
    return { ...next, authStatus }
  }

  function route(path, methodOrMap, singleImpl) {
    const handlers = typeof methodOrMap === 'string'
      ? { [methodOrMap]: singleImpl }
      : methodOrMap
    const methods = Object.keys(handlers)
    return {
      path,
      async handle(req, res) {
        try {
          const method = (req.method ?? 'GET').toUpperCase()
          const impl = handlers[method]
          if (impl === undefined) {
            res.setHeader('allow', methods.join(', '))
            sendJson(res, 405, { ok: false, code: 'invalid-input', message: `本接口只接受 ${methods.join(' / ')}` })
            return
          }
          if (!isTrustedRequest(req, host.trustedHosts())) {
            sendJson(res, 403, { ok: false, code: 'forbidden', message: 'untrusted origin：请求来源不是本机回环或已声明的 authority' })
            return
          }
          const url = new URL(req.url ?? '/', 'http://local')
          const body = method === 'POST' ? await readJsonBody(req) : {}
          const result = await impl(body, url)
          sendJson(res, 200, result)
        } catch (error) {
          log('warn', `${path} 处理失败：${error instanceof Error ? error.message : String(error)}`)
          sendJson(res, 200, errorPayload(error))
        }
      },
    }
  }

  return [
    route(`${API_PREFIX}/state`, 'GET', async () => ({ ok: true, state: await state() })),
    route(`${API_PREFIX}/save`, 'POST', async (body) => {
      if (body.machine === null || typeof body.machine !== 'object' || Array.isArray(body.machine)) {
        throw new StoreError('invalid-input', '请求缺少 machine 对象')
      }
      const machine = store.upsert(body.machine)
      return { ok: true, machine, state: await state() }
    }),
    route(`${API_PREFIX}/delete`, 'POST', async (body) => {
      const id = typeof body.id === 'string' ? body.id.trim() : ''
      if (id.length === 0) throw new StoreError('invalid-input', '请求缺少要删除的机器 id')
      const removed = store.remove(id)
      return { ok: true, deletedId: removed.id, state: await state() }
    }),
    route(`${API_PREFIX}/reorder`, 'POST', async (body) => {
      const order = store.reorder(body.ids)
      return { ok: true, order, state: await state() }
    }),
    route(`${API_PREFIX}/service/save`, 'POST', async (body) => {
      const machineId = typeof body.machineId === 'string' ? body.machineId.trim() : ''
      if (machineId.length === 0) throw new StoreError('invalid-input', '请求缺少机器 id')
      if (body.service === null || typeof body.service !== 'object' || Array.isArray(body.service)) {
        throw new StoreError('invalid-input', '请求缺少 service 对象')
      }
      const result = store.upsertService(machineId, body.service)
      return { ok: true, service: result.service, machine: result.machine, created: result.created, state: await state() }
    }),
    route(`${API_PREFIX}/service/delete`, 'POST', async (body) => {
      const machineId = typeof body.machineId === 'string' ? body.machineId.trim() : ''
      const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : ''
      if (machineId.length === 0) throw new StoreError('invalid-input', '请求缺少机器 id')
      if (serviceId.length === 0) throw new StoreError('invalid-input', '请求缺少要删除的服务 id')
      const result = store.removeService(machineId, serviceId)
      return { ok: true, deletedId: result.removed.id, machine: result.machine, state: await state() }
    }),
    route(`${API_PREFIX}/credentials/set`, 'POST', async (body) => {
      const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
      const value = typeof body.value === 'string' ? body.value : ''
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(ref)) {
        throw new StoreError('invalid-input', '凭据引用名只能由字母、数字、下划线组成，且不能以数字开头（例如 SSH_HOMELAB）')
      }
      if (value.trim().length === 0) throw new StoreError('invalid-input', '凭据值不能为空')
      await host.setCredential(ref, value)
      return { ok: true, state: await stateWithCredential(ref) }
    }),
    route(`${API_PREFIX}/credentials/resolve`, 'POST', async (body) => {
      const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(ref)) {
        throw new StoreError('invalid-input', '凭据引用名只能由字母、数字、下划线组成，且不能以数字开头（例如 SSH_HOMELAB）')
      }
      const resolved = await resolveCredentialSafe(ref)
      const value = resolved !== null && typeof resolved === 'object' && typeof resolved.value === 'string' ? resolved.value : ''
      return { ok: true, value }
    }),
    route(`${API_PREFIX}/credentials/unset`, 'POST', async (body) => {
      const ref = typeof body.ref === 'string' ? body.ref.trim() : ''
      if (ref.length === 0) throw new StoreError('invalid-input', '请求缺少凭据引用名')
      await host.unsetCredential(ref)
      return { ok: true, state: await stateWithCredential(ref) }
    }),
    route(`${API_PREFIX}/detect`, 'GET', async () => ({ ok: true, facts: await host.detect() })),
    route(`${API_PREFIX}/fields`, 'GET', async () => ({ ok: true, fields: host.fieldStore.read() })),
    route(`${API_PREFIX}/fields/save`, 'POST', async (body) => {
      const fields = host.fieldStore.write(body.fields)
      return { ok: true, fields }
    }),
    route(`${API_PREFIX}/settings`, {
      GET: async () => {
        const config = loadAiConfig(dataDir)
        const available = await listAvailableModels(ctx, config.provider)
        let defaultSelection
        try {
          const defaults = ctx.get('agentDefaultModel')
          const selection = defaults?.currentSelection?.()
          if (selection?.provider && selection?.model) {
            defaultSelection = { provider: selection.provider, model: selection.model }
          }
        } catch { /* ignore */ }
        return {
          ok: true,
          config,
          providers: available.providers,
          models: available.models,
          ...(defaultSelection === undefined ? {} : { defaultSelection }),
        }
      },
      POST: async (body) => {
        const config = saveAiConfig(dataDir, { provider: body.provider, model: body.model })
        return { ok: true, config }
      },
    }),
    route(`${API_PREFIX}/injection-settings`, {
      GET: async () => ({ ok: true, ...loadInjectionSettings(dataDir) }),
      POST: async (body) => ({ ok: true, ...saveInjectionSettings(dataDir, body) }),
    }),
    route(`${API_PREFIX}/windows/aux/status`, 'GET', async () => ({ ok: true, ...(await windowsAux.status()) })),
    route(`${API_PREFIX}/windows/aux/ssh/install`, 'POST', async () => ({ ok: true, ...(await windowsAux.startSshInstall()) })),
    route(`${API_PREFIX}/models`, 'GET', async (_body, url) => {
      const provider = (url.searchParams.get('provider') ?? '').trim()
      const available = await listAvailableModels(ctx, provider)
      return { ok: true, providers: available.providers, models: available.models }
    }),
    route(`${API_PREFIX}/policy`, {
      GET: async (_body, url) => {
        const locale = (url.searchParams.get('locale') ?? 'zh').trim() || 'zh'
        const policy = await getEffectivePolicy(ctx, dataDir, locale)
        return { ok: true, ...policy }
      },
      POST: async (body) => {
        const locale = typeof body.locale === 'string' && body.locale.trim().length > 0 ? body.locale.trim() : 'zh'
        const text = typeof body.text === 'string' ? body.text : ''
        savePromptOverride(dataDir, locale, text)
        const policy = await getEffectivePolicy(ctx, dataDir, locale)
        return { ok: true, ...policy }
      },
    }),
    route(`${API_PREFIX}/policy/reset`, 'POST', async (body) => {
      const locale = typeof body.locale === 'string' && body.locale.trim().length > 0 ? body.locale.trim() : 'zh'
      resetPromptOverride(dataDir, locale)
      try {
        const policy = await getEffectivePolicy(ctx, dataDir, locale)
        return { ok: true, ...policy, reset: true }
      } catch (error) {
        if (error instanceof StoreError && error.code === 'no-model') {
          return {
            ok: true,
            locale,
            reset: true,
            text: null,
            source: null,
            translationError: { code: error.code, message: error.message },
          }
        }
        throw error
      }
    }),
    route(`${API_PREFIX}/prompt`, 'GET', async (_body, url) => {
      const mode = url.searchParams.get('mode') ?? 'local-init'
      if (!Object.prototype.hasOwnProperty.call(PROMPT_MODES, mode)) {
        throw new StoreError('invalid-input', `未知的 prompt 模式：${mode}`)
      }
      const locale = (url.searchParams.get('locale') ?? 'zh').trim() || 'zh'
      const spec = promptForMode(mode)
      const [composition, policy] = await Promise.all([
        getFlowComposition(ctx, dataDir, { kind: spec.kind, source: spec.source, locale }),
        getEffectivePolicy(ctx, dataDir, locale),
      ])
      return {
        ok: true,
        mode,
        kind: spec.kind,
        source: spec.source,
        title: composition.title,
        heading: composition.heading,
        segments: composition.segments,
        fixedText: composition.text,
        policy,
      }
    }),
    route(`${API_PREFIX}/landrop/state`, 'GET', async () => ({ ok: true, state: landrop.state() })),
    route(`${API_PREFIX}/landrop/enabled`, 'POST', async (body) => {
      const next = await landrop.setEnabled(body.enabled === true)
      return { ok: true, state: next }
    }),
    route(`${API_PREFIX}/landrop/scan`, 'POST', async (body) => {
      let options = {}
      const hostRaw = typeof body.host === 'string' ? body.host.trim() : ''
      if (hostRaw.length > 0) {
        let targetHost = hostRaw
        let targetPort = LANDROP_UDP_PORT
        const colon = hostRaw.lastIndexOf(':')
        if (colon > 0 && /^\d+$/u.test(hostRaw.slice(colon + 1))) {
          targetHost = hostRaw.slice(0, colon)
          targetPort = Number(hostRaw.slice(colon + 1))
        }
        if (!/^[A-Za-z0-9._-]+$/u.test(targetHost) || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
          throw new StoreError('invalid-input', '请输入正确的设备地址（IP 或 IP:端口）')
        }
        options = { targets: [{ address: targetHost, port: targetPort }] }
      }
      const result = await landrop.scan(options)
      return { ok: true, ...result, state: landrop.state() }
    }),
    route(`${API_PREFIX}/landrop/send`, 'POST', async (body) => ({
      ok: true,
      job: landrop.send({ deviceIds: body.deviceIds, machineIds: body.machineIds }),
      state: landrop.state(),
    })),
    route(`${API_PREFIX}/landrop/respond`, 'POST', async (body) => {
      const result = await landrop.respond(body.requestId, body.action)
      return { ok: true, result, state: landrop.state() }
    }),
    route(`${API_PREFIX}/landrop/trust`, 'POST', async (body) => ({
      ok: true,
      state: landrop.updateTrust(body.fingerprint, body.action),
    })),
    route(`${API_PREFIX}/export`, 'GET', async () => {
      if (fieldStore === undefined) throw new StoreError('unavailable', '当前环境缺少自定义字段存储，无法导出')
      const hostname = getHostname()
      const data = buildExport({ store, fieldStore, dataDir, hostname })
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/gu, '-')
      const safeHost = String(hostname).replace(/[^A-Za-z0-9._-]+/gu, '_') || 'local'
      return { ok: true, filename: `machine-context-${safeHost}-${stamp}.json`, data }
    }),
    route(`${API_PREFIX}/import/preview`, 'POST', async (body) => {
      const preview = await previewImport({
        raw: body.data,
        store,
        hostname: getHostname(),
        describeCredential: host.describeCredential,
        describeKeyPath: typeof host.describeKeyPath === 'function'
          ? host.describeKeyPath
          : keyPath => inspectPrivateKeyPath(keyPath, { sshDir: host.sshDir }),
      })
      return { ok: true, preview }
    }),
    route(`${API_PREFIX}/import`, 'POST', async (body) => {
      if (fieldStore === undefined) throw new StoreError('unavailable', '当前环境缺少自定义字段存储，无法导入')
      const result = applyImport({
        raw: body.data,
        store,
        fieldStore,
        dataDir,
        hostname: getHostname(),
        options: {
          mode: body.mode,
          keepCredentialRefs: body.keepCredentialRefs !== false,
        },
      })
      return { ok: true, ...result, state: await state() }
    }),
    route(`${API_PREFIX}/sessions/init`, 'POST', async (body) => {
      const locale = typeof body.locale === 'string' && body.locale.trim().length > 0 ? body.locale.trim() : 'zh'
      const result = await startMachineContextSession(ctx, {
        dataDir,
        pendingPrompts: host.pendingPrompts,
        kind: 'init',
        locale,
      })
      const title = locale.toLowerCase().startsWith('zh') ? '机器上下文初始化' : 'Machine context setup'
      await tryRenameSession(ctx, result.sessionId, title)
      return { ok: true, ...result, title }
    }),
    route(`${API_PREFIX}/sessions/update`, 'POST', async (body) => {
      const locale = typeof body.locale === 'string' && body.locale.trim().length > 0 ? body.locale.trim() : 'zh'
      const result = await startMachineContextSession(ctx, {
        dataDir,
        pendingPrompts: host.pendingPrompts,
        kind: 'update',
        locale,
      })
      const title = locale.toLowerCase().startsWith('zh') ? '机器上下文更新' : 'Machine context update'
      await tryRenameSession(ctx, result.sessionId, title)
      return { ok: true, ...result, title }
    }),
    route(`${API_PREFIX}/remote/ssh-keys`, 'GET', async () => ({
      ok: true,
      keys: listLocalSshPrivateKeys(host.sshDir),
    })),
    route(`${API_PREFIX}/local/key-status`, 'GET', async (_body, url) => {
      const keyPath = (url.searchParams.get('path') ?? '').trim()
      return { ok: true, status: inspectPrivateKeyPath(keyPath, { sshDir: host.sshDir }) }
    }),
    route(`${API_PREFIX}/local/key-pick`, 'POST', async () => {
      const picked = await pickPrivateKeyFile({ sshDir: host.sshDir })
      if (picked === null || picked === undefined) return { ok: true, cancelled: true, path: '' }
      return { ok: true, cancelled: false, path: picked, status: inspectPrivateKeyPath(picked, { sshDir: host.sshDir }) }
    }),
    route(`${API_PREFIX}/remote/start`, 'POST', async (body) => {
      const mode = body.mode === 'update' ? 'update' : (body.mode === 'init' ? 'init' : '')
      if (mode.length === 0) throw new StoreError('invalid-input', 'mode 只能是 init 或 update')
      const locale = typeof body.locale === 'string' && body.locale.trim().length > 0 ? body.locale.trim() : 'zh'
      const machineId = typeof body.machineId === 'string' ? body.machineId.trim() : ''
      const data = store.read()
      const machine = machineId.length > 0 ? data.machines.find(item => item.id === machineId) : undefined
      if (machineId.length > 0 && machine === undefined) {
        throw new StoreError('not-found', '当前选中的机器记录不存在（可能已被删除）')
      }
      if (mode === 'update' && machine === undefined) {
        throw new StoreError('invalid-input', '远程更新需要一个已保存的机器记录；请先保存当前记录')
      }
      let resolved
      if (body.connection !== null && typeof body.connection === 'object' && !Array.isArray(body.connection)) {
        let rawConnection = body.connection
        let keyFilePath = ''
        if (String(rawConnection.authType ?? '') === 'keyFile') {
          const keyPath = typeof rawConnection.keyPath === 'string' ? rawConnection.keyPath.trim() : ''
          const keyName = typeof rawConnection.keyName === 'string' ? rawConnection.keyName.trim() : ''
          const privateKey = keyPath.length > 0
            ? readPrivateKeyAtPath(keyPath, { sshDir: host.sshDir })
            : readLocalSshPrivateKey(keyName, host.sshDir)
          rawConnection = { ...rawConnection, authType: 'privateKey', privateKey }
          keyFilePath = keyPath.length > 0 ? keyPath : `~/.ssh/${keyName}`
        }
        const connection = normalizeRemoteConnection(rawConnection)
        const isKeyFile = keyFilePath.length > 0
        const credentialValue = typeof connection.secret === 'string' && connection.secret.length > 0 ? connection.secret : undefined
        const canSaveCredential = !isKeyFile && credentialValue !== undefined && (connection.authType === 'password' || connection.authType === 'privateKey')
        const accessAuthType = isKeyFile
          ? 'privateKey'
          : (connection.authType === 'agent' ? 'alias' : 'password')
        resolved = {
          connection,
          credentialValue,
          credentialSource: isKeyFile ? 'keyFile' : (credentialValue !== undefined ? 'form' : 'agent'),
          canSaveCredential,
          accessIndex: undefined,
          accessAuthType,
          keyPath: keyFilePath,
        }
      } else if (mode === 'update' && machine !== undefined) {
        resolved = await connectionFromExistingAccess(machine, body.accessIndex)
      } else {
        throw new StoreError('remote-connection-needed', '请填写远程连接信息（首期支持 SSH）')
      }

      const probe = typeof host.probeRemote === 'function' ? host.probeRemote : collectRemoteFacts
      let probeResult
      try {
        probeResult = await probe(resolved.connection)
      } catch (error) {
        if (error instanceof StoreError) throw error
        throw new StoreError('remote-connect', `远程采集失败：${error instanceof Error ? error.message : String(error)}`)
      }
      const facts = probeResult?.facts
      if (facts === null || typeof facts !== 'object') {
        throw new StoreError('remote-probe', '远程采集没有返回有效事实')
      }
      const probeId = randomUUID()
      const entry = {
        probeId,
        facts,
        createdAt: Date.now(),
        secret: resolved.canSaveCredential ? resolved.credentialValue : undefined,
        canSaveCredential: resolved.canSaveCredential === true,
        credentialReused: resolved.credentialSource === 'reused',
        credentialSource: resolved.credentialSource,
        meta: {
          mode,
          method: 'ssh',
          protocol: 'ssh',
          machineId: machine?.id ?? '',
          targetName: typeof body.targetName === 'string' ? body.targetName.trim() : (machine?.name ?? ''),
  connection: {
            host: resolved.connection.host,
            port: resolved.connection.port,
            user: resolved.connection.user,
            alias: resolved.connection.alias,
            authType: resolved.accessAuthType ?? resolved.connection.authType,
            keyPath: resolved.keyPath ?? '',
          },
          accessIndex: resolved.accessIndex,
          defaultRefName: defaultRefName(facts.hostname || resolved.connection.alias || resolved.connection.host),
        },
      }
      pendingProbes.set(probeId, entry)
      const cleanupTimer = setTimeout(() => {
        const current = pendingProbes.get(probeId)
        if (current !== undefined) {
          current.secret = undefined
          pendingProbes.delete(probeId)
        }
      }, 60 * 60 * 1000)
      cleanupTimer.unref?.()

      const targetMachine = machine ?? undefined
      const targetLabel = targetMachine !== undefined
        ? `${targetMachine.name}（id: ${targetMachine.id}）`
        : (entry.meta.targetName.length > 0
          ? `新建中的记录「${entry.meta.targetName}」（尚未保存）`
          : '新建中的空白记录（尚未保存）')
      const runtime = {
        probeId,
        targetLabel,
        targetId: targetMachine?.id ?? '',
        methodLabel: 'SSH',
        connectionLabel: connectionLabel(resolved.connection),
        authType: resolved.accessAuthType ?? '',
        keyPath: resolved.keyPath ?? '',
        credentialSource: resolved.credentialSource ?? '',
        canSaveCredential: entry.canSaveCredential,
        credentialReused: entry.credentialReused,
        defaultRefName: entry.meta.defaultRefName,
      }
      try {
        const result = await startMachineContextSession(ctx, {
          dataDir,
          pendingPrompts: host.pendingPrompts,
          kind: mode,
          source: 'remote',
          runtime,
          locale,
        })
        const title = locale.toLowerCase().startsWith('zh')
          ? (mode === 'init' ? '机器上下文远程初始化' : '机器上下文远程更新')
          : (mode === 'init' ? 'Remote machine context setup' : 'Remote machine context update')
        await tryRenameSession(ctx, result.sessionId, title)
        return { ok: true, ...result, title, probeId }
      } catch (error) {
        const current = pendingProbes.get(probeId)
        if (current !== undefined) current.secret = undefined
        pendingProbes.delete(probeId)
        throw error
      }
    }),
  ]
}
