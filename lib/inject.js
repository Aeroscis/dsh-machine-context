/**
 * dsh-machine-context — 首步注入的文本与消息构造。
 *
 * 常驻上下文只放「渐进式披露」的索引：机器名字（+ 本机标记）与工具用法。
 * 每台机器的详细属性、内置文字字段与自定义文字字段一律不注入，
 * 由模型按需调用 machine_context 工具拉取。
 */

import { randomUUID } from 'node:crypto'

import { normalizeHostname } from './store.js'

export const INJECTION_SOURCE_KIND = 'machine-context'
export const INJECTION_SECTION_NAME = 'machine-context'

export const MISSING_CONTEXT_WARNING = [
  '## 机器上下文',
  '机器上下文尚未初始化：环境中还没有登记任何机器。',
  '执行写盘、分区或跨机器操作前先询问用户；可以让用户在侧栏「机器上下文」面板中新建机器。',
].join('\n')

export function renderStorageErrorWarning(error) {
  const detail = error instanceof Error ? error.message : String(error)
  return [
    '## 机器上下文',
    `机器上下文读取失败（${detail}）。`,
    '执行写盘、分区或跨机器操作前先询问用户。',
  ].join('\n')
}

/** 从机器列表里找出唯一匹配当前主机名的那台；多个匹配视为无法判断。 */
export function currentMachineOf(machines, hostname) {
  const current = normalizeHostname(hostname)
  if (current.length === 0) return undefined
  const matches = machines.filter(machine => normalizeHostname(machine.hostname) === current)
  return matches.length === 1 ? matches[0] : undefined
}

/** 生成注入正文。machines 为空时给出未初始化警示。 */
export function renderInjection(machines, hostname) {
  if (!Array.isArray(machines) || machines.length === 0) return MISSING_CONTEXT_WARNING
  const current = currentMachineOf(machines, hostname)
  const names = machines.map(machine =>
    current !== undefined && machine.id === current.id ? `${machine.name}（本机）` : machine.name)
  return [
    '## 机器上下文',
    `环境中已知机器：${names.join('、')}。`,
    '需要某台机器的硬件、存储与使用规则时，用 machine_context 工具按机器名查询；只取当前任务需要的字段，不要凭名字猜测。',
  ].join('\n')
}

/** 构造一条持久的 user 消息；宿主只按结构使用，不依赖消息工厂包。 */
export function createMachineContextMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
    source: {
      kind: INJECTION_SOURCE_KIND,
      form: 'snapshot',
      sections: [{ name: INJECTION_SECTION_NAME, text }],
    },
  }
}

/** 当前会话模型可见的历史里是否已有 machine-context 快照消息。 */
export function hasMachineContextMessage(session) {
  try {
    if (session === undefined || session === null || typeof session.deriveMessages !== 'function') return false
    const messages = session.deriveMessages()
    if (!Array.isArray(messages)) return false
    return messages.some(message =>
      message !== null
      && typeof message === 'object'
      && message.role === 'user'
      && message.source !== undefined
      && message.source !== null
      && message.source.kind === INJECTION_SOURCE_KIND)
  } catch {
    return false
  }
}
