/**
 * dsh-machine-context — 远程机器事实采集（首期仅 SSH）。
 *
 * 凭据只在插件宿主进程内存与临时文件里短暂存在，不写入 machines.json，
 * 也不传入 AI 会话上下文；成功后由上层询问用户是否存入 DSH 凭据服务。
 * 远程采集脚本只读系统公开事实，拿不到的字段留空，不修改远端系统。
 */

import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { formatCapacity, storageFromDf, storageFromLsblk } from './detect.js'
import { StoreError } from './store.js'

export const REMOTE_METHODS = Object.freeze(['ssh'])
export const SSH_AUTH_TYPES = Object.freeze(['password', 'privateKey', 'agent'])

const SSH_METADATA_FILES = new Set([
  'authorized_keys',
  'authorized_keys2',
  'config',
  'environment',
  'known_hosts',
  'known_hosts.old',
  'rc',
])

const PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u

function sshDirectoryOf(input) {
  if (typeof input === 'string' && input.trim().length > 0) return input
  return join(homedir(), '.ssh')
}

/**
 * 列出本机 ~/.ssh 下看起来是私钥的文件（只返回文件名，不返回内容）。
 * @param {string|undefined} sshDir
 */
export function listLocalSshPrivateKeys(sshDir) {
  const directory = sshDirectoryOf(sshDir)
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return []
  }
  const keys = []
  for (const entry of entries) {
    const name = entry.name
    if (!entry.isFile() && !entry.isSymbolicLink()) continue
    if (name.startsWith('.') || name.endsWith('.pub')) continue
    if (SSH_METADATA_FILES.has(name)) continue
    const full = join(directory, name)
    try {
      if (statSync(full).size > 1024 * 1024) continue
      const content = readFileSync(full, 'utf8')
      if (!PRIVATE_KEY_RE.test(content)) continue
      keys.push({ name, path: `~/.ssh/${name}`, encrypted: /ENCRYPTED/u.test(content) })
    } catch {
      /* 跳过不可读的文件 */
    }
  }
  const priority = ['id_ed25519', 'id_ecdsa', 'id_rsa', 'id_dsa']
  keys.sort((a, b) => {
    const pa = priority.indexOf(a.name)
    const pb = priority.indexOf(b.name)
    if (pa !== pb) return (pa === -1 ? 999 : pa) - (pb === -1 ? 999 : pb)
    return a.name.localeCompare(b.name)
  })
  return keys
}

/** 读取选中的本机 ~/.ssh 私钥内容（只允许列表中的文件名，不接受任意路径）。 */
export function readLocalSshPrivateKey(keyName, sshDir) {
  const name = text(keyName)
  if (name.length === 0 || name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
    throw new StoreError('invalid-input', '请选择一个有效的本机 SSH 私钥')
  }
  const keys = listLocalSshPrivateKeys(sshDir)
  if (!keys.some(key => key.name === name)) {
    throw new StoreError('invalid-input', `本机 ~/.ssh 下找不到私钥 ${name}`)
  }
  const directory = sshDirectoryOf(sshDir)
  const content = readFileSync(join(directory, name), 'utf8')
  if (!PRIVATE_KEY_RE.test(content)) {
    throw new StoreError('invalid-input', `${name} 不是有效的 SSH 私钥文件`)
  }
  return content
}

/** 展开私钥路径中的 ~；`~/.ssh/...` 优先落到 sshDir（测试或自定义 ssh 目录）。 */
export function expandPrivateKeyPath(raw, options = {}) {
  const value = text(raw)
  if (value.length === 0) return ''
  const home = typeof options.home === 'string' && options.home.length > 0 ? options.home : homedir()
  const sshDir = typeof options.sshDir === 'string' && options.sshDir.length > 0 ? options.sshDir : join(home, '.ssh')
  if (value === '~') return home
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    const rest = value.slice(2)
    if (rest === '.ssh') return sshDir
    if (rest.startsWith('.ssh/') || rest.startsWith('.ssh\\')) return join(sshDir, rest.slice(5))
    return join(home, rest)
  }
  return value
}

/** 把宿主上的绝对路径显示为 ~/... 形式（不在 home 下则原样返回）。 */
export function keyPathToDisplay(absPath, home = homedir()) {
  const value = text(absPath)
  if (value.length === 0) return ''
  const root = String(home ?? '').replace(/[\\/]+$/u, '')
  if (root.length > 0 && (value === root || value.startsWith(`${root}/`) || value.startsWith(`${root}\\`))) {
    const rest = value.slice(root.length)
    return rest.length === 0 ? '~' : `~${rest}`
  }
  return value
}

/**
 * 检查一个本机私钥路径是否可用（只返回状态，不返回私钥内容）。
 * @returns {{path: string, exists: boolean, ok: boolean, reason: string}}
 */
export function inspectPrivateKeyPath(raw, options = {}) {
  const display = text(raw)
  if (display.length === 0) return { path: '', exists: false, ok: false, reason: 'empty' }
  const resolved = expandPrivateKeyPath(display, options)
  let stat
  try {
    stat = statSync(resolved)
  } catch {
    return { path: display, exists: false, ok: false, reason: 'missing' }
  }
  if (!stat.isFile()) return { path: display, exists: true, ok: false, reason: 'not-file' }
  if (stat.size > 1024 * 1024) return { path: display, exists: true, ok: false, reason: 'too-large' }
  let content
  try {
    content = readFileSync(resolved, 'utf8')
  } catch {
    return { path: display, exists: true, ok: false, reason: 'unreadable' }
  }
  if (!PRIVATE_KEY_RE.test(content)) return { path: display, exists: true, ok: false, reason: 'not-private-key' }
  return { path: display, exists: true, ok: true, reason: '' }
}

/** 读取私钥路径对应的内容；路径无效或不是私钥时抛 StoreError。 */
export function readPrivateKeyAtPath(raw, options = {}) {
  const status = inspectPrivateKeyPath(raw, options)
  if (!status.ok) {
    if (status.reason === 'empty') throw new StoreError('invalid-input', '私钥路径为空')
    if (status.reason === 'missing') throw new StoreError('invalid-input', `找不到私钥文件：${status.path}`)
    if (status.reason === 'not-file') throw new StoreError('invalid-input', `私钥路径不是文件：${status.path}`)
    if (status.reason === 'too-large') throw new StoreError('invalid-input', `私钥文件过大：${status.path}`)
    if (status.reason === 'unreadable') throw new StoreError('invalid-input', `私钥文件不可读：${status.path}`)
    throw new StoreError('invalid-input', `不是有效的 SSH 私钥文件：${status.path}`)
  }
  return readFileSync(expandPrivateKeyPath(status.path, options), 'utf8')
}

function runChooser(command, args, timeoutMs = 180000) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let child
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error), missing: error?.code === 'ENOENT' })
      return
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      resolve({ code: -1, stdout, stderr: `${stderr}\n选择文件超时`.trim(), missing: false })
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { stdout += chunk })
    child.stderr?.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: error instanceof Error ? error.message : String(error), missing: error?.code === 'ENOENT' })
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr, missing: false })
    })
  })
}

function firstOutputLine(stdout) {
  return String(stdout ?? '').split(/\r?\n/u).map(line => line.trim()).find(line => line.length > 0) ?? ''
}

/**
 * 在宿主机器上打开系统文件选择框选一个私钥文件；返回 `~/...` 形式路径，取消返回 null。
 * 只支持有桌面会话的本地宿主；不可用时抛 StoreError，让用户改用手动填写路径。
 */
export async function pickPrivateKeyFile(options = {}) {
  const title = text(options.title) || '选择 SSH 私钥'
  const home = typeof options.home === 'string' && options.home.length > 0 ? options.home : homedir()
  const sshDir = typeof options.sshDir === 'string' && options.sshDir.length > 0 ? options.sshDir : join(home, '.ssh')
  const startDir = existsSync(sshDir) ? sshDir : home
  const platform = options.platform ?? process.platform
  let picked = ''
  if (platform === 'darwin') {
    const result = await runChooser('osascript', ['-e', `POSIX path of (choose file with prompt "${title.replace(/"/gu, '\\"')}")`])
    if (result.missing) throw new StoreError('unavailable', '当前环境无法打开文件选择框，请手动填写私钥路径')
    if (result.code === 0) picked = firstOutputLine(result.stdout)
    else if (!/User canceled|User cancelled|-128/iu.test(result.stderr)) {
      throw new StoreError('unavailable', `打开文件选择框失败：${firstOutputLine(result.stderr) || '未知错误'}`)
    }
  } else if (platform === 'win32') {
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$dialog = New-Object System.Windows.Forms.OpenFileDialog',
      "$dialog.Title = 'Select SSH private key'",
      "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write($dialog.FileName) }",
    ].join('; ')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    const result = await runChooser('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-EncodedCommand', encoded])
    if (result.missing) throw new StoreError('unavailable', '当前环境无法打开文件选择框，请手动填写私钥路径')
    if (result.code === 0) picked = firstOutputLine(result.stdout)
    else throw new StoreError('unavailable', `打开文件选择框失败：${firstOutputLine(result.stderr) || '未知错误'}`)
  } else {
    let available = false
    const zenity = await runChooser('zenity', ['--file-selection', `--title=${title}`, '--file-filter=所有文件 | *'])
    if (!zenity.missing) {
      available = true
      if (zenity.code === 0) picked = firstOutputLine(zenity.stdout)
      else if (zenity.code !== 1) throw new StoreError('unavailable', `打开文件选择框失败：${firstOutputLine(zenity.stderr) || '未知错误'}`)
    } else {
      const kdialog = await runChooser('kdialog', ['--getopenfilename', startDir, '--title', title])
      if (!kdialog.missing) {
        available = true
        if (kdialog.code === 0) picked = firstOutputLine(kdialog.stdout)
        else if (kdialog.code !== 1) throw new StoreError('unavailable', `打开文件选择框失败：${firstOutputLine(kdialog.stderr) || '未知错误'}`)
      }
    }
    if (!available) throw new StoreError('unavailable', '当前环境无法打开文件选择框，请手动填写私钥路径')
  }
  if (picked.length === 0) return null
  return keyPathToDisplay(picked, home)
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

export function inferSshAuthType(secret) {
  return /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u.test(secret) ? 'privateKey' : 'password'
}

export function normalizeArchName(raw) {
  const value = text(raw)
  const lower = value.toLowerCase()
  if (lower === 'x86_64' || lower === 'amd64' || lower === 'x64') return 'x86_64'
  if (lower === 'arm64' || lower === 'aarch64') return 'arm64'
  if (lower === 'i386' || lower === 'i686' || lower === 'x86') return 'x86'
  return value
}

/** 默认凭据引用名：SSH_<大写主机名>，保证是合法标识符。 */
export function defaultRefName(hostnameOrHost) {
  const raw = text(hostnameOrHost).toLowerCase().replace(/[^a-z0-9]+/gu, '_').replace(/^_+|_+$/gu, '')
  const name = raw.length > 0 ? `SSH_${raw}`.toUpperCase() : 'SSH_REMOTE'
  return name.slice(0, 64)
}

/**
 * 校验远程连接表单。返回规范化后的连接对象；凭据字段只在这里整理，不打印。
 * @param {unknown} input
 */
export function normalizeRemoteConnection(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new StoreError('invalid-input', '远程连接信息必须是一个对象')
  }
  const method = text(input.method) || 'ssh'
  if (!REMOTE_METHODS.includes(method)) {
    throw new StoreError('invalid-input', '首期只支持 SSH 远程采集')
  }
  const authType = text(input.authType) || 'password'
  if (!SSH_AUTH_TYPES.includes(authType)) {
    throw new StoreError('invalid-input', 'SSH 认证方式只能是 password / privateKey / agent')
  }
  const host = text(input.host)
  const alias = text(input.alias)
  if (host.length === 0 && !(authType === 'agent' && alias.length > 0)) {
    throw new StoreError('invalid-input', '请填写远程主机地址（或使用 SSH 别名）')
  }
  const portRaw = text(input.port) || '22'
  if (!/^\d{1,5}$/u.test(portRaw)) throw new StoreError('invalid-input', 'SSH 端口必须是 1–65535 的数字')
  const port = Number(portRaw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new StoreError('invalid-input', 'SSH 端口必须是 1–65535 的数字')
  }
  let secret = ''
  if (authType === 'password') {
    secret = typeof input.secret === 'string' ? input.secret : ''
    if (secret.length === 0) throw new StoreError('invalid-input', '请填写 SSH 密码')
  } else if (authType === 'privateKey') {
    secret = typeof input.privateKey === 'string' ? input.privateKey : ''
    if (secret.trim().length === 0) throw new StoreError('invalid-input', '请粘贴 SSH 私钥内容')
    if (!secret.endsWith('\n')) secret += '\n'
  }
  const normalized = {
    method,
    host,
    port: String(port),
    user: text(input.user),
    authType,
    alias,
  }
  if (authType === 'password' || authType === 'privateKey') normalized.secret = secret
  return normalized
}

export function connectionLabel(connection) {
  if (connection.authType === 'agent' && connection.alias) {
    return `SSH 别名 ${connection.alias}`
  }
  const parts = [`${connection.host}${connection.port ? `:${connection.port}` : ''}`]
  if (connection.user) parts.push(`用户 ${connection.user}`)
  if (connection.alias) parts.push(`别名 ${connection.alias}`)
  return parts.join('，')
}

export function buildSshArgs(connection, options = {}) {
  const args = [
    '-T',
    '-o', 'ConnectTimeout=10',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'LogLevel=ERROR',
  ]
  if (connection.authType === 'password') {
    args.push(
      '-o', 'PreferredAuthentications=password,keyboard-interactive',
      '-o', 'PubkeyAuthentication=no',
      '-o', 'NumberOfPasswordPrompts=1',
    )
  } else if (connection.authType === 'privateKey') {
    if (options.keyPath) args.push('-i', options.keyPath)
    args.push(
      '-o', 'IdentitiesOnly=yes',
      '-o', 'BatchMode=yes',
      '-o', 'PreferredAuthentications=publickey',
    )
  } else {
    args.push('-o', 'BatchMode=yes')
  }
  let destination
  if (connection.authType === 'agent' && connection.alias) {
    destination = connection.alias
  } else {
    if (connection.port) args.push('-p', connection.port)
    if (connection.user) args.push('-l', connection.user)
    destination = connection.host
  }
  args.push(destination)
  if (typeof options.command === 'string' && options.command.length > 0) args.push(options.command)
  return args
}

function runProcess(command, args, options = {}) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let child
    try {
      child = spawn(command, args, {
        env: options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
      return
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      resolve({ code: -1, stdout, stderr: `${stderr}\n连接超时` })
    }, options.timeout ?? 30000)
    timer.unref?.()
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: error instanceof Error ? error.message : String(error) })
    })
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', chunk => { if (stdout.length < 4 * 1024 * 1024) stdout += chunk })
    child.stderr?.on('data', chunk => { if (stderr.length < 1024 * 1024) stderr += chunk })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr })
    })
    try {
      if (typeof options.input === 'string') child.stdin?.end(options.input)
      else child.stdin?.end()
    } catch { /* ignore */ }
  })
}

const ASKPASS_SCRIPT = `#!/bin/sh
printf '%s\\n' "$DSH_MC_SSH_SECRET"
`

/** 用一次临时凭据运行一条 SSH 命令；临时文件在结束后删除。 */
export async function runSshCommand(connection, options = {}) {
  const tempDir = mkdtempSync(join(tmpdir(), 'dsh-mc-ssh-'))
  try {
    chmodSync(tempDir, 0o700)
    const env = { ...process.env }
    const sshOptions = { command: options.command }
    if (connection.authType === 'password') {
      const askpass = join(tempDir, 'askpass.sh')
      writeFileSync(askpass, ASKPASS_SCRIPT, { encoding: 'utf8', mode: 0o700 })
      chmodSync(askpass, 0o700)
      env.SSH_ASKPASS = askpass
      env.SSH_ASKPASS_REQUIRE = 'force'
      env.DISPLAY = env.DISPLAY || 'dsh-machine-context'
      env.DSH_MC_SSH_SECRET = connection.secret
    } else if (connection.authType === 'privateKey') {
      const keyPath = join(tempDir, 'id_key')
      writeFileSync(keyPath, connection.secret, { encoding: 'utf8', mode: 0o600 })
      chmodSync(keyPath, 0o600)
      sshOptions.keyPath = keyPath
    }
    const args = buildSshArgs(connection, sshOptions)
    const result = await runProcess('ssh', args, {
      env,
      input: options.input,
      timeout: options.timeout ?? 30000,
    })
    if (connection.secret) {
      result.stderr = String(result.stderr ?? '').split(connection.secret).join('***')
    }
    return result
  } finally {
    try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

const POSIX_PROBE_SCRIPT = `#!/bin/sh
b64() { base64 2>/dev/null | tr -d '\\r\\n'; }
echo "UNAME_S=$(uname -s 2>/dev/null | b64)"
echo "UNAME_M=$(uname -m 2>/dev/null | b64)"
echo "KERNEL=$(uname -r 2>/dev/null | b64)"
echo "HOSTNAME=$(uname -n 2>/dev/null | b64)"
echo "NCPU=$( (nproc 2>/dev/null; sysctl -n hw.ncpu 2>/dev/null) | b64)"
echo "CPU_MODEL=$( (grep -m1 '^model name' /proc/cpuinfo 2>/dev/null | cut -d: -f2-; sysctl -n machdep.cpu.brand_string 2>/dev/null) | b64)"
echo "MEM_BYTES=$( (awk '/^MemTotal:/ {printf "%d", $2*1024}' /proc/meminfo 2>/dev/null; sysctl -n hw.memsize 2>/dev/null) | b64)"
echo "OS_NAME=$( ([ -r /etc/os-release ] && . /etc/os-release && printf '%s' "$PRETTY_NAME") 2>/dev/null | b64)"
echo "OS_VER=$( (sw_vers -productName 2>/dev/null; sw_vers -productVersion 2>/dev/null) | b64)"
echo "IP_OUT=$( (ip -o -4 addr show scope global 2>/dev/null || ifconfig 2>/dev/null) | b64)"
echo "GPU_OUT=$( (lspci -nn 2>/dev/null || system_profiler SPDisplaysDataType 2>/dev/null) | b64)"
echo "LSBLK_OUT=$( (lsblk -J -b -o NAME,MOUNTPOINT,SIZE,ROTA,TRAN,MODEL,TYPE 2>/dev/null) | b64)"
echo "DF_OUT=$( (df -kP 2>/dev/null) | b64)"
`

const WINDOWS_PROBE_SCRIPT = [
  // SSH 下 PowerShell 的 stdout 默认走控制台 OEM 代码页（中文系统为 GBK），
  // 宿主按 UTF-8 解码会把「专业版」之类的系统名读成乱码，先切到 UTF-8。
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
  "$ErrorActionPreference = 'SilentlyContinue'",
  '$cs = Get-CimInstance Win32_ComputerSystem',
  '$os = Get-CimInstance Win32_OperatingSystem',
  '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1',
  '$ips = @(Get-CimInstance Win32_NetworkAdapterConfiguration | Where-Object { $_.IPEnabled } | ForEach-Object { $_.IPAddress } | Where-Object { $_ -match "^\\d+\\.\\d+\\.\\d+\\.\\d+$" -and $_ -notlike "127.*" } | Select-Object -Unique)',
  '$gpus = @(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name } | Where-Object { $_ })',
  '$disks = @(Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -eq 3 } | ForEach-Object { [pscustomobject]@{ mount = $_.DeviceID; device = $_.DeviceID; capacityBytes = $_.Size } })',
  '$osText = if ($os.Caption) { $os.Caption + " (build " + $os.BuildNumber + ")" } else { "Windows" }',
  '$cpuText = ""',
  'if ($cpu.Name) { $cpuText = $cpu.Name.Trim() }',
  '$obj = [pscustomobject]@{ hostname = $env:COMPUTERNAME; os = $osText; arch = $env:PROCESSOR_ARCHITECTURE; cpuModel = $cpuText; logicalCpus = [int]$cs.NumberOfLogicalProcessors; memoryBytes = [int64]$cs.TotalPhysicalMemory; gpus = $gpus; addresses = $ips; storage = $disks }',
  '$obj | ConvertTo-Json -Depth 5 -Compress',
].join('\n')

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0) return ''
  try {
    return Buffer.from(value, 'base64').toString('utf8').trim()
  } catch {
    return ''
  }
}

function parseSections(textValue) {
  const fields = {}
  for (const line of String(textValue ?? '').split(/\r?\n/u)) {
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/u)
    if (match === null) continue
    fields[match[1]] = decodeBase64(match[2].trim())
  }
  return fields
}

function cleanGpuLine(line) {
  return String(line)
    .replace(/^[0-9a-f:.]+\s+[^:]+:\s*/iu, '')
    .replace(/\s*\[[0-9a-f]{4}:[0-9a-f]{4}\](?=\s|$)/giu, '')
    .replace(/\s*\(rev\s+[^)]+\)\s*$/iu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

function parsePosixAddresses(raw) {
  const rows = []
  const seen = new Set()
  const pattern = /\binet\s+(?:addr:)?(\d{1,3}(?:\.\d{1,3}){3})/gu
  let match
  while ((match = pattern.exec(String(raw ?? ''))) !== null) {
    const value = match[1]
    if (value.startsWith('127.')) continue
    if (seen.has(value)) continue
    seen.add(value)
    rows.push({ type: 'lan', value })
  }
  return rows
}

function parsePosixGpu(raw) {
  const models = []
  for (const line of String(raw ?? '').split(/\r?\n/u)) {
    if (/(VGA compatible controller|3D controller|Display controller)/iu.test(line)) {
      const cleaned = cleanGpuLine(line)
      if (cleaned.length > 0) models.push(cleaned)
      continue
    }
    const match = line.match(/^\s*Chipset Model:\s*(.+)$/u)
    if (match !== null) models.push(match[1].trim())
  }
  return [...new Set(models)].join(' / ')
}

/** 解析远程 POSIX 采集脚本输出。 */
export function parsePosixProbeOutput(output) {
  const fields = parseSections(output)
  const unameS = fields.UNAME_S || ''
  const kernel = fields.KERNEL || ''
  let os = ''
  if (unameS.toLowerCase() === 'linux') {
    const osName = fields.OS_NAME || ''
    os = osName.length > 0 ? (kernel.length > 0 ? `${osName} (kernel ${kernel})` : osName) : (kernel.length > 0 ? `Linux ${kernel}` : '')
  } else if (unameS.toLowerCase() === 'darwin') {
    const ver = fields.OS_VER || ''
    os = ver.length > 0
      ? `macOS${ver.startsWith('macOS') || ver.startsWith('Mac OS') ? '' : ' '}${ver}${kernel.length > 0 ? ` (Darwin ${kernel})` : ''}`
      : (kernel.length > 0 ? `macOS (Darwin ${kernel})` : 'macOS')
  } else if (unameS.length > 0) {
    os = kernel.length > 0 ? `${unameS} ${kernel}` : unameS
  }
  const ncpu = Number.parseInt(text(fields.NCPU), 10)
  const cpuModel = text(fields.CPU_MODEL)
  const cpu = cpuModel.length > 0
    ? `${cpuModel}${Number.isFinite(ncpu) && ncpu > 0 ? ` (${ncpu} logical CPUs)` : ''}`
    : (Number.isFinite(ncpu) && ncpu > 0 ? `${ncpu} logical CPUs` : '')
  const memoryBytes = Number.parseInt(text(fields.MEM_BYTES), 10)
  const memory = Number.isFinite(memoryBytes) && memoryBytes > 0 ? formatCapacity(memoryBytes) : ''
  const gpu = parsePosixGpu(fields.GPU_OUT)
  const addresses = parsePosixAddresses(fields.IP_OUT)
  let storage = []
  if (text(fields.LSBLK_OUT).startsWith('{')) {
    storage = storageFromLsblk(fields.LSBLK_OUT)
  }
  if (storage.length === 0 && fields.DF_OUT) {
    storage = storageFromDf(fields.DF_OUT)
  }
  return {
    hostname: text(fields.HOSTNAME),
    os,
    arch: normalizeArchName(fields.UNAME_M),
    cpu,
    memory,
    ...(gpu.length > 0 ? { gpu } : {}),
    addresses,
    storage,
    custom: [],
  }
}

/** 解析远程 Windows PowerShell 输出的 JSON。 */
export function parseWindowsProbeOutput(jsonText) {
  const raw = String(jsonText ?? '').trim()
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) throw new StoreError('remote-probe', '远程 Windows 采集结果不是 JSON')
  let parsed
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    throw new StoreError('remote-probe', '远程 Windows 采集结果无法解析')
  }
  const hostname = text(parsed?.hostname)
  if (hostname.length === 0) throw new StoreError('remote-probe', '远程 Windows 采集结果缺少主机名')
  const memoryBytes = Number(parsed?.memoryBytes)
  const logicalCpus = Number(parsed?.logicalCpus)
  const cpuModel = text(parsed?.cpuModel)
  const cpu = cpuModel.length > 0
    ? `${cpuModel}${Number.isFinite(logicalCpus) && logicalCpus > 0 ? ` (${logicalCpus} logical CPUs)` : ''}`
    : (Number.isFinite(logicalCpus) && logicalCpus > 0 ? `${logicalCpus} logical CPUs` : '')
  const gpuList = Array.isArray(parsed?.gpus) ? parsed.gpus : (typeof parsed?.gpus === 'string' ? [parsed.gpus] : [])
  const gpu = gpuList.map(item => text(item)).filter(item => item.length > 0).join(' / ')
  const addresses = []
  const seen = new Set()
  for (const item of Array.isArray(parsed?.addresses) ? parsed.addresses : []) {
    const value = text(item)
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(value) || value.startsWith('127.') || seen.has(value)) continue
    seen.add(value)
    addresses.push({ type: 'lan', value })
  }
  const storage = []
  for (const item of Array.isArray(parsed?.storage) ? parsed.storage : []) {
    if (item === null || typeof item !== 'object') continue
    const mount = text(item.mount)
    if (mount.length === 0) continue
    const bytes = Number(item.capacityBytes)
    storage.push({
      mount,
      device: text(item.device),
      model: '',
      capacity: Number.isFinite(bytes) && bytes > 0 ? formatCapacity(bytes) : '',
      media: '',
      usage: '',
    })
  }
  return {
    hostname,
    os: text(parsed?.os),
    arch: normalizeArchName(parsed?.arch),
    cpu,
    memory: Number.isFinite(memoryBytes) && memoryBytes > 0 ? formatCapacity(memoryBytes) : '',
    ...(gpu.length > 0 ? { gpu } : {}),
    addresses,
    storage,
    custom: [],
  }
}

function shortError(result) {
  const raw = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`.trim()
  const line = raw.split(/\r?\n/gu).map(item => item.trim()).filter(Boolean).slice(-2).join(' / ')
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

function describeRemoteFailure(posix, win) {
  const combined = `${posix?.stderr ?? ''}\n${win?.stderr ?? ''}`
  const windowsHint = '如果目标是 Windows，请确认已启用 OpenSSH Server（可选功能安装并启动 sshd）且放行 SSH 端口。'
  if (/UNPROTECTED PRIVATE KEY FILE|bad permissions/iu.test(combined)) {
    return '私钥文件权限过宽，请先执行 chmod 600 <私钥路径> 后再试。'
  }
  if (/passphrase|error in libcrypto/iu.test(combined)) {
    return '私钥带口令或格式不受支持：远程采集无法交互输入口令，请改用 SSH agent / 别名，或换用无口令私钥。'
  }
  if (/Permission denied/iu.test(combined)) {
    return `SSH 登录失败：用户名或凭据不正确。${windowsHint}`
  }
  if (/Host key verification failed/iu.test(combined)) {
    return 'SSH 主机密钥校验失败：目标主机的 host key 与已知记录不一致，请先在终端确认并更新 known_hosts。'
  }
  if (/Connection refused|Connection timed out|Operation timed out|No route to host|Could not resolve hostname/iu.test(combined)) {
    return `无法连接到远程主机：${shortError({ stderr: combined })}。${windowsHint}`
  }
  if (/ENOENT|not found/iu.test(combined) && !/sh:.*not found/iu.test(combined)) {
    return '本机找不到可用的 ssh 命令，请先安装 OpenSSH 客户端。'
  }
  const detail = shortError(posix) || shortError(win)
  return detail.length > 0 ? `远程采集失败：${detail}。${windowsHint}` : `远程采集失败，请检查网络、SSH 服务和登录凭据。${windowsHint}`
}

/**
 * 远程采集统一事实；先试 POSIX shell，失败再试 Windows PowerShell。
 * @param {object} connection normalizeRemoteConnection 的结果
 * @param {{ execSsh?: Function, timeout?: number }} options
 */
export async function collectRemoteFacts(connection, options = {}) {
  const execSsh = typeof options.execSsh === 'function' ? options.execSsh : runSshCommand
  const timeout = options.timeout ?? 30000
  const posix = await execSsh(connection, {
    command: 'sh -s',
    input: POSIX_PROBE_SCRIPT,
    timeout,
  })
  if (posix.code === 0) {
    const facts = parsePosixProbeOutput(posix.stdout)
    if (facts.hostname.length > 0) return { facts, platform: 'posix' }
  }
  const posixErr = `${posix.stderr ?? ''}\n${posix.stdout ?? ''}`
  if (posix.code === 255 && /Permission denied|Host key verification|Connection refused|timed out|No route to host|Could not resolve hostname/iu.test(posixErr)) {
    throw new StoreError('remote-connect', describeRemoteFailure(posix, undefined))
  }
  const encoded = Buffer.from(WINDOWS_PROBE_SCRIPT, 'utf16le').toString('base64')
  const win = await execSsh(connection, {
    command: `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`,
    timeout,
  })
  if (win.code === 0) {
    try {
      const facts = parseWindowsProbeOutput(win.stdout)
      return { facts, platform: 'windows' }
    } catch {
      /* fall through to error */
    }
  }
  throw new StoreError('remote-connect', describeRemoteFailure(posix, win))
}
