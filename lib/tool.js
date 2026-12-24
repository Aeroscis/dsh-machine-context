/**
 * dsh-machine-context — 给模型的机器上下文工具 `machine_context`。
 *
 * 渐进式披露与初始化/更新写回：
 *   list          — 有哪些机器（名字、主机名、是否本机、角色）；不含详情
 *   services      — 某台机器下的服务索引（名称、类型、协议、端口、入口、一句描述等）
 *   all_services  — 所有机器下的服务索引（每行带所在机器名）
 *   find_service  — 按服务名或 id 反查所在机器（可带 machine 缩小范围）
 *   keys          — 某台机器已填写的字段清单；加 service 参数则列某个服务的字段清单
 *   get           — 取单个字段的内容；加 service 参数则取某个服务的字段
 *   all_custom    — 一次取该机器（或加 service 后该服务）的全部自定义文字字段
 *   detect        — 取当前机器机械可读的原始事实（含自定义字段脚本结果），供初始化/更新加工
 *   remote_facts  — 取远程 SSH 探针采集的机器事实（按 probeId）
 *   save_remote_credential / discard_remote_credential — 保存/丢弃本次远程临时凭据
 *   save          — 保存/局部更新一台机器
 *   save_service  — 新增/更新某台机器下的一个服务
 *   delete_service— 删除某台机器下的一个服务
 */

import { BUILTIN_FIELDS, ACCESS_FIELD, AUTH_REF_ROW_KEY, SERVICE_BUILTIN_FIELDS } from './fields.js'
import { StoreError, isValidAuthRef, normalizeHostname } from './store.js'

export const TOOL_NAME = 'machine_context'
export const TOOL_ACTIONS = Object.freeze(['list', 'services', 'all_services', 'find_service', 'keys', 'get', 'all_custom', 'detect', 'remote_facts', 'save', 'save_service', 'delete_service', 'save_remote_credential', 'discard_remote_credential'])

const LIST_KEYS = ['tags', 'storage', 'addresses', 'access', 'services']

function hasContent(key, value) {
  if (LIST_KEYS.includes(key)) return Array.isArray(value) && value.length > 0
  return typeof value === 'string' && value.trim().length > 0
}

function machineFields(machine) {
  const fields = []
  for (const [key, meta] of Object.entries(BUILTIN_FIELDS)) {
    const value = machine[key]
    if (hasContent(key, value)) fields.push({ key, label: meta.label, kind: meta.kind })
  }
  for (const item of machine.custom ?? []) {
    if (typeof item?.key === 'string' && item.key.length > 0) {
      fields.push({ key: item.key, label: item.key, kind: 'custom' })
    }
  }
  return fields
}

function serviceFields(service) {
  const fields = []
  for (const [key, meta] of Object.entries(SERVICE_BUILTIN_FIELDS)) {
    const value = service[key]
    if (typeof value === 'string' && value.trim().length > 0) fields.push({ key, label: meta.label, kind: meta.kind })
  }
  for (const item of service.custom ?? []) {
    if (typeof item?.key === 'string' && item.key.length > 0) {
      fields.push({ key: item.key, label: item.key, kind: 'custom' })
    }
  }
  return fields
}

function findMachine(machines, name) {
  const wanted = typeof name === 'string' ? name.trim().toLowerCase() : ''
  if (wanted.length === 0) return undefined
  return machines.find(machine => machine.name.trim().toLowerCase() === wanted)
}

function findService(machine, reference) {
  const wanted = typeof reference === 'string' ? reference.trim().toLowerCase() : ''
  if (wanted.length === 0) return undefined
  const services = machine.services ?? []
  return services.find(service => String(service.id ?? '').toLowerCase() === wanted)
    ?? services.find(service => String(service.name ?? '').trim().toLowerCase() === wanted)
}

async function serviceIndex(machine, describeCredential) {
  const rows = []
  for (const service of machine.services ?? []) {
    const row = { name: service.name }
    for (const key of ['kind', 'protocol', 'port', 'endpoint', 'description', 'authMode']) {
      if (typeof service[key] === 'string' && service[key].trim().length > 0) row[key] = service[key]
    }
    if (typeof service.authRef === 'string' && service.authRef.trim().length > 0) {
      row.authRef = service.authRef
      if (describeCredential !== undefined) {
        try {
          const info = await describeCredential(service.authRef)
          if (info !== undefined && info !== null) row.authRefConfigured = info.configured === true
        } catch {
          /* 凭据状态查不到不影响字段本身 */
        }
      }
    }
    const customKeys = (service.custom ?? []).map(item => item?.key).filter(key => typeof key === 'string' && key.length > 0)
    if (customKeys.length > 0) row.customKeys = customKeys
    rows.push(row)
  }
  return rows
}

/** 服务反查结果里的机器摘要（只用于定位物理设备，不含详情）。 */
function machineSummary(machine, currentMachineId) {
  const summary = { name: machine.name }
  if (typeof machine.hostname === 'string' && machine.hostname.trim().length > 0) summary.hostname = machine.hostname
  if (typeof machine.role === 'string' && machine.role.trim().length > 0) summary.role = machine.role
  if (machine.id === currentMachineId) summary.isCurrent = true
  return summary
}

async function addAuthStatus(rows, describeCredential) {
  if (!Array.isArray(rows) || describeCredential === undefined) return rows
  const enriched = []
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const next = { ...row }
    const ref = typeof row[AUTH_REF_ROW_KEY] === 'string' ? row[AUTH_REF_ROW_KEY].trim() : ''
    if (ref.length > 0) {
      try {
        const info = await describeCredential(ref)
        if (info !== undefined && info !== null) next.authRefConfigured = info.configured === true
      } catch {
        /* 凭据状态查不到不影响字段本身 */
      }
    }
    enriched.push(next)
  }
  return enriched
}

function errorResult(message, code = 'error') {
  return { ok: false, code, error: message }
}

async function saveMachine(rawMachine, store) {
  if (rawMachine === null || typeof rawMachine !== 'object' || Array.isArray(rawMachine)) {
    return errorResult('action="save" 需要 machine 对象', 'invalid-input')
  }
  const data = store.read()
  const input = rawMachine
  const id = typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : undefined
  let existing
  if (id !== undefined) {
    existing = data.machines.find(machine => machine.id === id)
    if (existing === undefined) return errorResult(`找不到要更新的机器 id ${JSON.stringify(id)}`, 'not-found')
  } else if (typeof input.name === 'string' && input.name.trim().length > 0) {
    existing = findMachine(data.machines, input.name)
  }
  let toSave
  if (existing !== undefined) {
    toSave = {
      ...existing,
      ...input,
      id: existing.id,
      createdAt: existing.createdAt,
      // 显式传入 undefined 的字段不会出现；空字符串等按模型给定值保存
    }
  } else {
    toSave = input
  }
  try {
    const saved = store.upsert(toSave)
    return {
      ok: true,
      id: saved.id,
      name: saved.name,
      updatedAt: saved.updatedAt,
      created: existing === undefined,
    }
  } catch (error) {
    if (error instanceof StoreError) return errorResult(error.message, error.code)
    return errorResult(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
  }
}

/**
 * 工具的核心分发；HTTP 路由测试也直接测它。
 * @param {unknown} rawArgs 模型给的参数。
 * @param {{
 *   store: import('./store.js').MachineContextStore,
 *   getHostname: () => string,
 *   describeCredential?: (ref: string) => Promise<{configured?: boolean}|undefined>,
 *   detectFacts?: () => Promise<object>,
 * }} deps
 */
export async function dispatchMachineContext(rawArgs, deps) {
  const args = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {}
  const action = typeof args.action === 'string' ? args.action.trim() : ''
  if (!TOOL_ACTIONS.includes(action)) {
    return errorResult(`action 只能是 ${TOOL_ACTIONS.join(' / ')}，收到 ${JSON.stringify(action)}`, 'invalid-input')
  }

  if (action === 'detect') {
    if (typeof deps.detectFacts !== 'function') {
      return errorResult('当前环境不支持识别本机事实', 'unavailable')
    }
    try {
      const facts = await deps.detectFacts()
      return { ok: true, facts }
    } catch (error) {
      return errorResult(`识别本机事实失败：${error instanceof Error ? error.message : String(error)}`, 'detect')
    }
  }

  if (action === 'save') {
    try {
      const machineInput = args.machine !== null && typeof args.machine === 'object' && !Array.isArray(args.machine)
        ? args.machine
        : args.machineData
      return await saveMachine(machineInput, deps.store)
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`保存失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  if (action === 'remote_facts') {
    const probeId = typeof args.probeId === 'string' ? args.probeId.trim() : ''
    if (probeId.length === 0) return errorResult('action="remote_facts" 需要 probeId 参数', 'invalid-input')
    if (typeof deps.getRemoteFacts !== 'function') return errorResult('当前环境不支持远程采集事实', 'unavailable')
    try {
      const value = await deps.getRemoteFacts(probeId)
      if (value === undefined || value === null) {
        return errorResult('找不到这次远程采集结果（可能已过期或已清理），请让用户重新点击远程按钮', 'not-found')
      }
      return { ok: true, probeId, facts: value }
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`读取远程采集结果失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  if (action === 'save_remote_credential') {
    const probeId = typeof args.probeId === 'string' ? args.probeId.trim() : ''
    const ref = typeof args.ref === 'string' ? args.ref.trim() : ''
    if (probeId.length === 0) return errorResult('action="save_remote_credential" 需要 probeId 参数', 'invalid-input')
    if (!isValidAuthRef(ref)) {
      return errorResult(`凭据引用名 ${JSON.stringify(ref)} 不合法：只能由字母、数字、下划线组成且不能以数字开头（例如 SSH_LAPTOP）`, 'invalid-input')
    }
    if (typeof deps.saveRemoteCredential !== 'function') return errorResult('当前环境不支持保存远程凭据', 'unavailable')
    try {
      const result = await deps.saveRemoteCredential(probeId, ref)
      if (result === undefined || result === null) {
        return errorResult('本次远程采集没有可保存的临时凭据（可能已保存/已丢弃，或使用的是 agent/别名）', 'unavailable')
      }
      return { ok: true, probeId, ref, saved: true }
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`保存远程凭据失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  if (action === 'discard_remote_credential') {
    const probeId = typeof args.probeId === 'string' ? args.probeId.trim() : ''
    if (probeId.length === 0) return errorResult('action="discard_remote_credential" 需要 probeId 参数', 'invalid-input')
    if (typeof deps.discardRemoteCredential !== 'function') return errorResult('当前环境不支持丢弃远程凭据', 'unavailable')
    try {
      await deps.discardRemoteCredential(probeId)
      return { ok: true, probeId, discarded: true }
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`丢弃远程凭据失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  let machines
  let hostname
  try {
    hostname = deps.getHostname()
    machines = deps.store.read().machines
  } catch (error) {
    return errorResult(error instanceof StoreError ? error.message : `读取机器上下文失败：${String(error?.message ?? error)}`, 'storage')
  }
  const current = normalizeHostname(hostname)
  const currentMatches = current.length === 0
    ? []
    : machines.filter(machine => normalizeHostname(machine.hostname) === current)
  const currentMachineId = currentMatches.length === 1 ? currentMatches[0].id : null

  if (action === 'list') {
    if (machines.length === 0) {
      return {
        ok: true,
        currentHostname: hostname,
        machines: [],
        note: '还没有登记任何机器；请在侧栏「机器上下文」面板中新建机器，或用「以本机信息初始化记录」。',
      }
    }
    return {
      ok: true,
      currentHostname: hostname,
      currentMachine: currentMachineId === null
        ? null
        : machines.find(machine => machine.id === currentMachineId)?.name ?? null,
      ...(currentMatches.length > 1 ? { ambiguousCurrent: true } : {}),
      machines: machines.map(machine => ({
        name: machine.name,
        hostname: machine.hostname,
        ...(machine.id === currentMachineId ? { isCurrent: true } : {}),
        ...(typeof machine.role === 'string' && machine.role.length > 0 ? { role: machine.role } : {}),
      })),
    }
  }

  if (action === 'all_services') {
    const services = []
    for (const item of machines) {
      for (const row of await serviceIndex(item, deps.describeCredential)) {
        services.push({ machine: item.name, ...row })
      }
    }
    return {
      ok: true,
      services,
      note: services.length === 0
        ? '还没有登记任何服务。'
        : '用 action="keys" 加 machine 与 service 查看某个服务的字段清单，再用 action="get" 加 machine、service 与 key 取具体内容；按服务名反查所在机器用 action="find_service"。',
    }
  }

  if (action === 'find_service') {
    const reference = typeof args.service === 'string' ? args.service.trim() : ''
    if (reference.length === 0) return errorResult('action="find_service" 需要 service 参数（服务名或 id）', 'invalid-input')
    const machineFilterName = typeof args.machine === 'string' ? args.machine.trim() : ''
    let scope = machines
    if (machineFilterName.length > 0) {
      const scoped = findMachine(machines, machineFilterName)
      if (scoped === undefined) {
        const names = machines.map(item => item.name)
        return errorResult(`找不到机器 ${JSON.stringify(args.machine)}；已登记的机器：${names.length > 0 ? names.join('、') : '（空）'}`, 'unknown-machine')
      }
      scope = [scoped]
    }
    const wanted = reference.toLowerCase()
    const exact = []
    for (const item of scope) {
      for (const service of item.services ?? []) {
        const byId = String(service.id ?? '').toLowerCase() === wanted
        const byName = String(service.name ?? '').trim().toLowerCase() === wanted
        if (byId || byName) exact.push({ machine: item, service })
      }
    }
    let matchedBy = 'exact'
    let hits = exact
    if (hits.length === 0) {
      const partial = []
      for (const item of scope) {
        for (const service of item.services ?? []) {
          if (String(service.name ?? '').toLowerCase().includes(wanted)) partial.push({ machine: item, service })
        }
      }
      if (partial.length > 0) {
        hits = partial
        matchedBy = 'partial'
      }
    }
    if (hits.length === 0) {
      return errorResult(`没有找到服务 ${JSON.stringify(reference)}；可用 action="all_services" 查看已登记的服务，或检查服务名是否写错`, 'unknown-service')
    }
    const matches = []
    for (const hit of hits) {
      const rows = await serviceIndex({ services: [hit.service] }, deps.describeCredential)
      matches.push({
        machine: machineSummary(hit.machine, currentMachineId),
        service: rows[0],
      })
    }
    const notes = []
    if (matchedBy === 'partial') notes.push('没有精确匹配，以下是名称包含该字符串的服务。')
    if (matches.length > 1) notes.push('有多个匹配；可加 machine 参数或更完整的服务名确认。')
    notes.push('需要机器更多信息时，用 action="get" 加 machine 与对应 key 查询。')
    return {
      ok: true,
      query: reference,
      ...(matchedBy === 'partial' ? { matchedBy } : {}),
      matches,
      note: notes.join(''),
    }
  }

  const machine = findMachine(machines, args.machine)
  if (machine === undefined) {
    const names = machines.map(item => item.name)
    return errorResult(
      typeof args.machine === 'string' && args.machine.trim().length > 0
        ? `找不到机器 ${JSON.stringify(args.machine)}；已登记的机器：${names.length > 0 ? names.join('、') : '（空）'}`
        : `请用 machine 参数指定机器名；已登记的机器：${names.length > 0 ? names.join('、') : '（空）'}`,
      'unknown-machine',
    )
  }

  if (action === 'services') {
    const services = await serviceIndex(machine, deps.describeCredential)
    return {
      ok: true,
      machine: machine.name,
      services,
      note: services.length === 0
        ? '这台机器还没有登记任何服务。'
        : '用 action="keys" 加 service 参数查看某个服务的字段清单，再用 action="get" 加 service 与 key 取具体内容（如 usage、port、endpoint）。',
    }
  }

  if (action === 'save_service') {
    const input = args.serviceData
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return errorResult('action="save_service" 需要 serviceData 对象', 'invalid-input')
    }
    try {
      const result = deps.store.upsertService(machine.id, input)
      return {
        ok: true,
        machine: machine.name,
        id: result.service.id,
        service: result.service,
        created: result.created,
        updatedAt: result.machine.updatedAt,
      }
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`保存服务失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  if (action === 'delete_service') {
    const reference = typeof args.service === 'string' && args.service.trim().length > 0
      ? args.service.trim()
      : (typeof args.serviceId === 'string' ? args.serviceId.trim() : '')
    if (reference.length === 0) return errorResult('action="delete_service" 需要 service 参数（服务名或 id）', 'invalid-input')
    const target = findService(machine, reference)
    if (target === undefined) {
      const names = (machine.services ?? []).map(service => service.name)
      return errorResult(
        `机器 ${JSON.stringify(machine.name)} 下找不到服务 ${JSON.stringify(reference)}；已登记的服务：${names.length > 0 ? names.join('、') : '（空）'}`,
        'unknown-service',
      )
    }
    try {
      deps.store.removeService(machine.id, target.id)
      return { ok: true, machine: machine.name, deletedId: target.id, deletedService: target.name }
    } catch (error) {
      if (error instanceof StoreError) return errorResult(error.message, error.code)
      return errorResult(`删除服务失败：${error instanceof Error ? error.message : String(error)}`, 'storage')
    }
  }

  const serviceRef = typeof args.service === 'string' ? args.service.trim() : ''
  if (serviceRef.length > 0) {
    const service = findService(machine, serviceRef)
    if (service === undefined) {
      const names = (machine.services ?? []).map(item => item.name)
      return errorResult(
        `机器 ${JSON.stringify(machine.name)} 下找不到服务 ${JSON.stringify(serviceRef)}；已登记的服务：${names.length > 0 ? names.join('、') : '（空）'}`,
        'unknown-service',
      )
    }

    if (action === 'keys') {
      const fields = serviceFields(service)
      return {
        ok: true,
        machine: machine.name,
        service: service.name,
        fields,
        note: fields.length === 0
          ? '这个服务还没有填写任何字段。'
          : '用 action="get" 加 service 与 key 取单个字段；自定义文字字段也可以用 action="all_custom" 加 service 一次全部取回。',
      }
    }

    if (action === 'all_custom') {
      const fields = (service.custom ?? []).map(item => ({ key: item.key, text: item.text }))
      return {
        ok: true,
        machine: machine.name,
        service: service.name,
        fields,
        ...(fields.length === 0 ? { note: '这个服务没有自定义文字字段。' } : {}),
      }
    }

    // action === 'get' (service-scoped)
    const serviceKey = typeof args.key === 'string' ? args.key.trim() : ''
    if (serviceKey.length === 0) return errorResult('action="get" 需要 key 参数；可先用 action="keys" 加 service 查看服务字段', 'invalid-input')
    const serviceBuiltinKey = Object.prototype.hasOwnProperty.call(SERVICE_BUILTIN_FIELDS, serviceKey) ? serviceKey : undefined
    if (serviceBuiltinKey !== undefined) {
      const value = service[serviceBuiltinKey]
      if (typeof value !== 'string' || value.trim().length === 0) {
        return errorResult(`服务字段 ${JSON.stringify(serviceBuiltinKey)} 在这个服务上没有内容；可用 action="keys" 加 service 查看已填写字段`, 'empty-field')
      }
      if (serviceBuiltinKey === 'authRef') {
        const result = { ok: true, machine: machine.name, service: service.name, key: serviceBuiltinKey, value }
        if (deps.describeCredential !== undefined) {
          try {
            const info = await deps.describeCredential(value)
            if (info !== undefined && info !== null) result.authRefConfigured = info.configured === true
          } catch { /* ignore */ }
        }
        return result
      }
      return { ok: true, machine: machine.name, service: service.name, key: serviceBuiltinKey, value }
    }
    const serviceCustom = (service.custom ?? []).find(item => item.key === serviceKey)
      ?? (service.custom ?? []).find(item => item.key.toLowerCase() === serviceKey.toLowerCase())
    if (serviceCustom === undefined) {
      return errorResult(`服务 ${JSON.stringify(service.name)} 没有字段 ${JSON.stringify(serviceKey)}；可用 action="keys" 加 service 查看已填写字段名`, 'unknown-key')
    }
    return { ok: true, machine: machine.name, service: service.name, key: serviceCustom.key, custom: true, value: serviceCustom.text }
  }

  if (action === 'keys') {
    const fields = machineFields(machine)
    return {
      ok: true,
      machine: machine.name,
      fields,
      note: fields.length === 0
        ? '这台机器还没有填写任何字段。'
        : '用 action="get" 加 key 取单个字段；自定义文字字段也可以用 action="all_custom" 一次全部取回。机器下的服务用 action="services" 查看，服务的字段用 action="keys"/"get"/"all_custom" 加 service 参数查询。',
    }
  }

  if (action === 'all_custom') {
    const fields = (machine.custom ?? []).map(item => ({ key: item.key, text: item.text }))
    return {
      ok: true,
      machine: machine.name,
      fields,
      ...(fields.length === 0 ? { note: '这台机器没有自定义文字字段。' } : {}),
    }
  }

  // action === 'get'
  const key = typeof args.key === 'string' ? args.key.trim() : ''
  if (key.length === 0) return errorResult('action="get" 需要 key 参数；可先用 action="keys" 查看可用字段名', 'invalid-input')

  const builtinKey = Object.prototype.hasOwnProperty.call(BUILTIN_FIELDS, key) ? key : undefined
  if (builtinKey !== undefined) {
    if (!hasContent(builtinKey, machine[builtinKey])) {
      return errorResult(`字段 ${JSON.stringify(builtinKey)} 在这台机器上没有内容；可用 action="keys" 查看已填写字段`, 'empty-field')
    }
    let value = machine[builtinKey]
    if (builtinKey === ACCESS_FIELD) value = await addAuthStatus(value, deps.describeCredential)
    if (builtinKey === 'services') {
      value = await serviceIndex(machine, deps.describeCredential)
      return {
        ok: true,
        machine: machine.name,
        key: 'services',
        value,
        note: '这里只返回服务索引；服务详情用 action="services" 或 action="keys"/"get" 加 service 参数查询。',
      }
    }
    return { ok: true, machine: machine.name, key: builtinKey, value }
  }

  const custom = (machine.custom ?? []).find(item => item.key === key)
    ?? (machine.custom ?? []).find(item => item.key.toLowerCase() === key.toLowerCase())
  if (custom === undefined) {
    return errorResult(`这台机器没有字段 ${JSON.stringify(key)}；可用 action="keys" 查看已填写字段名`, 'unknown-key')
  }
  return { ok: true, machine: machine.name, key: custom.key, custom: true, value: custom.text }
}

const SERVICE_PARAMETER_SCHEMA = {
  type: 'object',
  description: '服务对象：内置结构化字段 + custom 自定义文字字段。新建至少给 name；更新已有服务可按 id 或同名合并。',
  properties: {
    id: { type: 'string', description: '更新已有服务时可选' },
    name: { type: 'string', description: '服务名（同一台机器内唯一）' },
    kind: { type: 'string', description: '服务类型（如 http / ssh / smb / database / docker）' },
    protocol: { type: 'string', description: '协议（如 http / https / tcp / ssh）' },
    port: { type: 'string', description: '端口号' },
    endpoint: { type: 'string', description: '入口地址或 URL' },
    description: { type: 'string', description: '这是什么服务（一句话）' },
    usage: { type: 'string', description: '怎么调用、需要什么参数、示例' },
    notes: { type: 'string', description: '使用限制与注意事项' },
    authMode: { type: 'string', enum: ['inherit', 'own'], description: '凭据来源：inherit=沿用机器登录凭据里的引用名；own=使用服务自己的凭据' },
    authRef: { type: 'string', description: 'authMode=own 时的凭据引用名（合法标识符），绝不写明文密码/私钥/token' },
    custom: {
      type: 'array',
      items: {
        type: 'object',
        properties: { key: { type: 'string' }, text: { type: 'string' } },
        required: ['key', 'text'],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
}

const MACHINE_PARAMETER_SCHEMA = {
  type: 'object',
  description: '要保存的机器对象（字段名与 machine_context keys/get 一致）。新建至少给 name；更新已有机器可只传变化字段，save 按 id 或相同 name 合并已有记录。storage / services 要传完整数组。',
  properties: {
    id: { type: 'string', description: '更新已有机器时可选；不传但 name 与已有机器相同则按名称更新' },
    name: { type: 'string' },
    hostname: { type: 'string' },
    role: { type: 'string' },
    purpose: { type: 'string' },
    os: { type: 'string' },
    arch: { type: 'string' },
    cpu: { type: 'string' },
    memory: { type: 'string' },
    gpu: { type: 'string' },
    performance: { type: 'string' },
    power: { type: 'string' },
    notes: { type: 'string' },
    forbidden: { type: 'string' },
    confirm_before: { type: 'string' },
    maintenance: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    storage: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          mount: { type: 'string' },
          device: { type: 'string' },
          model: { type: 'string' },
          capacity: { type: 'string' },
          media: { type: 'string' },
          usage: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    addresses: {
      type: 'array',
      items: {
        type: 'object',
        properties: { type: { type: 'string' }, value: { type: 'string' } },
        additionalProperties: false,
      },
    },
    access: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          protocol: { type: 'string' },
          port: { type: 'string' },
          user: { type: 'string' },
          alias: { type: 'string' },
          authRef: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
    services: {
      type: 'array',
      description: '机器下的服务列表（单层子实体）。改写整份要用完整数组；增改单个服务建议用 action="save_service"。',
      items: SERVICE_PARAMETER_SCHEMA,
    },
    custom: {
      type: 'array',
      items: {
        type: 'object',
        properties: { key: { type: 'string' }, text: { type: 'string' } },
        required: ['key', 'text'],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
}

/** 构造注册进 ctx.tools 的 ToolDefinition。 */
export function createMachineContextTool(deps) {
  return {
    name: TOOL_NAME,
    description: '读取与初始化环境中的机器上下文。'
      + '读取：action="list" 看机器；action="services" 加机器名列该机器下的服务索引；action="all_services" 列出所有机器下的服务索引（每行带所在机器名）；action="find_service" 按服务名或 id 反查所在机器（可加 machine 缩小范围）；action="keys" 加机器名看可用字段名（不含内容），加 service 参数则看某个服务的字段清单；action="get" 加机器名与 key 取单个字段（加 service 则取服务字段，如 usage/port/endpoint）；action="all_custom" 取机器或某个服务（加 service）的全部自定义文字字段。'
      + '初始化/更新：action="detect" 取本机机械可读的原始事实（主机名、OS、CPU、内存、GPU、地址、存储设备型号/容量等，不含 SMR 等需要调研的判断）；远程流程用 action="remote_facts" 加 probeId 取远程采集事实（不要用 detect 代替）；按插件固定流程加工后，用 action="save"（机器对象放在 machineData 参数里）保存或局部更新机器，用 action="save_service"（serviceData 参数）新增/更新机器下的单个服务，用 action="delete_service" 删除服务。远程流程在需要保存本次登录凭据时用 action="save_remote_credential"（probeId + ref），不保存时用 action="discard_remote_credential"（probeId）；凭据值不会进入对话。'
      + '服务对象有 name/kind/protocol/port/endpoint/description/usage/notes/authMode/authRef 与 custom；authMode=inherit 沿用机器登录凭据里的引用名，authMode=own 使用服务自己的 authRef。'
      + '日常查询只取需要的字段，不要一次全读；authRef 只是凭据引用名，没有明文秘密。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...TOOL_ACTIONS],
          description: 'list / services / all_services / find_service / keys / get / all_custom = 按需读取；detect = 识别本机原始事实；remote_facts = 取本次远程采集事实；save / save_service / delete_service = 保存机器、保存服务、删除服务；save_remote_credential / discard_remote_credential = 保存/丢弃本次远程临时凭据',
        },
        machine: {
          type: 'string',
          description: '机器名（list 返回的 name，或注入索引里的名字）；除 list / detect / all_services 外必填，find_service 可省略以跨机器查找',
        },
        service: {
          type: 'string',
          description: '服务名（服务索引里的 name，也可用 id）：keys / get / all_custom / delete_service 用来指定某机器下的服务；find_service 用来按服务名或 id 反查所在机器',
        },
        key: {
          type: 'string',
          description: '字段名：内置字段 key 或自定义文字字段的 key；get 必填',
        },
        probeId: {
          type: 'string',
          description: '本次远程采集的一次性 probeId（由远程固定流程的运行时信息提供）',
        },
        ref: {
          type: 'string',
          description: 'save_remote_credential 时要写入 DSH 凭据服务的凭据引用名（合法标识符，例如 SSH_REMOTE）',
        },
        machineData: MACHINE_PARAMETER_SCHEMA,
        serviceData: SERVICE_PARAMETER_SCHEMA,
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    async execute(args) {
      const result = await dispatchMachineContext(args, deps)
      return { text: JSON.stringify(result, null, 2) }
    },
    presentCall(args) {
      return {
        card: 'generic',
        title: `Machine context · ${String(args?.action ?? '?')}`,
        kind: (args?.action === 'save' || args?.action === 'save_service' || args?.action === 'save_remote_credential') ? 'edit' : 'read',
        rawInput: args?.machine ?? args?.key ?? undefined,
      }
    },
  }
}
