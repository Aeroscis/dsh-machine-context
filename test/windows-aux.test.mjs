import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createWindowsAuxService, parseSetupLog } from '../lib/windows-aux.js'

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => {}
  return child
}

function flush() {
  return new Promise(resolve => setImmediate(resolve))
}

test('parseSetupLog maps installer milestones and failure message', () => {
  assert.deepEqual(parseSetupLog(''), { phase: 'waiting-admin', failed: '' })
  assert.equal(parseSetupLog('==> 1/6 获取官方 Win32-OpenSSH 发布包').phase, 'download')
  assert.equal(parseSetupLog('==> 1/6 ...\n==> 2/6 安装').phase, 'install')
  assert.equal(parseSetupLog('==> 1/6 ...\n==> 3/6 启动 sshd').phase, 'service')
  assert.equal(parseSetupLog('==> 4/6 放行防火墙').phase, 'firewall')
  assert.equal(parseSetupLog('==> 5/6 写入登录公钥').phase, 'keys')
  assert.equal(parseSetupLog('==> 6/6 自检').phase, 'verify')
  assert.deepEqual(parseSetupLog('==> 6/6 自检\n配置完成。\n已授权公钥'), { phase: 'done', failed: '' })
  assert.deepEqual(parseSetupLog('==> 1/6 获取\n配置失败：所有下载线路都失败了'), { phase: 'failed', failed: '所有下载线路都失败了' })
})

test('windows aux service is unavailable on non-Windows platforms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-winaux-'))
  try {
    const service = createWindowsAuxService({ dataDir: dir, platform: 'linux' })
    assert.deepEqual(await service.status(), { supported: false, platform: 'linux', ssh: null, job: null })
    await assert.rejects(() => service.startSshInstall(), /Windows 辅助只在这台主机是 Windows 时可用/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('windows aux service tracks installer progress and success without double-starting', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-winaux-'))
  try {
    const logPath = join(dir, 'windows-ssh-install.log')
    const cacheDir = join(dir, 'windows-ssh-cache')
    const spawned = []
    let child = null
    let probeState = { installed: false, service: 'absent', listening: false }
    const service = createWindowsAuxService({
      dataDir: dir,
      platform: 'win32',
      spawnImpl: (command, args, options) => {
        child = fakeChild()
        spawned.push({ command, args, options })
        return child
      },
      probeSsh: async () => probeState,
      probeLogin: () => ({ username: 'aeroscis', addresses: [{ interface: 'WLAN', address: '192.168.5.30' }] }),
      powerShellExe: 'powershell.exe',
      scriptPath: 'X:\\plugin\\lib\\windows-ssh-install.ps1',
      logPath,
      cacheDir,
    })

    const initial = await service.status()
    assert.equal(initial.supported, true)
    assert.deepEqual(initial.ssh, { installed: false, service: 'absent', listening: false })
    assert.equal(initial.job, null)
    assert.deepEqual(initial.login, { username: 'aeroscis', addresses: [{ interface: 'WLAN', address: '192.168.5.30' }] })

    const started = await service.startSshInstall()
    assert.equal(spawned.length, 1)
    assert.equal(spawned[0].command, 'powershell.exe')
    assert.deepEqual(spawned[0].args, [
      '-NoProfile', '-ExecutionPolicy', 'Bypass',
      '-File', 'X:\\plugin\\lib\\windows-ssh-install.ps1',
      '-LogPath', logPath,
      '-CacheDir', cacheDir,
    ])
    assert.equal(spawned[0].options.windowsHide, true)
    assert.equal(started.job.state, 'running')
    assert.equal(started.job.phase, 'waiting-admin')

    // 任务进行中再次点击安装：返回同一个任务，不重复拉起脚本。
    const again = await service.startSshInstall()
    assert.equal(spawned.length, 1)
    assert.equal(again.job.id, started.job.id)

    writeFileSync(logPath, '==> 1/6 获取官方 Win32-OpenSSH 发布包\n==> 2/6 安装\n', 'utf8')
    const halfway = await service.status()
    assert.equal(halfway.job.state, 'running')
    assert.equal(halfway.job.phase, 'install')

    writeFileSync(logPath, '==> 1/6 ...\n==> 6/6 自检\n配置完成。\n已授权公钥：administrators_authorized_keys（1 个）\n', 'utf8')
    probeState = { installed: true, service: 'running', listening: true }
    child.emit('close', 0)
    await flush()

    const finished = await service.status()
    assert.equal(finished.ssh.service, 'running')
    assert.equal(finished.ssh.listening, true)
    assert.deepEqual(finished.login, initial.login)
    assert.equal(finished.job.state, 'succeeded')
    assert.equal(finished.job.phase, 'done')
    assert.equal(finished.job.exitCode, 0)
    assert.equal(finished.job.error, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('windows aux service reports failure and UAC cancellation from the installer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-winaux-'))
  try {
    const logPath = join(dir, 'windows-ssh-install.log')
    let child = null
    const spawnImpl = () => {
      child = fakeChild()
      return child
    }
    const service = createWindowsAuxService({
      dataDir: dir,
      platform: 'win32',
      spawnImpl,
      probeSsh: async () => ({ installed: false, service: 'absent', listening: false }),
      powerShellExe: 'powershell.exe',
      scriptPath: 'X:\\windows-ssh-install.ps1',
      logPath,
      cacheDir: join(dir, 'cache'),
    })

    await service.startSshInstall()
    writeFileSync(logPath, '==> 1/6 获取官方 Win32-OpenSSH 发布包\n配置失败：所有下载线路都失败了（直连 GitHub 与镜像均不可用）\n', 'utf8')
    child.emit('close', 1)
    await flush()
    let result = await service.status()
    assert.equal(result.job.state, 'failed')
    assert.equal(result.job.phase, 'failed')
    assert.equal(result.job.exitCode, 1)
    assert.match(result.job.error, /所有下载线路都失败了/)

    // 用户在 UAC 弹窗点「否」：脚本以 1223 退出，不算失败。
    await service.startSshInstall()
    child.emit('close', 1223)
    await flush()
    result = await service.status()
    assert.equal(result.job.state, 'cancelled')
    assert.equal(result.job.phase, 'cancelled')
    assert.match(result.job.error, /已取消管理员授权/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('windows aux service reports spawn errors as a failed job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-winaux-'))
  try {
    const service = createWindowsAuxService({
      dataDir: dir,
      platform: 'win32',
      spawnImpl: () => { throw new Error('spawn powershell.exe ENOENT') },
      probeSsh: async () => ({ installed: false, service: 'absent', listening: false }),
      powerShellExe: 'powershell.exe',
      scriptPath: 'X:\\windows-ssh-install.ps1',
      logPath: join(dir, 'windows-ssh-install.log'),
      cacheDir: join(dir, 'cache'),
    })
    const result = await service.startSshInstall()
    assert.equal(result.job.state, 'failed')
    assert.equal(result.job.phase, 'failed')
    assert.match(result.job.error, /无法启动安装脚本：spawn powershell\.exe ENOENT/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
