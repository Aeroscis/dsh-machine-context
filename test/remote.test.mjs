import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildSshArgs,
  collectRemoteFacts,
  defaultRefName,
  inferSshAuthType,
  normalizeArchName,
  listLocalSshPrivateKeys,
  normalizeRemoteConnection,
  parsePosixProbeOutput,
  parseWindowsProbeOutput,
  readLocalSshPrivateKey,
} from '../lib/remote.js'
import { StoreError } from '../lib/store.js'

function b64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64')
}

test('remote connection validation covers SSH auth types and rejects bad input', () => {
  const password = normalizeRemoteConnection({
    host: ' 192.168.1.9 ',
    port: '',
    user: ' dev ',
    authType: 'password',
    secret: 'p@ss',
  })
  assert.equal(password.method, 'ssh')
  assert.equal(password.host, '192.168.1.9')
  assert.equal(password.port, '22')
  assert.equal(password.user, 'dev')
  assert.equal(password.secret, 'p@ss')

  const key = normalizeRemoteConnection({ host: 'box', authType: 'privateKey', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc' })
  assert.ok(key.secret.endsWith('\n'))

  const agent = normalizeRemoteConnection({ host: '', authType: 'agent', alias: 'mybox' })
  assert.equal(agent.alias, 'mybox')
  assert.equal('secret' in agent, false)

  assert.throws(() => normalizeRemoteConnection({ host: 'box', method: 'smb' }), StoreError)
  assert.throws(() => normalizeRemoteConnection({ host: '', authType: 'agent', alias: '' }), StoreError)
  assert.throws(() => normalizeRemoteConnection({ host: 'box', port: '99999', authType: 'password', secret: 'x' }), StoreError)
  assert.throws(() => normalizeRemoteConnection({ host: 'box', authType: 'password', secret: '' }), StoreError)
  assert.throws(() => normalizeRemoteConnection({ host: 'box', authType: 'privateKey', privateKey: ' ' }), StoreError)
  assert.throws(() => normalizeRemoteConnection({ host: 'box', authType: 'token', secret: 'x' }), StoreError)
})

test('SSH helpers build arguments, ref names and detect credential kinds', () => {
  assert.equal(defaultRefName('My-Box.local'), 'SSH_MY_BOX_LOCAL')
  assert.equal(defaultRefName(''), 'SSH_REMOTE')
  assert.equal(inferSshAuthType('-----BEGIN OPENSSH PRIVATE KEY-----\nx'), 'privateKey')
  assert.equal(inferSshAuthType('plain-password'), 'password')
  assert.equal(normalizeArchName('AMD64'), 'x86_64')
  assert.equal(normalizeArchName('aarch64'), 'arm64')

  const password = buildSshArgs(
    normalizeRemoteConnection({ host: 'box', port: '2222', user: 'dev', authType: 'password', secret: 'x' }),
    { command: 'sh -s' },
  )
  assert.ok(password.includes('PreferredAuthentications=password,keyboard-interactive'))
  assert.ok(password.includes('-p'))
  assert.ok(password.includes('2222'))
  assert.ok(password.includes('-l'))
  assert.ok(password.includes('dev'))
  assert.equal(password.at(-2), 'box')
  assert.equal(password.at(-1), 'sh -s')

  const key = buildSshArgs(
    normalizeRemoteConnection({ host: 'box', authType: 'privateKey', privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nx' }),
    { keyPath: '/tmp/key' },
  )
  assert.ok(key.includes('-i'))
  assert.ok(key.includes('/tmp/key'))
  assert.ok(key.includes('IdentitiesOnly=yes'))

  const alias = buildSshArgs(
    normalizeRemoteConnection({ authType: 'agent', alias: 'mybox' }),
    { command: 'up' },
  )
  assert.ok(alias.includes('mybox'))
  assert.equal(alias.includes('-p'), false)
})

test('parsePosixProbeOutput decodes base64 sections into unified facts', () => {
  const output = [
    `UNAME_S=${b64('Linux\n')}`,
    `UNAME_M=${b64('x86_64\n')}`,
    `KERNEL=${b64('6.8.0\n')}`,
    `HOSTNAME=${b64('remote-box\n')}`,
    `NCPU=${b64('8\n')}`,
    `CPU_MODEL=${b64('Example Ryzen\n')}`,
    `MEM_BYTES=${b64('8589934592\n')}`,
    `OS_NAME=${b64('Ubuntu 24.04')}`,
    `OS_VER=`,
    `IP_OUT=${b64('2: eth0 inet 192.168.1.30/24 brd 192.168.1.255\n1: lo inet 127.0.0.1/8')}`,
    `GPU_OUT=${b64('01:00.0 VGA compatible controller [0300]: Example GPU [1002:1638] (rev c1)')}`,
    `LSBLK_OUT=${b64(JSON.stringify({ blockdevices: [{ name: 'sda', model: 'Example SSD', size: 512110190592, rota: false, tran: 'sata', type: 'disk', mountpoint: null, children: [{ name: 'sda1', size: 512000000000, mountpoint: '/', type: 'part' }] }] }))}`,
    `DF_OUT=`,
  ].join('\n')
  const facts = parsePosixProbeOutput(output)
  assert.equal(facts.hostname, 'remote-box')
  assert.equal(facts.os, 'Ubuntu 24.04 (kernel 6.8.0)')
  assert.equal(facts.arch, 'x86_64')
  assert.equal(facts.cpu, 'Example Ryzen (8 logical CPUs)')
  assert.equal(facts.memory, '8 GB')
  assert.deepEqual(facts.addresses, [{ type: 'lan', value: '192.168.1.30' }])
  assert.match(facts.gpu, /Example GPU/u)
  assert.equal(facts.storage.length, 1)
  assert.equal(facts.storage[0].mount, '/')
  assert.equal(facts.storage[0].media, 'ssd')
})

test('parseWindowsProbeOutput normalizes PowerShell JSON', () => {
  const raw = `WARNING: something\n${JSON.stringify({
    hostname: 'win-box',
    os: 'Microsoft Windows 11 Pro (build 22631)',
    arch: 'AMD64',
    cpuModel: 'Intel Test CPU',
    logicalCpus: 12,
    memoryBytes: 17179869184,
    gpus: ['Example GPU', 'Other GPU'],
    addresses: ['192.168.1.40', '127.0.0.1'],
    storage: [{ mount: 'C:', device: 'C:', capacityBytes: 500000000000 }],
  })}`
  const facts = parseWindowsProbeOutput(raw)
  assert.equal(facts.hostname, 'win-box')
  assert.equal(facts.arch, 'x86_64')
  assert.equal(facts.cpu, 'Intel Test CPU (12 logical CPUs)')
  assert.equal(facts.memory, '16 GB')
  assert.equal(facts.gpu, 'Example GPU / Other GPU')
  assert.deepEqual(facts.addresses, [{ type: 'lan', value: '192.168.1.40' }])
  assert.equal(facts.storage[0].mount, 'C:')
  assert.equal(facts.storage[0].capacity, '466 GB')
  assert.throws(() => parseWindowsProbeOutput('not json'), StoreError)
})

test('collectRemoteFacts runs the POSIX script through SSH mock and falls back to PowerShell', async () => {
  const conn = normalizeRemoteConnection({ host: 'box', authType: 'password', secret: 'x' })
  // 本机没有 sh（常见于 Windows）时无法真实执行 POSIX 探针脚本，只验证 PowerShell 回退与失败分类。
  const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0
  if (hasSh) {
    const local = await collectRemoteFacts(conn, {
      execSsh: async (_connection, options) => {
        if (options.command === 'sh -s') {
          const result = spawnSync('sh', ['-s'], { input: options.input, encoding: 'utf8' })
          return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr }
        }
        return { code: 1, stdout: '', stderr: 'unexpected' }
      },
    })
    assert.equal(local.platform, 'posix')
    assert.ok(local.facts.hostname.length > 0)
    assert.ok(Array.isArray(local.facts.storage))
  }

  const commands = []
  const windows = await collectRemoteFacts(conn, {
    execSsh: async (_connection, options) => {
      commands.push(options.command)
      if (options.command === 'sh -s') return { code: 127, stdout: '', stderr: 'sh: not found' }
      return {
        code: 0,
        stdout: JSON.stringify({ hostname: 'win-box', os: 'Windows 11', arch: 'AMD64', cpuModel: 'CPU', logicalCpus: 4, memoryBytes: 4294967296, gpus: [], addresses: [], storage: [] }),
        stderr: '',
      }
    },
  })
  assert.equal(windows.platform, 'windows')
  assert.equal(windows.facts.hostname, 'win-box')
  assert.equal(commands.length, 2)
  assert.match(commands[1], /^powershell\.exe -NoProfile -NonInteractive -EncodedCommand /u)
  const winScript = Buffer.from(commands[1].split(' ').pop(), 'base64').toString('utf16le')
  assert.match(winScript, /\[Console\]::OutputEncoding = \[System\.Text\.Encoding\]::UTF8/u)

  let calls = 0
  await assert.rejects(
    () => collectRemoteFacts(conn, {
      execSsh: async () => {
        calls += 1
        return { code: 255, stdout: '', stderr: 'Permission denied (publickey,password).' }
      },
    }),
    error => error instanceof StoreError && error.code === 'remote-connect' && /登录失败/u.test(error.message),
  )
  assert.equal(calls, 1)
})


test('local SSH private keys are listed and read without exposing arbitrary paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'mc-sshkeys-'))
  const sshDir = join(root, '.ssh')
  try {
    mkdirSync(sshDir, { recursive: true })
    writeFileSync(join(sshDir, 'id_rsa'), '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n')
    writeFileSync(join(sshDir, 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nBBBB\n-----END OPENSSH PRIVATE KEY-----\n')
    writeFileSync(join(sshDir, 'id_ed25519.pub'), 'ssh-ed25519 AAAA comment')
    writeFileSync(join(sshDir, 'config'), 'Host box\n  HostName box.local\n')
    writeFileSync(join(sshDir, 'notes.txt'), 'not a key')
    const keys = listLocalSshPrivateKeys(sshDir)
    assert.deepEqual(keys.map(key => key.name), ['id_ed25519', 'id_rsa'])
    assert.equal(keys[0].path, '~/.ssh/id_ed25519')
    assert.equal(readLocalSshPrivateKey('id_ed25519', sshDir).includes('BBBB'), true)
    assert.throws(() => readLocalSshPrivateKey('../secret', sshDir), StoreError)
    assert.throws(() => readLocalSshPrivateKey('notes.txt', sshDir), StoreError)
    assert.throws(() => readLocalSshPrivateKey('config', sshDir), StoreError)
    assert.deepEqual(listLocalSshPrivateKeys(join(root, 'missing')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
