/**
 * Windows 辅助：本机 OpenSSH Server 一键安装。
 *
 * 安装逻辑在 windows-ssh-install.ps1 里（自助 UAC、国内镜像下载并校验、
 * 解压注册 sshd、修 logs ACL、放行防火墙、写入管理员授权公钥）。
 * 这里只负责：
 *   - 查询当前 SSH 状态（sc query + 本机 22 端口探测）；
 *   - 启动安装脚本并跟踪最近一次任务的进度/结果；
 *   - 只保存任务状态，不向浏览器暴露脚本输出里的敏感信息（脚本本身也不输出密钥）。
 */

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { createConnection } from 'node:net'
import { networkInterfaces, userInfo } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { StoreError } from './store.js'

const SCRIPT_PATH = fileURLToPath(new URL('./windows-ssh-install.ps1', import.meta.url))
const MAX_LOG_BYTES = 256 * 1024

const PHASE_MARKERS = [
  { marker: '==> 1/6', phase: 'download' },
  { marker: '==> 2/6', phase: 'install' },
  { marker: '==> 3/6', phase: 'service' },
  { marker: '==> 4/6', phase: 'firewall' },
  { marker: '==> 5/6', phase: 'keys' },
  { marker: '==> 6/6', phase: 'verify' },
]

/** 从安装脚本的 transcript 文本解析当前阶段与失败原因。 */
export function parseSetupLog(text) {
  const raw = typeof text === 'string' ? text : ''
  let phase = 'waiting-admin'
  let lastIndex = -1
  for (const item of PHASE_MARKERS) {
    const index = raw.lastIndexOf(item.marker)
    if (index > lastIndex) {
      lastIndex = index
      phase = item.phase
    }
  }
  let failure = null
  for (const match of raw.matchAll(/配置失败：([^\r\n]+)/gu)) failure = match
  if (failure !== null && failure.index >= lastIndex) {
    return { phase: 'failed', failed: failure[1].trim() }
  }
  if (raw.includes('配置完成。')) return { phase: 'done', failed: '' }
  return { phase, failed: '' }
}

function runCapture(spawnImpl, command, args, timeoutMs = 5000) {
  return new Promise(resolve => {
    let stdout = ''
    let stderr = ''
    let settled = false
    let timer
    let child
    const done = result => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    try {
      child = spawnImpl(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
      return
    }
    timer = setTimeout(() => {
      try { child?.kill?.() } catch { /* ignore */ }
      done({ code: -1, stdout, stderr: `${stderr}\ntimeout` })
    }, timeoutMs)
    timer.unref?.()
    child.stdout?.on?.('data', chunk => { if (stdout.length < 65536) stdout += String(chunk) })
    child.stderr?.on?.('data', chunk => { if (stderr.length < 65536) stderr += String(chunk) })
    child.once?.('error', error => done({ code: -1, stdout, stderr: error instanceof Error ? error.message : String(error) }))
    child.once?.('close', code => done({ code: code ?? -1, stdout, stderr }))
  })
}

function probePort(host, port, timeoutMs) {
  return new Promise(resolve => {
    let socket
    let settled = false
    const finish = value => {
      if (settled) return
      settled = true
      try { socket?.destroy?.() } catch { /* ignore */ }
      resolve(value)
    }
    try {
      socket = createConnection({ host, port })
    } catch {
      resolve(false)
      return
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

async function probeWindowsSsh({ spawnImpl, probePortImpl = probePort }) {
  let service = 'unknown'
  const result = await runCapture(spawnImpl, 'sc.exe', ['query', 'sshd'], 5000)
  const combined = `${result.stdout}\n${result.stderr}`
  if (result.code === 0) {
    const match = /STATE\s*:\s*(\d+)/iu.exec(result.stdout)
    if (match !== null) {
      const state = Number(match[1])
      if (state === 4) service = 'running'
      else if (state === 1 || state === 2 || state === 3 || state === 5 || state === 6 || state === 7) service = 'stopped'
    }
  } else if (result.code === 1060 || /1060|does not exist|not installed|不存在|未安装/iu.test(combined)) {
    service = 'absent'
  }
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files'
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
  const installed = service !== 'absent'
    || existsSync(join(programFiles, 'OpenSSH', 'sshd.exe'))
    || existsSync(join(systemRoot, 'System32', 'OpenSSH', 'sshd.exe'))
  let listening = false
  if (installed) {
    try { listening = await probePortImpl('127.0.0.1', 22, 600) } catch { listening = false }
  }
  // sc.exe 被沙箱/权限挡住时（拿不到服务状态），用「已安装 + 本机 22 端口在监听」推断服务在跑。
  if (service === 'unknown' && result.code === -1 && installed) service = listening ? 'running' : 'stopped'
  return { installed, service, listening }
}

function defaultPowerShellExe() {
  const root = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows'
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

const VIRTUAL_ADAPTER_RE = /vEthernet|Hyper-V|WSL|VMware|VirtualBox|Docker|Loopback|Tailscale|ZeroTier|Bluetooth|蓝牙/iu

/** 当前本机登录名与可用的局域网 IPv4 地址（用于弹窗里的登录命令提示）。 */
function defaultLoginInfo() {
  let username = ''
  try { username = userInfo().username } catch { username = process.env.USERNAME ?? '' }
  if (typeof username !== 'string' || username.trim().length === 0) username = process.env.USERNAME ?? ''
  const addresses = []
  try {
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      for (const entry of entries ?? []) {
        if (entry === null || typeof entry !== 'object') continue
        if (entry.family !== 'IPv4' || entry.internal === true) continue
        if (typeof entry.address !== 'string' || entry.address.length === 0) continue
        if (entry.address.startsWith('169.254.')) continue
        addresses.push({ interface: name, address: entry.address })
      }
    }
  } catch { /* ignore */ }
  addresses.sort((a, b) => Number(VIRTUAL_ADAPTER_RE.test(a.interface)) - Number(VIRTUAL_ADAPTER_RE.test(b.interface)))
  return { username: username.trim(), addresses }
}

/**
 * 创建 Windows 辅助服务。
 * 测试可注入 spawnImpl / probeSsh / probeLogin / powerShellExe / scriptPath / logPath / cacheDir。
 */
export function createWindowsAuxService(options = {}) {
  const platform = typeof options.platform === 'string' ? options.platform : process.platform
  const dataDir = typeof options.dataDir === 'string' ? options.dataDir : '.'
  const log = typeof options.log === 'function' ? options.log : () => {}
  const spawnImpl = typeof options.spawnImpl === 'function' ? options.spawnImpl : spawn
  const scriptPath = typeof options.scriptPath === 'string' ? options.scriptPath : SCRIPT_PATH
  const logPath = typeof options.logPath === 'string' ? options.logPath : join(dataDir, 'windows-ssh-install.log')
  const cacheDir = typeof options.cacheDir === 'string' ? options.cacheDir : join(dataDir, 'windows-ssh-cache')
  const powerShellExe = typeof options.powerShellExe === 'string' ? options.powerShellExe : defaultPowerShellExe()
  const probeLogin = typeof options.probeLogin === 'function' ? options.probeLogin : defaultLoginInfo
  const probeSsh = typeof options.probeSsh === 'function'
    ? options.probeSsh
    : () => probeWindowsSsh({ spawnImpl, ...(typeof options.probePortImpl === 'function' ? { probePortImpl: options.probePortImpl } : {}) })

  let job = null

  function readLogTail() {
    try {
      const text = readFileSync(logPath, 'utf8')
      return text.length > MAX_LOG_BYTES ? text.slice(-MAX_LOG_BYTES) : text
    } catch {
      return ''
    }
  }

  function publicJob() {
    if (job === null) return null
    if (job.state === 'running') {
      const parsed = parseSetupLog(readLogTail())
      if (parsed.phase !== 'waiting-admin') job.phase = parsed.phase
    }
    return {
      id: job.id,
      state: job.state,
      phase: job.phase,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      exitCode: job.exitCode,
      error: job.error,
    }
  }

  async function status() {
    if (platform !== 'win32') {
      return { supported: false, platform, ssh: null, job: null }
    }
    let ssh
    try {
      ssh = await probeSsh()
    } catch {
      ssh = { installed: false, service: 'unknown', listening: false }
    }
    let login = null
    try {
      const info = probeLogin()
      if (info !== null && typeof info === 'object') {
        login = {
          username: typeof info.username === 'string' ? info.username : '',
          addresses: Array.isArray(info.addresses)
            ? info.addresses
              .filter(item => item !== null && typeof item === 'object' && typeof item.address === 'string')
              .map(item => ({ interface: typeof item.interface === 'string' ? item.interface : '', address: item.address }))
            : [],
        }
      }
    } catch { login = null }
    return { supported: true, platform, ssh, job: publicJob(), login }
  }

  async function startSshInstall() {
    if (platform !== 'win32') {
      throw new StoreError('unavailable', 'Windows 辅助只在这台主机是 Windows 时可用')
    }
    if (job !== null && job.state === 'running') return status()

    try { rmSync(logPath, { force: true }) } catch { /* ignore */ }
    const jobId = randomUUID()
    job = {
      id: jobId,
      state: 'running',
      phase: 'waiting-admin',
      startedAt: Date.now(),
      finishedAt: null,
      exitCode: null,
      error: '',
    }

    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-LogPath', logPath, '-CacheDir', cacheDir]
    let child
    try {
      child = spawnImpl(powerShellExe, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      job.state = 'failed'
      job.phase = 'failed'
      job.finishedAt = Date.now()
      job.error = `无法启动安装脚本：${message}`
      log('warn', `Windows SSH 安装脚本启动失败：${message}`)
      return status()
    }

    let stderrTail = ''
    let settled = false
    const finish = (code, error) => {
      if (settled || job === null || job.id !== jobId) return
      settled = true
      job.exitCode = typeof code === 'number' ? code : null
      job.finishedAt = Date.now()
      const parsed = parseSetupLog(readLogTail())
      if (error === undefined && code === 0) {
        job.state = 'succeeded'
        job.phase = 'done'
        job.error = ''
      } else if (error === undefined && code === 1223) {
        job.state = 'cancelled'
        job.phase = 'cancelled'
        job.error = '已取消管理员授权，未做任何更改。'
      } else {
        job.state = 'failed'
        job.phase = 'failed'
        const fromSpawn = error === undefined ? '' : (error instanceof Error ? error.message : String(error))
        const detail = parsed.failed || fromSpawn || stderrTail.trim()
        job.error = detail.length > 0 ? detail : `安装失败（退出码 ${code === null || code === undefined ? '未知' : code}）`
      }
      log(job.state === 'succeeded' ? 'info' : 'warn', `Windows SSH 安装任务结束：state=${job.state} exit=${job.exitCode ?? 'n/a'}`)
    }
    child.stderr?.on?.('data', chunk => { stderrTail = (stderrTail + String(chunk)).slice(-2000) })
    child.stdout?.on?.('data', () => {})
    child.once?.('error', error => finish(null, error))
    child.once?.('close', code => finish(code, undefined))
    return status()
  }

  return { status, startSshInstall }
}
