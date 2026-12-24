/**
 * dsh-machine-context — 自定义字段定义与刚性采集脚本。
 *
 * 自定义字段定义存在插件数据目录的 fields.json：
 *   { version: 1, fields: [{ key, label, description, collect }] }
 * `collect` 是用户写的 JS 函数文本，形如：
 *   async function collect(ctx) { return '值' }
 * 脚本在独立 Worker + vm 里运行，只暴露只读 ctx 助手，并有超时保护。
 */

import { Worker } from 'node:worker_threads'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { RESERVED_CUSTOM_KEYS } from './fields.js'
import { StoreError } from './store.js'

export const FIELDS_VERSION = 1
export const FIELD_KEY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u
export const DEFAULT_SCRIPT_TIMEOUT_MS = 4000

export function fieldsFileIn(dataDir) {
  return join(dataDir, 'fields.json')
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** 规范化一个自定义字段定义。 */
export function normalizeFieldDefinition(input, options = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError('invalid-input', '自定义字段定义必须是一个对象')
  }
  const key = text(input.key)
  if (key.length === 0) throw new StoreError('invalid-input', '自定义字段名（key）不能为空')
  if (!FIELD_KEY_RE.test(key)) {
    throw new StoreError('invalid-input', `自定义字段名「${key}」不合法：需以字母开头，只含字母、数字、下划线、点、连字符，最长 64 字符`)
  }
  if (RESERVED_CUSTOM_KEYS.has(key.toLowerCase())) {
    throw new StoreError('invalid-input', `自定义字段名「${key}」与内置字段或内部字段冲突`)
  }
  const label = text(input.label) || key
  const description = typeof input.description === 'string' ? input.description.trim() : ''
  const collect = typeof input.collect === 'string' ? input.collect : ''
  if (collect.length > 20000) throw new StoreError('invalid-input', `字段「${key}」的采集脚本太长（最多 20000 字符）`)
  return {
    key,
    label,
    ...(description.length > 0 ? { description } : {}),
    ...(collect.trim().length > 0 ? { collect } : {}),
    ...(options.now === undefined ? {} : { updatedAt: options.now }),
  }
}

/** 规范化字段定义列表并检查重复。 */
export function normalizeFieldDefinitions(input) {
  if (!Array.isArray(input)) throw new StoreError('invalid-input', 'fields 必须是数组')
  const fields = []
  const seen = new Set()
  for (const item of input) {
    const field = normalizeFieldDefinition(item)
    const lower = field.key.toLowerCase()
    if (seen.has(lower)) throw new StoreError('conflict', `自定义字段名「${field.key}」重复`)
    seen.add(lower)
    fields.push(field)
  }
  return fields
}

/** 读写 fields.json。 */
export class CustomFieldStore {
  constructor(options = {}) {
    this.file = options.file ?? fieldsFileIn(options.dataDir ?? '.')
  }

  read() {
    if (!existsSync(this.file)) return []
    let parsed
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (error) {
      throw new StoreError('corrupt', `自定义字段配置文件无法解析：${error instanceof Error ? error.message : String(error)}`)
    }
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.fields)) {
      throw new StoreError('corrupt', '自定义字段配置文件格式不对：缺少 fields 数组')
    }
    return normalizeFieldDefinitions(parsed.fields)
  }

  write(fields) {
    const clean = normalizeFieldDefinitions(fields)
    mkdirSync(dirname(this.file), { recursive: true })
    const temp = `${this.file}.tmp-${process.pid}-${Date.now().toString(36)}`
    writeFileSync(temp, `${JSON.stringify({ version: FIELDS_VERSION, fields: clean }, null, 2)}\n`, 'utf8')
    renameSync(temp, this.file)
    return clean
  }
}

const WORKER_SOURCE = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const vm = require('node:vm')
const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const os = require('node:os')

function execFileAsync(command, args = [], options = {}) {
  return new Promise((resolve, reject) => {
    if (typeof command !== 'string' || command.trim().length === 0) {
      reject(new Error('ctx.execFile 需要命令名'))
      return
    }
    const argv = Array.isArray(args) ? args.map(String) : []
    const opts = options !== null && typeof options === 'object' ? options : {}
    const timeout = Number.isFinite(opts.timeout) && opts.timeout > 0 ? Math.min(opts.timeout, 10000) : 3000
    const maxBuffer = Number.isFinite(opts.maxBuffer) && opts.maxBuffer > 0 ? Math.min(opts.maxBuffer, 4 * 1024 * 1024) : 1024 * 1024
    execFile(command, argv, {
      timeout,
      maxBuffer,
      windowsHide: true,
      ...(typeof opts.cwd === 'string' && opts.cwd.length > 0 ? { cwd: opts.cwd } : {}),
    }, (error, stdout, stderr) => {
      if (error) reject(new Error(error.message))
      else resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

const ctx = {
  platform: process.platform,
  hostname: os.hostname(),
  arch: os.arch(),
  os: { platform: process.platform, release: os.release(), arch: os.arch(), version: typeof os.version === 'function' ? os.version() : '' },
  execFile: execFileAsync,
  readFile: async (file) => fs.readFile(String(file), 'utf8'),
  exists: async (file) => {
    try { await fs.access(String(file)); return true } catch { return false }
  },
}

const sandbox = { ctx, console: { log() {}, warn() {}, error() {} } }
vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } })

try {
  const source = String(workerData.script) + '\n;globalThis.__collect = typeof collect === "function" ? collect : undefined;'
  vm.runInContext(source, sandbox, { timeout: 1500 })
  if (typeof sandbox.__collect !== 'function') {
    throw new Error('脚本需要定义 async function collect(ctx) { ... }')
  }
  Promise.resolve(sandbox.__collect(sandbox.ctx)).then((value) => {
    let payload
    if (value === undefined) payload = null
    else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value === null) payload = value
    else if (typeof value === 'object') {
      try { JSON.stringify(value); payload = value } catch { throw new Error('collect 返回值无法序列化为 JSON') }
    } else throw new Error('collect 需要返回字符串、数字、布尔值或 JSON 对象/数组')
    parentPort.postMessage({ ok: true, value: payload })
  }).catch((error) => {
    parentPort.postMessage({ ok: false, error: String(error && error.message ? error.message : error) })
  })
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error && error.message ? error.message : error) })
}
`

/**
 * 在隔离 Worker 中执行一个采集脚本。
 * @returns {Promise<{ok: true, value: unknown} | {ok: false, error: string}>}
 */
export function runCollectScript(script, timeoutMs = DEFAULT_SCRIPT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    if (typeof script !== 'string' || script.trim().length === 0) {
      resolve({ ok: false, error: '采集脚本为空' })
      return
    }
    let settled = false
    let worker
    let timer
    const finish = (result) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      try { worker?.terminate() } catch { /* ignore */ }
      resolve(result)
    }
    try {
      worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { script } })
    } catch (error) {
      resolve({ ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }
    timer = setTimeout(() => finish({ ok: false, error: `采集脚本超时（>${timeoutMs}ms）` }), timeoutMs)
    worker.on('message', message => {
      if (message !== null && typeof message === 'object' && message.ok === true) finish({ ok: true, value: message.value })
      else finish({ ok: false, error: typeof message?.error === 'string' ? message.error : '采集脚本执行失败' })
    })
    worker.on('error', error => finish({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    worker.on('exit', code => {
      if (!settled) finish({ ok: false, error: `采集脚本提前退出（code ${code}）` })
    })
  })
}

/** 把脚本返回值转成机器上下文里存的文本。 */
export function scriptValueToText(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try { return JSON.stringify(value, null, 2) } catch { return '' }
}

/** 依次执行所有带脚本的自定义字段，返回检测结果的 custom 数组。 */
export async function collectCustomFields(definitions, options = {}) {
  const runner = options.runner ?? runCollectScript
  const timeoutMs = options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS
  const results = []
  for (const field of definitions) {
    if (typeof field.collect !== 'string' || field.collect.trim().length === 0) continue
    const result = await runner(field.collect, timeoutMs)
    if (result.ok === true) {
      results.push({
        key: field.key,
        label: field.label,
        value: result.value,
        text: scriptValueToText(result.value),
      })
    } else {
      results.push({
        key: field.key,
        label: field.label,
        error: result.error,
      })
    }
  }
  return results
}
