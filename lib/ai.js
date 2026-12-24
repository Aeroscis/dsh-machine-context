/**
 * dsh-machine-context — 插件侧 AI 配置与简单文本调用（翻译等）。
 *
 * 模型路由可以在插件设置里单独配置 provider + model；留空时回退到 DSH 宿主
 * 当前默认模型（ctx.agentDefaultModel.currentSelection()）。API key 始终由
 * DSH 的 provider / credentials 管理，本插件不重复保存密钥。
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { StoreError } from './store.js'

export const CONFIG_VERSION = 1

export function configFileIn(dataDir) {
  return join(dataDir, 'config.json')
}

/** 读取插件自己的 AI 配置（不存在时返回空字符串）。 */
export function loadAiConfig(dataDir) {
  const file = configFileIn(dataDir)
  if (!existsSync(file)) return { provider: '', model: '' }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return {
      provider: typeof parsed?.provider === 'string' ? parsed.provider.trim() : '',
      model: typeof parsed?.model === 'string' ? parsed.model.trim() : '',
    }
  } catch {
    return { provider: '', model: '' }
  }
}

export function saveAiConfig(dataDir, input) {
  const provider = typeof input?.provider === 'string' ? input.provider.trim() : ''
  const model = typeof input?.model === 'string' ? input.model.trim() : ''
  if ((provider.length === 0) !== (model.length === 0)) {
    throw new StoreError('invalid-input', 'provider 与 model 需要同时填写或同时留空')
  }
  mkdirSync(dataDir, { recursive: true })
  const file = configFileIn(dataDir)
  const temp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
  writeFileSync(temp, `${JSON.stringify({ version: CONFIG_VERSION, provider, model }, null, 2)}\n`, 'utf8')
  renameSync(temp, file)
  return { provider, model }
}

/** 解析插件实际使用的模型路由：插件配置优先，否则跟随 DSH 默认模型。 */
export function resolveAiRoute(ctx, dataDir) {
  const config = loadAiConfig(dataDir)
  if (config.provider.length > 0 && config.model.length > 0) {
    return { provider: config.provider, model: config.model, source: 'plugin' }
  }
  const defaults = ctx.get('agentDefaultModel')
  if (defaults !== undefined && typeof defaults.currentSelection === 'function') {
    try {
      const selection = defaults.currentSelection()
      if (selection?.provider && selection?.model) {
        return { provider: selection.provider, model: selection.model, source: 'default' }
      }
    } catch {
      /* fall through */
    }
  }
  return undefined
}

/** 调一次模型输出纯文本；不支持工具调用，用于翻译/短文本生成。 */
export async function callModelText(ctx, route, options = {}) {
  const llm = ctx.get('llm')
  if (llm === undefined || typeof llm.stream !== 'function') {
    throw new StoreError('no-model', '宿主没有可用的 llm 服务')
  }
  if (route === undefined) {
    throw new StoreError('no-model', '没有可用的模型：请在插件设置里配置模型，或先给 DSH 选择默认模型')
  }
  const request = {
    provider: route.provider,
    model: route.model,
    ...(typeof options.system === 'string' && options.system.length > 0 ? { system: options.system } : {}),
    messages: [{ role: 'user', content: [{ type: 'text', text: String(options.prompt ?? '') }] }],
    ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  }
  const texts = []
  let finish
  for await (const chunk of llm.stream(request)) {
    if (chunk?.type === 'text-delta') texts.push(chunk.text)
    else if (chunk?.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind === 'error') {
    throw new StoreError('model-error', finish.failure?.message ?? '模型调用失败')
  }
  if (finish?.kind === 'aborted') {
    throw new StoreError('model-error', '模型调用被取消')
  }
  return texts.join('').trim()
}

const translationCache = new Map()
const TRANSLATION_CACHE_LIMIT = 64

function cacheKey(locale, text) {
  return `${locale}:${createHash('sha256').update(text).digest('hex')}`
}

function stripCodeFence(text) {
  const match = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/u)
  return match === null ? text : match[1]
}

export const TRANSLATION_SYSTEM = [
  'You are a precise technical translator for a DeepSeek Harness plugin prompt.',
  'Translate the user-provided Markdown into the requested target language.',
  'Keep the structure, headings, lists, field keys, tool names, action names, code blocks, URLs, and placeholder variables exactly as they are.',
  'Do not add explanations, notes, or quotation marks. Output only the translated Markdown.',
].join(' ')

/** 按需把一段 Markdown 翻译成目标语言；中文直接返回。内存临时缓存，不落盘。 */
export async function translateMarkdown(ctx, dataDir, text, targetLocale) {
  const locale = typeof targetLocale === 'string' && targetLocale.trim().length > 0 ? targetLocale.trim() : 'zh'
  if (locale.toLowerCase().startsWith('zh')) return text
  const key = cacheKey(locale, text)
  if (translationCache.has(key)) return translationCache.get(key)
  const route = resolveAiRoute(ctx, dataDir)
  const prompt = `Target language: ${locale}\n\n${text}`
  const translated = stripCodeFence(await callModelText(ctx, route, {
    system: TRANSLATION_SYSTEM,
    prompt,
    maxTokens: 4096,
  }))
  if (translated.length === 0) throw new StoreError('model-error', '模型没有返回翻译结果')
  translationCache.set(key, translated)
  if (translationCache.size > TRANSLATION_CACHE_LIMIT) {
    const oldest = translationCache.keys().next().value
    translationCache.delete(oldest)
  }
  return translated
}

/** 列出宿主可用 provider 和模型（用于设置界面）。 */
export async function listAvailableModels(ctx, provider) {
  const llm = ctx.get('llm')
  const providers = []
  const models = []
  if (llm !== undefined) {
    try {
      if (typeof llm.listProviders === 'function') {
        const list = await llm.listProviders()
        for (const item of Array.isArray(list) ? list : []) {
          if (item !== null && typeof item === 'object' && typeof item.id === 'string') {
            providers.push({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id })
          }
        }
      }
    } catch { /* ignore */ }
    if (typeof provider === 'string' && provider.length > 0 && typeof llm.listModels === 'function') {
      try {
        const list = await llm.listModels(provider)
        for (const item of Array.isArray(list) ? list : []) {
          if (item !== null && typeof item === 'object' && typeof item.id === 'string') {
            models.push({ id: item.id, name: typeof item.name === 'string' ? item.name : item.id })
          }
        }
      } catch { /* provider 可能不可查询模型列表 */ }
    }
  }
  return { providers, models }
}
