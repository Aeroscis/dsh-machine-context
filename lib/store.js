/**
 * dsh-machine-context — 路径与存储。
 *
 * 数据文件默认放在插件数据目录 `<DSH_HOME>/plugin-data/dsh-machine-context/machines.json`，
 * 不往用户工作区里写东西。写入采用临时文件 + rename 的原子替换。
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  ACCESS_AUTH_TYPES,
  LIST_FIELDS,
  RESERVED_CUSTOM_KEYS,
  SERVICE_AUTH_MODES,
  SERVICE_RESERVED_CUSTOM_KEYS,
  SERVICE_TEXT_FIELDS,
  TEXT_FIELDS,
} from './fields.js'

export const PACKAGE_NAME = 'dsh-machine-context'
export const STORE_VERSION = 2

/** 机器上下文读写里可预期的错误，带稳定 code 供 UI / 工具区分。 */
export class StoreError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'StoreError'
    this.code = code
  }
}

/** DSH_HOME：环境变量优先，其次 `~/.dsh`。 */
export function dshHome(env = process.env, home = homedir()) {
  const fromEnv = env.DSH_HOME?.trim()
  return fromEnv !== undefined && fromEnv.length > 0 ? fromEnv : join(home, '.dsh')
}

/** 默认数据目录：`<DSH_HOME>/plugin-data/dsh-machine-context`。 */
export function defaultDataDir(env = process.env, home = homedir()) {
  return join(dshHome(env, home), 'plugin-data', PACKAGE_NAME)
}

/** 默认数据文件：`<DSH_HOME>/plugin-data/dsh-machine-context/machines.json`。 */
export function defaultDataFile(env = process.env, home = homedir()) {
  return join(defaultDataDir(env, home), 'machines.json')
}

/** 主机名归一化：去首尾空白、去掉末尾点、忽略大小写。 */
export function normalizeHostname(value) {
  return typeof value === 'string' ? value.trim().replace(/\.$/u, '').toLowerCase() : ''
}

/** 机器显示名归一化：判断重名时忽略大小写与首尾空白。 */
export function normalizeName(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

const AUTH_REF_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** authRef 必须是 DSH 凭据服务接受的 POSIX 标识符（环境变量名风格）。 */
export function isValidAuthRef(value) {
  return typeof value === 'string' && AUTH_REF_RE.test(value)
}

/** 把旧数据里不合法的 authRef 收敛成合法名字（仅用于读取旧记录时的兼容）。 */
export function sanitizeAuthRef(value) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw.length === 0) return ''
  if (AUTH_REF_RE.test(raw)) return raw
  let clean = raw.replace(/[^A-Za-z0-9_]+/gu, '_').replace(/^_+|_+$/gu, '')
  if (clean.length === 0) return ''
  if (/^[0-9]/u.test(clean)) clean = `_${clean}`
  return clean.slice(0, 64)
}

function text(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\r\n/gu, '\n').trim()
}

/** 把任意输入收敛成可保存的列表行；全空的行直接丢弃。 */
function normalizeRows(value, keys) {
  if (!Array.isArray(value)) return []
  const rows = []
  for (const item of value) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const row = {}
    let hasContent = false
    for (const key of keys) {
      const cell = text(item[key])
      row[key] = cell
      if (cell.length > 0) hasContent = true
    }
    if (hasContent) rows.push(row)
  }
  return rows
}

function normalizeTags(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const tags = []
  for (const item of value) {
    const tag = text(item)
    if (tag.length === 0) continue
    const lower = tag.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    tags.push(tag)
  }
  return tags
}

function normalizeCustom(value, reserved = RESERVED_CUSTOM_KEYS) {
  if (!Array.isArray(value)) return []
  const custom = []
  const seen = new Set()
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const key = text(item.key)
    const body = text(item.text)
    if (key.length === 0 && body.length === 0) continue
    const position = index + 1
    if (key.length === 0) throw new StoreError('invalid-input', `第 ${position} 个自定义文字字段缺少字段名（key）`)
    if (body.length === 0) throw new StoreError('invalid-input', `自定义文字字段「${key}」缺少内容`)
    if (key.length > 80) throw new StoreError('invalid-input', `自定义文字字段名「${key.slice(0, 20)}…」太长（最多 80 字符）`)
    const lower = key.toLowerCase()
    if (reserved.has(lower)) {
      throw new StoreError('invalid-input', `自定义文字字段「${key}」与内置字段重名，请换一个名字`)
    }
    if (seen.has(lower)) throw new StoreError('invalid-input', `自定义文字字段「${key}」重复`)
    seen.add(lower)
    custom.push({ key, text: body })
  }
  return custom
}

/** 把单个服务输入收敛成标准服务对象（保留已有 id，否则生成新 id）。 */
export function normalizeService(input, options = {}) {
  const { strictAuthRef = false } = options
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError('invalid-input', '服务数据必须是一个对象')
  }
  const name = text(input.name)
  if (name.length === 0) throw new StoreError('invalid-input', '服务名不能为空')
  if (name.length > 80) throw new StoreError('invalid-input', '服务名太长（最多 80 字符）')
  const service = {
    id: typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : randomUUID(),
  }
  for (const field of SERVICE_TEXT_FIELDS) {
    service[field] = text(input[field])
  }
  if (service.authMode.length > 0 && !SERVICE_AUTH_MODES.includes(service.authMode)) {
    throw new StoreError('invalid-input', '服务的凭据来源只能是 inherit（沿用机器登录凭据）、own（服务单独凭据）或留空')
  }
  if (service.authRef.length > 0 && !isValidAuthRef(service.authRef)) {
    if (strictAuthRef) {
      throw new StoreError('invalid-input', `服务的 authRef「${service.authRef}」不合法：只能由字母、数字、下划线组成且不能以数字开头（例如 SERVICE_TOKEN）`)
    }
    service.authRef = sanitizeAuthRef(service.authRef)
  }
  service.custom = normalizeCustom(input.custom, SERVICE_RESERVED_CUSTOM_KEYS)
  return service
}

function normalizeServices(value, options = {}) {
  if (!Array.isArray(value)) return []
  const services = []
  const names = new Set()
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (item === null || typeof item !== 'object' || Array.isArray(item)) continue
    const hasAnyText = SERVICE_TEXT_FIELDS.some(field => text(item[field]).length > 0)
    const hasCustom = Array.isArray(item.custom) && item.custom.some(row =>
      row !== null && typeof row === 'object' && (text(row?.key).length > 0 || text(row?.text).length > 0))
    if (!hasAnyText && !hasCustom) continue
    if (text(item.name).length === 0) {
      throw new StoreError('invalid-input', `第 ${index + 1} 个服务缺少名称（name）`)
    }
    const service = normalizeService(item, options)
    const lower = service.name.toLowerCase()
    if (names.has(lower)) {
      throw new StoreError('conflict', `同一台机器上服务名「${service.name}」重复`)
    }
    names.add(lower)
    services.push(service)
  }
  return services
}

/**
 * 把用户输入或磁盘记录收敛成标准机器对象。
 * 修改已有机器时传入 existing 以保留 id 与 createdAt；否则生成新的。
 */
export function normalizeMachine(input, options = {}) {
  const { existing, now = new Date().toISOString(), strictAuthRef = false } = options
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError('invalid-input', '机器数据必须是一个对象')
  }
  const name = text(input.name)
  if (name.length === 0) throw new StoreError('invalid-input', '机器名不能为空')
  if (name.length > 80) throw new StoreError('invalid-input', '机器名太长（最多 80 字符）')

  const machine = {
    id: existing?.id ?? (typeof input.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : randomUUID()),
    name,
    hostname: text(input.hostname),
  }
  for (const field of TEXT_FIELDS) {
    machine[field] = text(input[field])
  }
  for (const [field, keys] of Object.entries(LIST_FIELDS)) {
    machine[field] = normalizeRows(input[field], keys)
  }
  machine.services = normalizeServices(input.services, { strictAuthRef })
  machine.access = machine.access
    .filter(row => [row.protocol, row.port, row.user, row.keyPath, row.alias, row.authRef].some(value => value.length > 0))
    .map(row => {
      if (row.authType.length > 0 && !ACCESS_AUTH_TYPES.includes(row.authType)) {
        throw new StoreError('invalid-input', `登录凭据里的认证方式「${row.authType}」不合法：只能是 password（密码凭据引用）、privateKey（私钥文件）或 alias（SSH 别名）`)
      }
      if (row.authRef.length === 0 || isValidAuthRef(row.authRef)) return row
      if (strictAuthRef) {
        throw new StoreError('invalid-input', `登录凭据里的 authRef「${row.authRef}」不合法：只能由字母、数字、下划线组成且不能以数字开头（例如 SSH_LAPTOP）`)
      }
      return { ...row, authRef: sanitizeAuthRef(row.authRef) }
    })
  machine.tags = normalizeTags(input.tags)
  machine.custom = normalizeCustom(input.custom)
  machine.createdAt = existing?.createdAt ?? (typeof input.createdAt === 'string' && input.createdAt.length > 0 ? input.createdAt : now)
  machine.updatedAt = now
  return machine
}

function emptyStore() {
  return { version: STORE_VERSION, machines: [] }
}

function readJsonFile(file) {
  if (!existsSync(file)) return emptyStore()
  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new StoreError('corrupt', `机器上下文数据文件无法解析：${errorMessage(error)}`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new StoreError('corrupt', '机器上下文数据文件格式不对：顶层应为对象')
  }
  if (!Array.isArray(parsed.machines)) {
    throw new StoreError('corrupt', '机器上下文数据文件格式不对：缺少 machines 数组')
  }
  const machines = []
  for (const raw of parsed.machines) {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
    try {
      machines.push(normalizeMachine(raw, {
        existing: raw,
        now: typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 ? raw.updatedAt : new Date().toISOString(),
      }))
    } catch (error) {
      if (error instanceof StoreError) {
        throw new StoreError('corrupt', `机器上下文数据文件中有无效条目：${error.message}`)
      }
      throw error
    }
  }
  return { version: STORE_VERSION, machines }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/** 机器上下文文件读写。 */
export class MachineContextStore {
  constructor(options = {}) {
    this.dataFile = options.dataFile ?? defaultDataFile()
  }

  /** 读取全部机器；文件不存在时返回空清单，损坏时抛 StoreError。 */
  read() {
    return readJsonFile(this.dataFile)
  }

  /** 原子写回。 */
  write(data) {
    mkdirSync(dirname(this.dataFile), { recursive: true })
    const temp = `${this.dataFile}.tmp-${process.pid}-${Date.now().toString(36)}`
    writeFileSync(temp, `${JSON.stringify({ version: STORE_VERSION, machines: data.machines }, null, 2)}\n`, 'utf8')
    renameSync(temp, this.dataFile)
  }

  /** 当前主机名快照：哪些机器匹配本机。 */
  snapshot(hostname) {
    const data = this.read()
    const current = normalizeHostname(hostname)
    const matches = current.length === 0
      ? []
      : data.machines.filter(machine => normalizeHostname(machine.hostname) === current)
    return {
      dataFile: this.dataFile,
      currentHostname: typeof hostname === 'string' ? hostname.trim() : '',
      currentMachineId: matches.length === 1 ? matches[0].id : null,
      ambiguousCurrent: matches.length > 1,
      machines: data.machines,
    }
  }

  /** 新建或修改一台机器并落盘，返回保存后的机器对象。 */
  upsert(input) {
    const data = this.read()
    const id = typeof input?.id === 'string' && input.id.trim().length > 0 ? input.id.trim() : undefined
    const index = id === undefined ? -1 : data.machines.findIndex(machine => machine.id === id)
    if (id !== undefined && index === -1) {
      throw new StoreError('not-found', '要修改的机器不存在（可能已被删除）')
    }
    const existing = index >= 0 ? data.machines[index] : undefined
    const normalized = normalizeMachine(input, { existing, strictAuthRef: true })
    const duplicate = data.machines.findIndex((machine, at) =>
      at !== index && normalizeName(machine.name) === normalizeName(normalized.name))
    if (duplicate !== -1) {
      throw new StoreError('conflict', `机器名「${normalized.name}」已被「${data.machines[duplicate].name}」使用`)
    }
    if (index >= 0) data.machines[index] = normalized
    else data.machines.push(normalized)
    this.write(data)
    return normalized
  }

  /** 新增或修改一台机器下的一个服务；按 id 或同名服务合并，返回最新机器与保存后的服务。 */
  upsertService(machineId, input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new StoreError('invalid-input', '服务数据必须是一个对象')
    }
    const data = this.read()
    const machineIndex = data.machines.findIndex(machine => machine.id === machineId)
    if (machineIndex === -1) throw new StoreError('not-found', '要修改的机器不存在（可能已被删除）')
    const machine = data.machines[machineIndex]
    const services = [...(machine.services ?? [])]
    const inputId = typeof input.id === 'string' ? input.id.trim() : ''
    const inputName = text(input.name)
    let index = -1
    if (inputId.length > 0) {
      index = services.findIndex(service => service.id === inputId)
      if (index === -1) throw new StoreError('not-found', '要修改的服务不存在（可能已被删除）')
    } else if (inputName.length > 0) {
      index = services.findIndex(service => normalizeName(service.name) === normalizeName(inputName))
    }
    const created = index === -1
    if (created && inputName.length === 0) throw new StoreError('invalid-input', '服务名不能为空')
    if (created) services.push(input)
    else services[index] = { ...services[index], ...input, id: services[index].id }
    const normalized = normalizeMachine({ ...machine, services }, { existing: machine })
    let savedService
    if (inputId.length > 0) savedService = normalized.services.find(service => service.id === inputId)
    else {
      const nameLower = normalizeName(inputName)
      const matchIndex = index === -1 ? normalized.services.length - 1 : index
      savedService = normalized.services[matchIndex]
        ?? normalized.services.find(service => normalizeName(service.name) === nameLower)
    }
    data.machines[machineIndex] = normalized
    this.write(data)
    return { machine: normalized, service: savedService, created }
  }

  /** 从机器下删除一个服务（按服务 id）。 */
  removeService(machineId, serviceId) {
    const data = this.read()
    const machineIndex = data.machines.findIndex(machine => machine.id === machineId)
    if (machineIndex === -1) throw new StoreError('not-found', '要修改的机器不存在（可能已被删除）')
    const machine = data.machines[machineIndex]
    const services = [...(machine.services ?? [])]
    const index = services.findIndex(service => service.id === serviceId)
    if (index === -1) throw new StoreError('not-found', '要删除的服务不存在（可能已被删除）')
    const [removed] = services.splice(index, 1)
    const normalized = normalizeMachine({ ...machine, services }, { existing: machine })
    data.machines[machineIndex] = normalized
    this.write(data)
    return { machine: normalized, removed }
  }

  /** 按 id 删除一台机器。 */
  remove(id) {
    const data = this.read()
    const index = data.machines.findIndex(machine => machine.id === id)
    if (index === -1) throw new StoreError('not-found', '要删除的机器不存在')
    const [removed] = data.machines.splice(index, 1)
    this.write(data)
    return removed
  }

  /**
   * 按给定的机器 id 顺序重排 machines 数组并落盘。
   * 传入完整列表时就是一次全排列；只列出部分 id 时，列出的排在最前，未列出的按原相对顺序接在后面。
   */
  reorder(ids) {
    if (!Array.isArray(ids)) throw new StoreError('invalid-input', '排序列表必须是机器 id 数组')
    if (ids.length === 0) throw new StoreError('invalid-input', '排序列表不能为空')
    const data = this.read()
    const byId = new Map(data.machines.map(machine => [machine.id, machine]))
    const seen = new Set()
    const ordered = []
    for (const raw of ids) {
      const id = typeof raw === 'string' ? raw.trim() : ''
      if (id.length === 0) throw new StoreError('invalid-input', '排序列表包含无效的机器 id')
      if (seen.has(id)) throw new StoreError('invalid-input', `排序列表包含重复的机器 id：「${id}」`)
      const machine = byId.get(id)
      if (machine === undefined) throw new StoreError('not-found', `要排序的机器不存在（id：${id}）`)
      seen.add(id)
      ordered.push(machine)
    }
    const rest = data.machines.filter(machine => !seen.has(machine.id))
    data.machines = [...ordered, ...rest]
    this.write(data)
    return data.machines.map(machine => machine.id)
  }
}
