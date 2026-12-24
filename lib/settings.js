/**
 * dsh-machine-context — 插件级设置（首步上下文注入）。
 *
 * 目前只有一项：每台机器在首步注入里最多列出多少个服务名。
 * 默认 2 个；设为 `all` 表示全部列出。设置存于数据目录的 settings.json，
 * 与 AI 配置（config.json）分开，互不覆盖。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { StoreError } from './store.js'

export const SETTINGS_VERSION = 1
export const DEFAULT_INJECTION_SERVICE_LIMIT = 2
/** 允许显式传入的最大服务显示数，避免把无意义的大数字写进注入。 */
export const MAX_INJECTION_SERVICE_LIMIT = 9999

export function settingsFileIn(dataDir) {
  return join(dataDir, 'settings.json')
}

/** 规范化服务显示上限：非负整数或字符串 `all`。非法值抛 StoreError。 */
export function normalizeServiceLimit(value) {
  if (value === 'all') return 'all'
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0) {
      throw new StoreError('invalid-input', '服务注入数量必须是大于等于 0 的整数，或 "all"')
    }
    return Math.min(value, MAX_INJECTION_SERVICE_LIMIT)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    if (trimmed === 'all') return 'all'
    if (/^\d+$/u.test(trimmed)) {
      return Math.min(Number(trimmed), MAX_INJECTION_SERVICE_LIMIT)
    }
  }
  throw new StoreError('invalid-input', '服务注入数量必须是大于等于 0 的整数，或 "all"')
}

/** 读取注入设置；文件缺失或内容损坏时回退默认值（默认 2 个服务）。 */
export function loadInjectionSettings(dataDir) {
  const file = settingsFileIn(dataDir)
  if (!existsSync(file)) return { serviceLimit: DEFAULT_INJECTION_SERVICE_LIMIT }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { serviceLimit: DEFAULT_INJECTION_SERVICE_LIMIT }
    }
    const raw = parsed.injection?.serviceLimit
    if (raw === undefined) return { serviceLimit: DEFAULT_INJECTION_SERVICE_LIMIT }
    return { serviceLimit: normalizeServiceLimit(raw) }
  } catch {
    return { serviceLimit: DEFAULT_INJECTION_SERVICE_LIMIT }
  }
}

/** 保存注入设置并返回规范化后的值。 */
export function saveInjectionSettings(dataDir, input) {
  const serviceLimit = normalizeServiceLimit(input?.serviceLimit)
  mkdirSync(dataDir, { recursive: true })
  const file = settingsFileIn(dataDir)
  const temp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
  const payload = {
    version: SETTINGS_VERSION,
    injection: { serviceLimit },
  }
  writeFileSync(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
  return { serviceLimit }
}
