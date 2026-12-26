/**
 * dsh-machine-context — 内置属性与字段定义。
 *
 * 机器数据是扁平的 JSON 对象：下面每个内置字段都是一个顶层 key，
 * 自定义文字字段放在 `custom` 数组里（每条 { key, text }）。
 * 机器下的 `services` 是单层子实体数组，每个服务同样由内置结构化字段 + `custom` 组成。
 * 这里集中维护字段标签、形状与保留名，供存储校验、工具目录与客户端表单共用。
 */

/** 内置字段：key → 中文标签与形状（text = 单值字符串；list = 对象数组）。 */
export const BUILTIN_FIELDS = Object.freeze({
  name: Object.freeze({ label: '机器名', kind: 'text' }),
  hostname: Object.freeze({ label: '系统主机名', kind: 'text' }),
  role: Object.freeze({ label: '类型', kind: 'text' }),
  purpose: Object.freeze({ label: '角色和用途', kind: 'text' }),
  os: Object.freeze({ label: '操作系统', kind: 'text' }),
  arch: Object.freeze({ label: '架构', kind: 'text' }),
  cpu: Object.freeze({ label: '处理器', kind: 'text' }),
  memory: Object.freeze({ label: '内存', kind: 'text' }),
  gpu: Object.freeze({ label: '显卡', kind: 'text' }),
  performance: Object.freeze({ label: '性能定位', kind: 'text' }),
  storage: Object.freeze({ label: '存储设备', kind: 'list' }),
  addresses: Object.freeze({ label: '地址', kind: 'list' }),
  access: Object.freeze({ label: '登录凭据', kind: 'list' }),
  power: Object.freeze({ label: '电源与唤醒', kind: 'text' }),
  services: Object.freeze({ label: '服务', kind: 'list' }),
  notes: Object.freeze({ label: '注意事项', kind: 'text' }),
  forbidden: Object.freeze({ label: '禁区', kind: 'text' }),
  confirm_before: Object.freeze({ label: '操作前需确认', kind: 'text' }),
  maintenance: Object.freeze({ label: '维护说明', kind: 'text' }),
  tags: Object.freeze({ label: '标签', kind: 'list' }),
})

/** 普通单值文本字段（不含 name / hostname 两个顶层身份字段）。 */
export const TEXT_FIELDS = Object.freeze([
  'role', 'purpose', 'os', 'arch',
  'cpu', 'memory', 'gpu', 'performance',
  'power',
  'notes', 'forbidden', 'confirm_before', 'maintenance',
])

/** 结构化列表字段及其行形状。 */
export const LIST_FIELDS = Object.freeze({
  storage: Object.freeze(['mount', 'device', 'model', 'capacity', 'media', 'usage']),
  addresses: Object.freeze(['type', 'value']),
  access: Object.freeze(['protocol', 'port', 'user', 'authType', 'keyPath', 'alias', 'authRef']),
})

/** 登录凭据行的认证方式：password=密码（凭据引用）；privateKey=私钥文件（只存路径）；alias=SSH 别名（agent）。 */
export const ACCESS_AUTH_TYPES = Object.freeze(['password', 'privateKey', 'alias'])

/**
 * 推断登录凭据行的认证方式（兼容旧数据：没有 authType 时按已有字段推断）。
 * @param {object|undefined|null} row
 */
export function accessAuthTypeOf(row) {
  const raw = typeof row?.authType === 'string' ? row.authType.trim() : ''
  if (ACCESS_AUTH_TYPES.includes(raw)) return raw
  const keyPath = typeof row?.keyPath === 'string' ? row.keyPath.trim() : ''
  if (keyPath.length > 0) return 'privateKey'
  const authRef = typeof row?.authRef === 'string' ? row.authRef.trim() : ''
  if (authRef.length > 0) return 'password'
  const alias = typeof row?.alias === 'string' ? row.alias.trim() : ''
  if (alias.length > 0) return 'alias'
  return 'password'
}

/** 服务子实体的内置结构化字段。 */
export const SERVICE_BUILTIN_FIELDS = Object.freeze({
  name: Object.freeze({ label: '服务名', kind: 'text' }),
  kind: Object.freeze({ label: '类型', kind: 'text' }),
  protocol: Object.freeze({ label: '协议', kind: 'text' }),
  port: Object.freeze({ label: '端口', kind: 'text' }),
  endpoint: Object.freeze({ label: '入口', kind: 'text' }),
  description: Object.freeze({ label: '描述', kind: 'text' }),
  usage: Object.freeze({ label: '用法', kind: 'text' }),
  notes: Object.freeze({ label: '注意事项', kind: 'text' }),
  authMode: Object.freeze({ label: '凭据来源', kind: 'text' }),
  authRef: Object.freeze({ label: '凭据引用名', kind: 'text' }),
})

/** 服务内置文本字段（不含 name 之外的内部字段）。 */
export const SERVICE_TEXT_FIELDS = Object.freeze(Object.keys(SERVICE_BUILTIN_FIELDS))

/** 服务的凭据来源：空 = 未设置；inherit = 沿用机器的登录凭据；own = 服务单独凭据。 */
export const SERVICE_AUTH_MODES = Object.freeze(['inherit', 'own'])

/** 不能用作服务自定义字段 key 的名字（服务内置字段 + 内部字段）。 */
export const SERVICE_RESERVED_CUSTOM_KEYS = Object.freeze(new Set([
  ...Object.keys(SERVICE_BUILTIN_FIELDS),
  'id', 'custom', 'createdAt', 'updatedAt',
]))

/** 不能用作自定义字段 key 的名字（内置字段 + 数据文件内部字段）。 */
export const RESERVED_CUSTOM_KEYS = Object.freeze(new Set([
  ...Object.keys(BUILTIN_FIELDS),
  'id', 'custom', 'createdAt', 'updatedAt',
]))

/** 内置字段里带 `authRef` 的列表字段：登录凭据。 */
export const ACCESS_FIELD = 'access'
export const AUTH_REF_ROW_KEY = 'authRef'
