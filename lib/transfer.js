/**
 * dsh-machine-context — 全量导出 / 全量导入。
 *
 * 导出文件不含任何凭据值（DSH 凭据服务里的秘密、私钥内容都不会进来）；
 * 导入时按导入端本机主机名重新识别「本机」，并按用户选择处理本机视角的
 * 登录凭据引用（access.authRef / access.alias / 服务 authRef）。
 */

import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { configFileIn, loadAiConfig, saveAiConfig } from './ai.js'
import { normalizeFieldDefinitions } from './custom-fields.js'
import { accessAuthTypeOf } from './fields.js'
import { loadPromptOverrides, promptsFileIn, replacePromptOverrides } from './prompts.js'
import { loadInjectionSettings, normalizeServiceLimit, saveInjectionSettings, settingsFileIn } from './settings.js'
import { StoreError, normalizeHostname, normalizeMachine, normalizeName } from './store.js'

export const TRANSFER_FORMAT = 'dsh-machine-context'
export const TRANSFER_VERSION = 1
export const IMPORT_MODES = Object.freeze(['overwrite', 'merge'])

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function machineKey(machine) {
  const host = normalizeHostname(machine.hostname)
  if (host.length > 0) return `host:${host}`
  return `name:${normalizeName(machine.name)}`
}

function validateEnvelope(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new StoreError('invalid-input', '导入文件必须是一个 JSON 对象')
  }
  if (raw.format !== TRANSFER_FORMAT) {
    throw new StoreError('invalid-input', `不是机器上下文导出文件（format 应为 ${TRANSFER_FORMAT}）`)
  }
  if (raw.formatVersion !== TRANSFER_VERSION) {
    throw new StoreError('invalid-input', `不支持的导出格式版本：${String(raw.formatVersion)}`)
  }
  if (!Array.isArray(raw.machines)) {
    throw new StoreError('invalid-input', '导入文件缺少 machines 数组')
  }
  return raw
}

function stripHostLocalCredentials(machine) {
  return {
    ...machine,
    access: (Array.isArray(machine.access) ? machine.access : []).map(row => ({ ...row, keyPath: '', alias: '', authRef: '' })),
    services: (Array.isArray(machine.services) ? machine.services : []).map(service => ({ ...service, authRef: '' })),
  }
}

function normalizeImportMachines(rawMachines, keepCredentialRefs) {
  const machines = []
  const seenNames = new Set()
  const seenIds = new Set()
  for (let index = 0; index < rawMachines.length; index += 1) {
    const raw = rawMachines[index]
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new StoreError('invalid-input', `导入文件第 ${index + 1} 条机器记录不是对象`)
    }
    const source = keepCredentialRefs === true ? raw : stripHostLocalCredentials(raw)
    let machine
    try {
      machine = normalizeMachine(source, { strictAuthRef: true })
    } catch (error) {
      if (error instanceof StoreError) {
        throw new StoreError(error.code, `导入文件第 ${index + 1} 条机器记录无效：${error.message}`)
      }
      throw error
    }
    const nameLower = normalizeName(machine.name)
    if (seenNames.has(nameLower)) {
      throw new StoreError('conflict', `导入文件中机器名「${machine.name}」重复`)
    }
    seenNames.add(nameLower)
    if (seenIds.has(machine.id)) {
      machine = { ...machine, id: randomUUID() }
    }
    seenIds.add(machine.id)
    machines.push(machine)
  }
  return machines
}

function normalizeImportSettings(rawSettings) {
  if (rawSettings === undefined || rawSettings === null) return undefined
  if (typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    throw new StoreError('invalid-input', '导入文件里的 settings 格式不对')
  }
  const settings = {}
  if (rawSettings.customFields !== undefined) {
    settings.customFields = normalizeFieldDefinitions(rawSettings.customFields)
  }
  if (rawSettings.promptOverrides !== undefined) {
    if (rawSettings.promptOverrides === null || typeof rawSettings.promptOverrides !== 'object' || Array.isArray(rawSettings.promptOverrides)) {
      throw new StoreError('invalid-input', '导入文件里的 promptOverrides 格式不对')
    }
    const overrides = {}
    for (const [locale, value] of Object.entries(rawSettings.promptOverrides)) {
      if (typeof value === 'string' && value.trim().length > 0) overrides[text(locale)] = value
    }
    settings.promptOverrides = overrides
  }
  if (rawSettings.aiConfig !== undefined) {
    const provider = text(rawSettings.aiConfig?.provider)
    const model = text(rawSettings.aiConfig?.model)
    if ((provider.length === 0) !== (model.length === 0)) {
      throw new StoreError('invalid-input', '导入文件里的 AI 模型配置无效：provider 与 model 需要同时填写或同时留空')
    }
    settings.aiConfig = { provider, model }
  }
  if (rawSettings.injection !== undefined) {
    if (rawSettings.injection === null || typeof rawSettings.injection !== 'object' || Array.isArray(rawSettings.injection)) {
      throw new StoreError('invalid-input', '导入文件里的 injection 设置格式不对')
    }
    settings.injection = { serviceLimit: normalizeServiceLimit(rawSettings.injection.serviceLimit) }
  }
  return settings
}

/** 构造导出文件。 */
export function buildExport({ store, fieldStore, dataDir, hostname }) {
  const machines = store.read().machines
  const localNorm = normalizeHostname(hostname)
  const local = localNorm.length === 0 ? undefined : machines.find(machine => normalizeHostname(machine.hostname) === localNorm)
  return {
    format: TRANSFER_FORMAT,
    formatVersion: TRANSFER_VERSION,
    exportedAt: new Date().toISOString(),
    exportedFrom: {
      hostname: typeof hostname === 'string' ? hostname : '',
      ...(local === undefined ? {} : { machineName: local.name, machineId: local.id }),
    },
    machines: JSON.parse(JSON.stringify(machines)),
    settings: {
      customFields: JSON.parse(JSON.stringify(fieldStore.read())),
      promptOverrides: JSON.parse(JSON.stringify(loadPromptOverrides(dataDir))),
      aiConfig: loadAiConfig(dataDir),
      injection: loadInjectionSettings(dataDir),
    },
  }
}

function buildPlan(raw, options) {
  const envelope = validateEnvelope(raw)
  // 默认保留导出文件里的凭据引用名、SSH 别名与私钥路径：导出不含秘密，保留它们能让
  // 其它机器快速复用同名引用/同一私钥路径；本机无效的引用/路径由面板标红并一键设置。
  const keepCredentialRefs = options?.keepCredentialRefs !== false
  const importedMachines = normalizeImportMachines(envelope.machines, keepCredentialRefs)
  const settings = normalizeImportSettings(envelope.settings)
  const localNorm = normalizeHostname(options.hostname)
  const localMatches = localNorm.length === 0
    ? []
    : importedMachines.filter(machine => normalizeHostname(machine.hostname) === localNorm)
  if (localMatches.length > 1) {
    throw new StoreError('conflict', `导入文件中有 ${localMatches.length} 条记录的主机名都匹配本机 ${JSON.stringify(options.hostname)}，无法判断本机`)
  }
  return {
    envelope,
    importedMachines,
    settings,
    localMatches,
    localNorm,
    keepCredentialRefs,
  }
}

function collectCredentialRefs(machines) {
  const map = new Map()
  const add = (ref, source) => {
    const clean = text(ref)
    if (clean.length === 0) return
    if (!map.has(clean)) map.set(clean, { ref: clean, sources: [] })
    const entry = map.get(clean)
    if (!entry.sources.includes(source)) entry.sources.push(source)
  }
  for (const machine of machines) {
    for (const row of machine.access ?? []) {
      if (accessAuthTypeOf(row) === 'password' && text(row.authRef).length > 0) add(row.authRef, `登录凭据 · ${machine.name}`)
    }
    for (const service of machine.services ?? []) {
      if (text(service.authRef).length > 0) add(service.authRef, `服务 ${service.name} · ${machine.name}`)
    }
  }
  return [...map.values()]
}

function collectKeyPaths(machines) {
  const map = new Map()
  const add = (pathValue, source) => {
    const clean = text(pathValue)
    if (clean.length === 0) return
    if (!map.has(clean)) map.set(clean, { path: clean, sources: [] })
    const entry = map.get(clean)
    if (!entry.sources.includes(source)) entry.sources.push(source)
  }
  for (const machine of machines) {
    for (const row of machine.access ?? []) {
      if (text(row.keyPath).length > 0) add(row.keyPath, `登录凭据 · ${machine.name}`)
    }
  }
  return [...map.values()]
}

/** 导入预览：不写盘，返回来源信息、本机匹配、冲突与凭据引用情况。 */
export async function previewImport({ raw, store, hostname, describeCredential, describeKeyPath }) {
  const plan = buildPlan(raw, { hostname, keepCredentialRefs: true })
  const existingMachines = store.read().machines
  const existingLocal = plan.localNorm.length === 0
    ? undefined
    : existingMachines.find(machine => normalizeHostname(machine.hostname) === plan.localNorm)
  const existingByKey = new Map(existingMachines.map(machine => [machineKey(machine), machine]))
  const nameConflicts = []
  const mergeMatches = []
  for (const machine of plan.importedMachines) {
    const key = machineKey(machine)
    const match = existingByKey.get(key)
    if (match !== undefined) mergeMatches.push({ imported: machine.name, existing: match.name, hostname: machine.hostname })
    const nameClash = existingMachines.find(other => normalizeName(other.name) === normalizeName(machine.name) && machineKey(other) !== key)
    if (nameClash !== undefined) nameConflicts.push({ imported: machine.name, existingHostname: nameClash.hostname })
  }
  const refs = collectCredentialRefs(plan.importedMachines)
  const credentialsAvailable = typeof describeCredential === 'function'
  const credentialRefs = []
  for (const item of refs) {
    let configured = false
    if (credentialsAvailable) {
      try {
        const info = await describeCredential(item.ref)
        configured = info?.configured === true
      } catch { configured = false }
    }
    credentialRefs.push({ ref: item.ref, sources: item.sources, configured })
  }
  const keyPathItems = collectKeyPaths(plan.importedMachines)
  const keyPathsAvailable = typeof describeKeyPath === 'function'
  const keyPaths = []
  for (const item of keyPathItems) {
    let valid = null
    if (keyPathsAvailable) {
      try {
        const status = await describeKeyPath(item.path)
        valid = status?.ok === true
      } catch {
        valid = false
      }
    }
    keyPaths.push({ path: item.path, sources: item.sources, valid })
  }
  const settings = plan.settings
  return {
    format: TRANSFER_FORMAT,
    formatVersion: TRANSFER_VERSION,
    exportedAt: typeof plan.envelope.exportedAt === 'string' ? plan.envelope.exportedAt : '',
    exportedFrom: plan.envelope.exportedFrom && typeof plan.envelope.exportedFrom === 'object' ? plan.envelope.exportedFrom : {},
    machineCount: plan.importedMachines.length,
    machines: plan.importedMachines.map(machine => ({ name: machine.name, hostname: machine.hostname, role: machine.role })),
    localMatch: plan.localMatches.length === 1
      ? { found: true, name: plan.localMatches[0].name, hostname: plan.localMatches[0].hostname }
      : { found: false, hostname: typeof hostname === 'string' ? hostname : '' },
    existingLocal: existingLocal === undefined ? null : { name: existingLocal.name, hostname: existingLocal.hostname },
    existingCount: existingMachines.length,
    mergeMatches,
    nameConflicts,
    credentialRefs,
    credentialsAvailable,
    keyPaths,
    keyPathsAvailable,
    settings: settings === undefined
      ? null
      : {
          customFieldCount: Array.isArray(settings.customFields) ? settings.customFields.length : undefined,
          promptOverrideLocales: settings.promptOverrides === undefined ? undefined : Object.keys(settings.promptOverrides),
          aiConfig: settings.aiConfig,
          injection: settings.injection,
        },
  }
}

function backupFiles(dataDir, store, fieldStore) {
  const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
  const dir = join(dataDir, 'backups', `import-${stamp}`)
  mkdirSync(dir, { recursive: true })
  const files = [store.dataFile, fieldStore.file, promptsFileIn(dataDir), configFileIn(dataDir), settingsFileIn(dataDir)]
  for (const file of files) {
    if (typeof file !== 'string' || !existsSync(file)) continue
    try { copyFileSync(file, join(dir, file.split(/[\\/]/u).pop())) } catch { /* 备份失败不阻塞，但下面会继续 */ }
  }
  return dir
}

/** 应用导入：覆盖或按真实主机名增量合并，并同步导入插件设置。 */
export function applyImport({ raw, store, fieldStore, dataDir, hostname, options = {} }) {
  const mode = options.mode === 'overwrite' ? 'overwrite' : (options.mode === 'merge' ? 'merge' : '')
  if (mode.length === 0) throw new StoreError('invalid-input', '导入方式只能是 overwrite（覆盖）或 merge（增量）')
  const plan = buildPlan(raw, { hostname, keepCredentialRefs: options.keepCredentialRefs !== false })
  const existingMachines = store.read().machines
  const existingLocal = plan.localNorm.length === 0
    ? undefined
    : existingMachines.find(machine => normalizeHostname(machine.hostname) === plan.localNorm)

  let resultMachines
  let preservedLocal = false
  if (mode === 'overwrite') {
    resultMachines = [...plan.importedMachines]
    if (plan.localMatches.length === 0 && existingLocal !== undefined) {
      resultMachines.push(existingLocal)
      preservedLocal = true
    }
  } else {
    resultMachines = existingMachines.map(machine => ({ ...machine }))
    for (const imported of plan.importedMachines) {
      const key = machineKey(imported)
      const index = resultMachines.findIndex(machine => machineKey(machine) === key)
      if (index >= 0) {
        const current = resultMachines[index]
        resultMachines[index] = {
          ...imported,
          id: current.id,
          createdAt: current.createdAt,
        }
      } else {
        const idClash = resultMachines.some(machine => machine.id === imported.id)
        resultMachines.push(idClash ? { ...imported, id: randomUUID() } : imported)
      }
    }
  }
  // 最终名称唯一性与 hostname 唯一性校验
  const seenNames = new Set()
  const seenHosts = new Set()
  for (const machine of resultMachines) {
    const nameLower = normalizeName(machine.name)
    if (seenNames.has(nameLower)) {
      throw new StoreError('conflict', `导入后机器名「${machine.name}」重复，请先调整名称或改用其他导入方式`)
    }
    seenNames.add(nameLower)
    const hostNorm = normalizeHostname(machine.hostname)
    if (hostNorm.length > 0) {
      if (seenHosts.has(hostNorm)) {
        throw new StoreError('conflict', `导入后主机名「${machine.hostname}」重复，请先调整主机名`)
      }
      seenHosts.add(hostNorm)
    }
  }

  const backupDir = backupFiles(dataDir, store, fieldStore)
  store.write({ machines: resultMachines })
  let settingsApplied = false
  if (plan.settings !== undefined) {
    if (plan.settings.customFields !== undefined) fieldStore.write(plan.settings.customFields)
    if (plan.settings.promptOverrides !== undefined) replacePromptOverrides(dataDir, plan.settings.promptOverrides)
    if (plan.settings.aiConfig !== undefined) saveAiConfig(dataDir, plan.settings.aiConfig)
    if (plan.settings.injection !== undefined) saveInjectionSettings(dataDir, plan.settings.injection)
    settingsApplied = true
  }
  const localMachine = resultMachines.find(machine => normalizeHostname(machine.hostname) === plan.localNorm)
  return {
    ok: true,
    mode,
    machineCount: resultMachines.length,
    importedCount: plan.importedMachines.length,
    localMachineName: localMachine?.name ?? null,
    preservedLocal,
    settingsApplied,
    backupDir,
  }
}
