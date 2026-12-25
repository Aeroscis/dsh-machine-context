/**
 * dsh-machine-context — 本机事实识别。
 *
 * 只读取系统公开事实，不读密钥、不修改系统；所有外部命令都是尽力而为，
 * 缺命令或超时就跳过对应字段，不影响其余字段。
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'

function run(command, args, timeout = 2500) {
  try {
    return execFileSync(command, args, {
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    })
  } catch {
    return undefined
  }
}

/** 解析 /etc/os-release 风格的 KEY=VALUE 文本。 */
export function parseOsRelease(text) {
  const values = {}
  if (typeof text !== 'string') return values
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^([A-Za-z0-9_]+)=(.*)$/u)
    if (match === null) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    values[match[1]] = value.replace(/\\"/gu, '"')
  }
  return values
}

/** 字节数 → 可读容量（1024 进制，最多一位小数）。 */
export function formatCapacity(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let scaled = value
  let index = 0
  while (scaled >= 1024 && index < units.length - 1) {
    scaled /= 1024
    index += 1
  }
  const rounded = index === 0
    ? Math.round(scaled)
    : scaled >= 100 ? Math.round(scaled) : Math.round(scaled * 10) / 10
  return `${rounded} ${units[index]}`
}

/** Linux DMI chassis type → 机器类型（只认明确是笔记本/便携机的类型）。 */
export function roleFromChassisType(raw) {
  const code = Number(String(raw ?? '').trim())
  if (!Number.isFinite(code)) return undefined
  if ([8, 9, 10, 14, 31, 32].includes(code)) return 'laptop'
  if ([3, 4, 5, 6, 7, 15, 16, 17].includes(code)) return 'local'
  return undefined
}

function mediaOf(device, inherited) {
  const tran = device?.tran ?? inherited?.tran
  const name = String(device?.name ?? '')
  const rota = typeof device?.rota === 'boolean' ? device.rota : inherited?.rota
  if (tran === 'nvme' || /^nvme/iu.test(name)) return 'nvme'
  if (rota === false) return 'ssd'
  if (rota === true) return 'hdd'
  return ''
}

/** 解析 `lsblk -J -b -o NAME,MOUNTPOINT,SIZE,ROTA,TRAN,MODEL,TYPE` 的输出。 */
export function storageFromLsblk(jsonText) {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) return []
  let parsed
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return []
  }
  const rows = []
  const seenMounts = new Set()
  const visit = (device, parent) => {
    if (device === null || typeof device !== 'object') return
    const mountpoint = typeof device.mountpoint === 'string' ? device.mountpoint.trim() : ''
    const type = typeof device.type === 'string' ? device.type : ''
    const tran = device.tran ?? parent?.tran
    const rota = typeof device.rota === 'boolean' ? device.rota : parent?.rota
    const model = typeof device.model === 'string' && device.model.trim().length > 0
      ? device.model.trim()
      : (parent?.model ?? '')
    if (
      mountpoint.length > 0
      && !mountpoint.startsWith('[')
      && type !== 'loop'
      && !seenMounts.has(mountpoint)
    ) {
      seenMounts.add(mountpoint)
      rows.push({
        mount: mountpoint,
        device: typeof device.name === 'string' ? device.name.trim() : '',
        model,
        capacity: formatCapacity(device.size),
        media: mediaOf({ ...device, tran, rota }, parent),
        usage: '',
      })
    }
    for (const child of Array.isArray(device.children) ? device.children : []) {
      visit(child, { tran, rota, model })
    }
  }
  for (const device of Array.isArray(parsed?.blockdevices) ? parsed.blockdevices : []) visit(device, undefined)
  return rows
}

/** 解析 `df -kP` 输出（macOS / 兜底用）。 */
export function storageFromDf(text) {
  if (typeof text !== 'string') return []
  const rows = []
  const seen = new Set()
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^(\/\S+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+%)\s+(.+)$/u)
    if (match === null) continue
    const mount = match[6].trim()
    if (mount.length === 0 || seen.has(mount)) continue
    seen.add(mount)
    rows.push({
      mount,
      device: match[1].trim(),
      model: '',
      capacity: formatCapacity(Number(match[2]) * 1024),
      media: '',
      usage: '',
    })
  }
  return rows
}

function detectOs() {
  const platform = os.platform()
  const release = os.release()
  if (platform === 'linux') {
    try {
      if (existsSync('/etc/os-release')) {
        const info = parseOsRelease(readFileSync('/etc/os-release', 'utf8'))
        const name = info.PRETTY_NAME || info.NAME || ''
        if (name.length > 0) {
          return name.includes(release) ? name : `${name} (kernel ${release})`
        }
      }
    } catch {
      /* 读取失败时退回通用描述 */
    }
    return `Linux ${release}`
  }
  if (platform === 'darwin') return `macOS (Darwin ${release})`
  if (platform === 'win32') {
    let version = ''
    try {
      version = typeof os.version === 'function' ? String(os.version()) : ''
    } catch {
      version = ''
    }
    if (version.length > 0 && version !== release) return version.startsWith('Windows') ? version : `Windows ${version}`
    return `Windows (${release})`
  }
  return `${os.type()} ${release}`
}

function detectArch() {
  const arch = os.arch()
  const map = { x64: 'x86_64', ia32: 'x86', arm64: 'arm64', arm: 'arm' }
  return map[arch] ?? arch
}

function detectCpu() {
  const cpus = os.cpus()
  if (!Array.isArray(cpus) || cpus.length === 0) return ''
  const model = typeof cpus[0]?.model === 'string' ? cpus[0].model.trim() : ''
  return model.length > 0 ? `${model} (${cpus.length} logical CPUs)` : `${cpus.length} logical CPUs`
}

function detectMemory() {
  return formatCapacity(os.totalmem())
}

function detectAddresses() {
  const rows = []
  const seen = new Set()
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const info of entries ?? []) {
      if (info?.family !== 'IPv4' || info.internal === true) continue
      if (typeof info.address !== 'string' || info.address.length === 0) continue
      if (seen.has(info.address)) continue
      seen.add(info.address)
      rows.push({ type: 'lan', value: info.address })
    }
  }
  return rows
}

function cleanGpuLine(line) {
  return String(line)
    .replace(/^[0-9a-f:.]+\s+[^:]+:\s*/iu, '')
    .replace(/\s*\[[0-9a-f]{4}:[0-9a-f]{4}\](?=\s|$)/giu, '')
    .replace(/\s*\(rev\s+[^)]+\)\s*$/iu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function detectGpu() {
  const platform = os.platform()
  if (platform === 'linux') {
    const output = run('lspci', ['-nn'])
    if (output === undefined) return ''
    const models = output.split(/\r?\n/u)
      .filter(line => /(VGA compatible controller|3D controller|Display controller)/iu.test(line))
      .map(line => cleanGpuLine(line))
      .filter(line => line.length > 0)
    return [...new Set(models)].join(' / ')
  }
  if (platform === 'win32') {
    const output = run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name | ConvertTo-Json -Compress',
    ], 4000)
    if (output === undefined) return ''
    try {
      const parsed = JSON.parse(output.trim())
      const names = (Array.isArray(parsed) ? parsed : [parsed]).filter(item => typeof item === 'string' && item.trim().length > 0)
      return names.join(' / ')
    } catch {
      return ''
    }
  }
  if (platform === 'darwin') {
    const output = run('system_profiler', ['SPDisplaysDataType'], 4000)
    if (output === undefined) return ''
    const models = []
    for (const line of output.split(/\r?\n/u)) {
      const match = line.match(/^\s*Chipset Model:\s*(.+)$/u)
      if (match !== null) models.push(match[1].trim())
    }
    return [...new Set(models)].join(' / ')
  }
  return ''
}

function detectStorage() {
  const platform = os.platform()
  if (platform === 'linux') {
    const output = run('lsblk', ['-J', '-b', '-o', 'NAME,MOUNTPOINT,SIZE,ROTA,TRAN,MODEL,TYPE'])
    const fromLsblk = output === undefined ? [] : storageFromLsblk(output)
    if (fromLsblk.length > 0) return fromLsblk
    const df = run('df', ['-kP'])
    return df === undefined ? [] : storageFromDf(df)
  }
  if (platform === 'win32') {
    const output = run('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      'Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 3 } | Select-Object DeviceID,Size | ConvertTo-Json -Compress',
    ], 4000)
    if (output === undefined) return []
    try {
      const parsed = JSON.parse(output.trim())
      const list = Array.isArray(parsed) ? parsed : [parsed]
      return list
        .filter(item => item !== null && typeof item === 'object' && typeof item.DeviceID === 'string')
        .map(item => ({
          mount: item.DeviceID,
          device: item.DeviceID,
          model: '',
          capacity: formatCapacity(item.Size),
          media: '',
          usage: '',
        }))
    } catch {
      return []
    }
  }
  if (platform === 'darwin') {
    const output = run('df', ['-kP'])
    return output === undefined ? [] : storageFromDf(output)
  }
  return []
}

function detectRole() {
  if (os.platform() === 'linux') {
    try {
      if (existsSync('/sys/class/dmi/id/chassis_type')) {
        return roleFromChassisType(readFileSync('/sys/class/dmi/id/chassis_type', 'utf8'))
      }
    } catch {
      /* 部分虚拟机/容器没有可读的 DMI 信息 */
    }
  }
  return undefined
}

/** 汇总本机可识别的事实；识别不到的字段留空或省略。 */
export function detectLocalFacts() {
  const role = detectRole()
  const gpu = detectGpu()
  return {
    hostname: os.hostname(),
    ...(role === undefined ? {} : { role }),
    os: detectOs(),
    arch: detectArch(),
    cpu: detectCpu(),
    memory: detectMemory(),
    ...(gpu.length > 0 ? { gpu } : {}),
    addresses: detectAddresses(),
    storage: detectStorage(),
  }
}
