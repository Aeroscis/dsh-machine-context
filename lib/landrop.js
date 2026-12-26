/**
 * dsh-machine-context — 局域网共享（LanDrop）。
 *
 * 同局域网内都装了本插件的 DSH 实例之间同步机器记录（不含任何密码/私钥值）：
 *   - 接收方开启「允许局域网设备发现并投送」后，监听 UDP 53539 应答发现查询，
 *     并在随机 TCP 端口接收投送；设置默认关闭，开启后 5 分钟自动关闭。
 *   - 发送方打开 LanDrop 面板时发 UDP 查询，收集应答里的设备列表，勾选设备与机器后
 *     通过加密 TCP 连接逐个投送（接收方按主机名增量合并、自动备份）。
 *   - 设备身份是持久的 Ed25519（签名/指纹）+ X25519（加密）密钥对；载荷用接收方
 *     公钥加密并用发送方私钥签名；信任按 Ed25519 公钥指纹固定，默认全部关闭。
 */

import dgram from 'node:dgram'
import net from 'node:net'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
  sign,
  verify,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { hostname as osHostname, networkInterfaces } from 'node:os'
import { dirname, join } from 'node:path'

import { StoreError } from './store.js'
import { applyImport, previewImport } from './transfer.js'

export const LANDROP_MAGIC = 'dsh-machine-context-landrop'
export const LANDROP_VERSION = 1
export const LANDROP_UDP_PORT = 53539
export const LANDROP_RECEIVE_WINDOW_MS = 5 * 60 * 1000

const MAX_TRANSFER_BYTES = 8 * 1024 * 1024
const DEFAULT_SCAN_TIMEOUT_MS = 2600
const DEFAULT_OFFER_TIMEOUT_MS = 120000
const DEFAULT_DISCOVERY_QUERY_RETRY_MS = 700

export function shortFingerprint(fingerprint) {
  const raw = typeof fingerprint === 'string' ? fingerprint : ''
  const head = raw.slice(0, 16)
  return head.replace(/(.{4})(?=.)/gu, '$1-')
}

function text(value, max = 200) {
  if (typeof value !== 'string') return ''
  const clean = value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim()
  return clean.length > max ? clean.slice(0, max) : clean
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isBase64(value) {
  return typeof value === 'string' && value.length > 0 && /^[A-Za-z0-9+/]+=*$/u.test(value)
}

function fingerprintOf(signingPublicKeyB64) {
  return createHash('sha256').update(Buffer.from(signingPublicKeyB64, 'base64')).digest('hex')
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

function deriveKey(sharedSecret) {
  return Buffer.from(hkdfSync('sha256', sharedSecret, Buffer.from(LANDROP_MAGIC), Buffer.from('payload'), 32))
}

function offerSignedText({ requestId, recipientFingerprint, payloadHash }) {
  return `${LANDROP_MAGIC}\nv${LANDROP_VERSION}\noffer\n${requestId}\n${recipientFingerprint}\n${payloadHash}`
}

function generateIdentity() {
  const signing = generateKeyPairSync('ed25519')
  const encrypt = generateKeyPairSync('x25519')
  return {
    deviceId: randomUUID(),
    signingPublicKey: signing.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    signingPrivateKey: signing.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    encryptPublicKey: encrypt.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    encryptPrivateKey: encrypt.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    createdAt: new Date().toISOString(),
  }
}

function emptyData() {
  return {
    version: 1,
    enabled: false,
    enabledUntil: 0,
    identity: generateIdentity(),
    trusted: {},
    blocked: {},
    recent: [],
  }
}

function ipv4ToInt(ip) {
  const parts = String(ip ?? '').split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return null
    const num = Number(part)
    if (num < 0 || num > 255) return null
    value = ((value << 8) | num) >>> 0
  }
  return value
}

function intToIpv4(value) {
  const n = Number(value) >>> 0
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

function computeBroadcastTargets(port) {
  const targets = [{ address: '255.255.255.255', port }]
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) {
        if ((info.family !== 'IPv4' && info.family !== 4) || info.internal || typeof info.netmask !== 'string') continue
        const addr = ipv4ToInt(info.address)
        const mask = ipv4ToInt(info.netmask)
        if (addr === null || mask === null) continue
        targets.push({ address: intToIpv4((addr | (~mask >>> 0)) >>> 0), port })
      }
    }
  } catch {
    /* 忽略接口枚举失败 */
  }
  const seen = new Set()
  return targets.filter(target => {
    const key = `${target.address}:${target.port}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function normalizeRemoteAddress(address) {
  const value = typeof address === 'string' ? address : ''
  return value.startsWith('::ffff:') ? value.slice(7) : value
}

function pickPreview(preview) {
  return {
    machineCount: preview?.machineCount ?? 0,
    machines: Array.isArray(preview?.machines) ? preview.machines : [],
    mergeMatches: Array.isArray(preview?.mergeMatches) ? preview.mergeMatches : [],
    nameConflicts: Array.isArray(preview?.nameConflicts) ? preview.nameConflicts : [],
    localMatch: preview?.localMatch ?? null,
  }
}

function publicTrustList(record) {
  if (!isPlainObject(record)) return []
  return Object.values(record)
    .filter(entry => isPlainObject(entry) && typeof entry.fingerprint === 'string')
    .map(entry => ({
      fingerprint: entry.fingerprint,
      shortFingerprint: shortFingerprint(entry.fingerprint),
      name: text(entry.name, 80),
      hostname: text(entry.hostname, 120),
      addedAt: typeof entry.addedAt === 'number' ? entry.addedAt : 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function publicDevice(entry) {
  return {
    deviceId: entry.deviceId,
    fingerprint: entry.fingerprint,
    shortFingerprint: shortFingerprint(entry.fingerprint),
    name: entry.name,
    hostname: entry.hostname,
    platform: entry.platform,
    address: entry.address,
    transferPort: entry.transferPort,
    lastSeen: entry.lastSeen,
  }
}

/**
 * 创建一个 LanDrop 服务实例。
 * @param {{
 *   dataDir: string,
 *   file?: string,
 *   store: import('./store.js').MachineContextStore,
 *   fieldStore: import('./custom-fields.js').CustomFieldStore,
 *   getHostname: () => string,
 *   getDisplayName?: () => string,
 *   log?: (level: string, message: string) => void,
 *   hostname?: string,
 *   displayName?: string,
 *   udpPort?: number,
 *   discoveryTargets?: () => Array<{address: string, port: number}>,
 *   scanTimeoutMs?: number,
 *   offerTimeoutMs?: number,
 *   platform?: string,
 * }} options
 */
export function createLandropService(options) {
  const dataDir = options?.dataDir
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new StoreError('invalid-input', 'LanDrop 需要数据目录')
  const store = options.store
  const fieldStore = options.fieldStore
  const getHostname = typeof options.getHostname === 'function' ? options.getHostname : () => osHostname()
  const log = typeof options.log === 'function' ? options.log : () => {}
  const file = typeof options.file === 'string' && options.file.length > 0 ? options.file : join(dataDir, 'landrop.json')
  const udpPort = Number.isInteger(options.udpPort) && options.udpPort > 0 && options.udpPort <= 65535 ? options.udpPort : LANDROP_UDP_PORT
  const scanTimeoutMs = Number.isInteger(options.scanTimeoutMs) && options.scanTimeoutMs > 0 ? options.scanTimeoutMs : DEFAULT_SCAN_TIMEOUT_MS
  const offerTimeoutMs = Number.isInteger(options.offerTimeoutMs) && options.offerTimeoutMs > 0 ? options.offerTimeoutMs : DEFAULT_OFFER_TIMEOUT_MS
  const receiveWindowMs = Number.isInteger(options.receiveWindowMs) && options.receiveWindowMs > 0 ? options.receiveWindowMs : LANDROP_RECEIVE_WINDOW_MS
  const platformLabel = typeof options.platform === 'string' && options.platform.length > 0 ? options.platform : process.platform

  let data
  let needsSave = false
  try {
    if (existsSync(file)) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (!isPlainObject(parsed)) throw new Error('root is not an object')
      const rawEnabledUntil = Number.isFinite(parsed.enabledUntil) ? parsed.enabledUntil : 0
      const enabledNow = parsed.enabled === true && rawEnabledUntil > Date.now()
      data = {
        version: 1,
        enabled: enabledNow,
        enabledUntil: enabledNow ? rawEnabledUntil : 0,
        identity: isPlainObject(parsed.identity) ? parsed.identity : generateIdentity(),
        trusted: isPlainObject(parsed.trusted) ? parsed.trusted : {},
        blocked: isPlainObject(parsed.blocked) ? parsed.blocked : {},
        recent: Array.isArray(parsed.recent)
          ? parsed.recent.filter(entry => isPlainObject(entry) && typeof entry.id === 'string').slice(0, 20)
          : [],
      }
      if (parsed.enabled === true && !enabledNow) needsSave = true
      const identity = data.identity
      if (
        typeof identity.deviceId !== 'string' || identity.deviceId.length === 0
        || !isBase64(identity.signingPublicKey) || !isBase64(identity.signingPrivateKey)
        || !isBase64(identity.encryptPublicKey) || !isBase64(identity.encryptPrivateKey)
      ) {
        data.identity = generateIdentity()
        needsSave = true
      }
    } else {
      data = emptyData()
      needsSave = true
    }
  } catch (error) {
    log('warn', `LanDrop 数据文件无法读取，已重置：${error instanceof Error ? error.message : String(error)}`)
    data = emptyData()
    needsSave = true
  }

  let signingPrivateKey
  let encryptPrivateKey
  try {
    signingPrivateKey = createPrivateKey({ key: Buffer.from(data.identity.signingPrivateKey, 'base64'), format: 'der', type: 'pkcs8' })
    encryptPrivateKey = createPrivateKey({ key: Buffer.from(data.identity.encryptPrivateKey, 'base64'), format: 'der', type: 'pkcs8' })
  } catch {
    data.identity = generateIdentity()
    needsSave = true
    signingPrivateKey = createPrivateKey({ key: Buffer.from(data.identity.signingPrivateKey, 'base64'), format: 'der', type: 'pkcs8' })
    encryptPrivateKey = createPrivateKey({ key: Buffer.from(data.identity.encryptPrivateKey, 'base64'), format: 'der', type: 'pkcs8' })
  }
  const ownFingerprint = fingerprintOf(data.identity.signingPublicKey)

  /** @type {Map<string, any>} */
  const discovered = new Map()
  /** @type {Map<string, any>} */
  const pending = new Map()
  /** @type {Map<string, number>} */
  const recentRequests = new Map()
  let udpSocket = null
  let tcpServer = null
  let transferPort = 0
  let listening = false
  let enabledTimer = null
  let listenError = ''
  let job = null
  let lastNotice = null

  function saveData() {
    try {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
      renameSync(tmp, file)
    } catch (error) {
      log('warn', `写入 LanDrop 数据失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (needsSave) saveData()

  function displayName() {
    if (typeof options.getDisplayName === 'function') {
      try {
        const value = text(options.getDisplayName(), 80)
        if (value.length > 0) return value
      } catch { /* fall through */ }
    }
    if (typeof options.displayName === 'string' && options.displayName.trim().length > 0) return text(options.displayName, 80)
    try {
      const snapshot = store.snapshot(getHostname())
      const current = snapshot.machines.find(machine => machine.id === snapshot.currentMachineId)
      if (current !== undefined && text(current.name, 80).length > 0) return text(current.name, 80)
    } catch { /* fall through */ }
    return text(getHostname(), 120) || 'DSH'
  }

  function publicSender() {
    return {
      deviceId: data.identity.deviceId,
      fingerprint: ownFingerprint,
      shortFingerprint: shortFingerprint(ownFingerprint),
      name: displayName(),
      hostname: text(getHostname(), 120),
      platform: platformLabel,
      signingKey: data.identity.signingPublicKey,
    }
  }

  function announcePacket() {
    return {
      magic: LANDROP_MAGIC,
      version: LANDROP_VERSION,
      type: 'announce',
      deviceId: data.identity.deviceId,
      fingerprint: ownFingerprint,
      shortFingerprint: shortFingerprint(ownFingerprint),
      name: displayName(),
      hostname: text(getHostname(), 120),
      platform: platformLabel,
      signingKey: data.identity.signingPublicKey,
      encryptKey: data.identity.encryptPublicKey,
      transferPort,
    }
  }

  function pruneRecentRequests(now = Date.now()) {
    for (const [id, at] of recentRequests) {
      if (now - at > 10 * 60 * 1000) recentRequests.delete(id)
    }
  }

  function onUdpMessage(buffer, rinfo) {
    let message
    try {
      message = JSON.parse(buffer.toString('utf8'))
    } catch {
      return
    }
    if (
      !isPlainObject(message)
      || message.magic !== LANDROP_MAGIC
      || message.version !== LANDROP_VERSION
      || message.type !== 'query'
    ) return
    if (message.deviceId === data.identity.deviceId) return
    if (!listening || udpSocket === null || transferPort <= 0) return
    try {
      const payload = Buffer.from(JSON.stringify(announcePacket()), 'utf8')
      udpSocket.send(payload, rinfo.port, rinfo.address, () => {})
    } catch {
      /* 应答发送失败忽略，发送方会重试查询 */
    }
  }

  function encryptFor(recipientEncryptPublicKey, plaintext) {
    const ephemeral = generateKeyPairSync('x25519')
    const recipientKey = createPublicKey({ key: Buffer.from(recipientEncryptPublicKey, 'base64'), format: 'der', type: 'spki' })
    const shared = diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientKey })
    const key = deriveKey(shared)
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return {
      ephemeralPublicKey: ephemeral.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: encrypted.toString('base64'),
    }
  }

  function decryptOffer(cipher) {
    if (!isPlainObject(cipher)) throw new StoreError('invalid-input', '载荷格式错误')
    if (!isBase64(cipher.ephemeralPublicKey) || !isBase64(cipher.iv) || !isBase64(cipher.tag) || !isBase64(cipher.data)) {
      throw new StoreError('invalid-input', '载荷字段不完整')
    }
    const senderKey = createPublicKey({ key: Buffer.from(cipher.ephemeralPublicKey, 'base64'), format: 'der', type: 'spki' })
    const shared = diffieHellman({ privateKey: encryptPrivateKey, publicKey: senderKey })
    const key = deriveKey(shared)
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(cipher.iv, 'base64'))
    decipher.setAuthTag(Buffer.from(cipher.tag, 'base64'))
    return Buffer.concat([decipher.update(Buffer.from(cipher.data, 'base64')), decipher.final()]).toString('utf8')
  }

  function verifyOfferSignature(senderSigningKey, signedText, signature) {
    const key = createPublicKey({ key: Buffer.from(senderSigningKey, 'base64'), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(signedText, 'utf8'), key, Buffer.from(signature, 'base64'))
  }

  function signOffer(signedText) {
    return sign(null, Buffer.from(signedText, 'utf8'), signingPrivateKey).toString('base64')
  }

  function addTrusted(sender) {
    data.trusted[sender.fingerprint] = {
      fingerprint: sender.fingerprint,
      name: text(sender.name, 80),
      hostname: text(sender.hostname, 120),
      addedAt: Date.now(),
    }
    delete data.blocked[sender.fingerprint]
    saveData()
  }

  function addBlocked(sender) {
    data.blocked[sender.fingerprint] = {
      fingerprint: sender.fingerprint,
      name: text(sender.name, 80),
      hostname: text(sender.hostname, 120),
      addedAt: Date.now(),
    }
    delete data.trusted[sender.fingerprint]
    saveData()
  }

  async function acceptPayload(sender, payload, kind) {
    const result = applyImport({
      raw: payload,
      store,
      fieldStore,
      dataDir,
      hostname: getHostname(),
      options: { mode: 'merge', keepCredentialRefs: true },
    })
    const notice = {
      id: randomUUID(),
      at: Date.now(),
      kind,
      senderName: text(sender.name, 80) || text(sender.hostname, 120) || shortFingerprint(sender.fingerprint),
      senderFingerprint: sender.fingerprint,
      machineCount: typeof result.importedCount === 'number' ? result.importedCount : 0,
      backupDir: typeof result.backupDir === 'string' ? result.backupDir : '',
    }
    lastNotice = notice
    data.recent = [notice, ...(Array.isArray(data.recent) ? data.recent : [])].slice(0, 20)
    saveData()
    return result
  }

  function queuePending(requestId, sender, payload, preview) {
    return new Promise(resolve => {
      const entry = {
        requestId,
        sender,
        payload,
        preview: pickPreview(preview),
        createdAt: Date.now(),
        resolve,
        timer: null,
      }
      entry.timer = setTimeout(() => {
        if (!pending.has(requestId)) return
        pending.delete(requestId)
        resolve({
          magic: LANDROP_MAGIC,
          version: LANDROP_VERSION,
          type: 'response',
          requestId,
          ok: false,
          status: 'timeout',
          message: '接收方未在规定时间内确认',
        })
      }, offerTimeoutMs)
      entry.timer.unref?.()
      pending.set(requestId, entry)
    })
  }

  async function handleOfferMessage(line, remoteAddress) {
    const base = { magic: LANDROP_MAGIC, version: LANDROP_VERSION, type: 'response' }
    let message
    try {
      message = JSON.parse(line)
    } catch {
      return { ...base, ok: false, status: 'error', message: '投送请求不是合法 JSON' }
    }
    if (
      !isPlainObject(message)
      || message.magic !== LANDROP_MAGIC
      || message.version !== LANDROP_VERSION
      || message.type !== 'offer'
    ) {
      return { ...base, ok: false, status: 'error', message: '不受支持的投送请求' }
    }
    const requestId = typeof message.requestId === 'string' && message.requestId.length > 0 && message.requestId.length <= 128 ? message.requestId : ''
    if (requestId.length === 0) return { ...base, ok: false, status: 'error', message: '投送请求缺少 requestId' }
    const respond = (ok, status, messageText) => ({ ...base, requestId, ok, status, message: messageText })
    if (!data.enabled) return respond(false, 'rejected', '接收方已关闭局域网接收')
    if (!isPlainObject(message.sender)) return respond(false, 'error', '投送请求缺少发送方信息')
    const senderRaw = message.sender
    if (!isBase64(senderRaw.signingKey) || !isBase64(message.signature)) return respond(false, 'invalid', '发送方签名信息不完整')
    let senderFingerprint
    try {
      senderFingerprint = fingerprintOf(senderRaw.signingKey)
    } catch {
      return respond(false, 'invalid', '发送方公钥无效')
    }
    if (senderRaw.fingerprint !== senderFingerprint) return respond(false, 'invalid', '发送方指纹与公钥不符')
    if (data.blocked[senderFingerprint] !== undefined) return respond(false, 'blocked', '接收方已拉黑该设备')
    if (message.recipientFingerprint !== ownFingerprint) return respond(false, 'invalid', '投送目标不是本机')
    let plaintext
    try {
      plaintext = decryptOffer(message.cipher)
    } catch {
      return respond(false, 'error', '载荷解密失败')
    }
    const payloadHash = sha256Hex(plaintext)
    const signedText = offerSignedText({ requestId, recipientFingerprint: ownFingerprint, payloadHash })
    let signatureOk = false
    try {
      signatureOk = verifyOfferSignature(senderRaw.signingKey, signedText, message.signature)
    } catch {
      signatureOk = false
    }
    if (!signatureOk) return respond(false, 'invalid', '发送方签名校验失败')
    let payload
    try {
      payload = JSON.parse(plaintext)
    } catch {
      return respond(false, 'error', '载荷不是合法 JSON')
    }
    if (!isPlainObject(payload) || payload.format !== 'dsh-machine-context') {
      return respond(false, 'error', '载荷不是机器上下文导出数据')
    }
    let preview
    try {
      preview = await previewImport({
        raw: payload,
        store,
        hostname: getHostname(),
        describeCredential: undefined,
      })
    } catch (error) {
      return respond(false, 'error', error instanceof Error ? error.message : '载荷校验失败')
    }
    pruneRecentRequests()
    if (recentRequests.has(requestId)) return respond(false, 'duplicate', '重复的投送请求')
    recentRequests.set(requestId, Date.now())
    const sender = {
      deviceId: text(senderRaw.deviceId, 128),
      fingerprint: senderFingerprint,
      shortFingerprint: shortFingerprint(senderFingerprint),
      name: text(senderRaw.name, 80) || text(senderRaw.hostname, 120) || shortFingerprint(senderFingerprint),
      hostname: text(senderRaw.hostname, 120),
      platform: text(senderRaw.platform, 40),
      signingKey: senderRaw.signingKey,
      address: normalizeRemoteAddress(remoteAddress),
    }
    if (data.trusted[senderFingerprint] !== undefined) {
      try {
        await acceptPayload(sender, payload, 'auto')
        return respond(true, 'accepted', '接收方已自动接收并合并')
      } catch (error) {
        return respond(false, 'error', error instanceof Error ? error.message : '接收方写入失败')
      }
    }
    return queuePending(requestId, sender, payload, preview)
  }

  function onTcpConnection(socket) {
    let buffer = ''
    let handled = false
    const timer = setTimeout(() => {
      if (!handled) socket.destroy()
    }, 30000)
    timer.unref?.()
    socket.setEncoding('utf8')
    socket.on('error', () => {})
    socket.on('data', chunk => {
      if (handled) return
      buffer += chunk
      if (buffer.length > MAX_TRANSFER_BYTES + 1024 * 256) {
        handled = true
        clearTimeout(timer)
        socket.destroy()
        return
      }
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      handled = true
      clearTimeout(timer)
      const line = buffer.slice(0, newline)
      handleOfferMessage(line, socket.remoteAddress)
        .then(response => {
          try {
            socket.end(`${JSON.stringify(response)}\n`)
          } catch { /* 对端可能已断开 */ }
        })
        .catch(error => {
          try {
            socket.end(`${JSON.stringify({ magic: LANDROP_MAGIC, version: LANDROP_VERSION, type: 'response', ok: false, status: 'error', message: error instanceof Error ? error.message : '处理投送失败' })}\n`)
          } catch { /* ignore */ }
        })
    })
  }

  async function listenUdp() {
    return new Promise((resolve, reject) => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
      const onError = error => {
        try { socket.close() } catch { /* ignore */ }
        reject(error)
      }
      socket.once('error', onError)
      socket.bind({ port: udpPort, address: '0.0.0.0', exclusive: false }, () => {
        socket.removeListener('error', onError)
        socket.on('error', error => {
          listenError = `UDP 监听错误：${error.message}`
          log('warn', listenError)
        })
        socket.on('message', (message, rinfo) => onUdpMessage(message, rinfo))
        resolve(socket)
      })
    })
  }

  async function listenTcp() {
    return new Promise((resolve, reject) => {
      const server = net.createServer(socket => onTcpConnection(socket))
      const onError = error => {
        try { server.close() } catch { /* ignore */ }
        reject(error)
      }
      server.once('error', onError)
      server.listen(0, '0.0.0.0', () => {
        server.removeListener('error', onError)
        server.on('error', error => {
          listenError = `TCP 监听错误：${error.message}`
          log('warn', listenError)
        })
        resolve(server)
      })
    })
  }

  function stopListeners() {
    if (udpSocket !== null) {
      try { udpSocket.close() } catch { /* ignore */ }
      udpSocket = null
    }
    if (tcpServer !== null) {
      try { tcpServer.close() } catch { /* ignore */ }
      tcpServer = null
    }
    transferPort = 0
    listening = false
    for (const [requestId, entry] of pending) {
      clearTimeout(entry.timer)
      entry.resolve({
        magic: LANDROP_MAGIC,
        version: LANDROP_VERSION,
        type: 'response',
        requestId,
        ok: false,
        status: 'rejected',
        message: '接收方已关闭局域网接收',
      })
    }
    pending.clear()
  }

  function clearEnabledTimer() {
    if (enabledTimer !== null) {
      clearTimeout(enabledTimer)
      enabledTimer = null
    }
  }

  function expireEnabled() {
    clearEnabledTimer()
    if (!data.enabled) return
    data.enabled = false
    data.enabledUntil = 0
    try {
      saveData()
    } catch (error) {
      log('warn', `局域网共享自动关闭状态保存失败：${error instanceof Error ? error.message : String(error)}`)
    }
    stopListeners()
    log('info', `局域网共享接收窗口已到 ${Math.round(receiveWindowMs / 1000)} 秒，自动关闭`)
  }

  function scheduleEnabledExpiry() {
    clearEnabledTimer()
    if (!data.enabled || !(data.enabledUntil > 0)) return
    const remaining = data.enabledUntil - Date.now()
    if (remaining <= 0) {
      expireEnabled()
      return
    }
    enabledTimer = setTimeout(() => { expireEnabled() }, remaining)
    enabledTimer.unref?.()
  }

  async function startListeners() {
    if (listening) return
    listenError = ''
    try {
      tcpServer = await listenTcp()
      transferPort = tcpServer.address()?.port ?? 0
      udpSocket = await listenUdp()
      listening = transferPort > 0 && udpSocket !== null
    } catch (error) {
      listenError = `无法启动局域网接收：${error instanceof Error ? error.message : String(error)}`
      log('warn', listenError)
      if (udpSocket !== null) { try { udpSocket.close() } catch { /* ignore */ } udpSocket = null }
      if (tcpServer !== null) { try { tcpServer.close() } catch { /* ignore */ } tcpServer = null }
      transferPort = 0
      listening = false
    }
  }

  function discoveryTargets() {
    if (typeof options.discoveryTargets === 'function') {
      try {
        const targets = options.discoveryTargets()
        if (Array.isArray(targets) && targets.length > 0) return targets
      } catch { /* fall through */ }
    }
    return computeBroadcastTargets(udpPort)
  }

  function validateAnnounce(message) {
    if (!isPlainObject(message) || message.magic !== LANDROP_MAGIC || message.version !== LANDROP_VERSION || message.type !== 'announce') return null
    if (message.deviceId === data.identity.deviceId) return null
    if (!isBase64(message.signingKey) || !isBase64(message.encryptKey)) return null
    const fingerprint = fingerprintOf(message.signingKey)
    if (message.fingerprint !== fingerprint) return null
    const port = Number(message.transferPort)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    try {
      createPublicKey({ key: Buffer.from(message.signingKey, 'base64'), format: 'der', type: 'spki' })
      createPublicKey({ key: Buffer.from(message.encryptKey, 'base64'), format: 'der', type: 'spki' })
    } catch {
      return null
    }
    return {
      deviceId: text(message.deviceId, 128) || fingerprint,
      fingerprint,
      shortFingerprint: shortFingerprint(fingerprint),
      name: text(message.name, 80) || text(message.hostname, 120) || shortFingerprint(fingerprint),
      hostname: text(message.hostname, 120),
      platform: text(message.platform, 40),
      signingKey: message.signingKey,
      encryptKey: message.encryptKey,
      transferPort: port,
    }
  }

  async function scan(options = {}) {
    const customTargets = Array.isArray(options?.targets) ? options.targets : null
    const targets = customTargets !== null && customTargets.length > 0
      ? customTargets
      : discoveryTargets()
    const found = new Map()
    let error = ''
    const socket = dgram.createSocket('udp4')
    try {
      await new Promise((resolve, reject) => {
        const onError = err => reject(err)
        socket.once('error', onError)
        socket.bind({ port: 0, address: '0.0.0.0' }, () => {
          socket.removeListener('error', onError)
          resolve()
        })
      })
      socket.setBroadcast(true)
      socket.on('error', () => { /* 单个目标发送失败或解析失败不中断整个扫描 */ })
    } catch (cause) {
      try { socket.close() } catch { /* ignore */ }
      return { devices: [], error: `无法打开发现端口：${cause instanceof Error ? cause.message : String(cause)}` }
    }
    const onMessage = (buffer, rinfo) => {
      let message
      try {
        message = JSON.parse(buffer.toString('utf8'))
      } catch {
        return
      }
      const info = validateAnnounce(message)
      if (info === null) return
      const entry = { ...info, address: normalizeRemoteAddress(rinfo.address), lastSeen: Date.now() }
      found.set(entry.fingerprint, entry)
    }
    socket.on('message', onMessage)
    const query = Buffer.from(JSON.stringify({
      magic: LANDROP_MAGIC,
      version: LANDROP_VERSION,
      type: 'query',
      deviceId: data.identity.deviceId,
    }), 'utf8')
    const sendQueries = () => {
      for (const target of targets) {
        try {
          socket.send(query, target.port, target.address, () => {})
        } catch { /* 某个网卡广播失败不影响其它目标 */ }
      }
    }
    sendQueries()
    let retryTimer = null
    if (scanTimeoutMs > DEFAULT_DISCOVERY_QUERY_RETRY_MS + 200) {
      retryTimer = setTimeout(sendQueries, DEFAULT_DISCOVERY_QUERY_RETRY_MS)
      retryTimer.unref?.()
    }
    await new Promise(resolve => {
      const timer = setTimeout(resolve, scanTimeoutMs)
      timer.unref?.()
    })
    if (retryTimer !== null) clearTimeout(retryTimer)
    socket.removeListener('message', onMessage)
    try { socket.close() } catch { /* ignore */ }
    if (targets.length === 0) error = '没有可用的局域网广播地址'
    for (const entry of found.values()) discovered.set(entry.deviceId, entry)
    const devices = [...found.values()].map(publicDevice).sort((a, b) => a.name.localeCompare(b.name))
    return { devices, error }
  }

  function sendOffer(target, request, timeoutMs) {
    return new Promise(resolve => {
      let settled = false
      let socket = null
      let buffer = ''
      let timer = null
      const finish = result => {
        if (settled) return
        settled = true
        if (timer !== null) clearTimeout(timer)
        try { socket?.destroy() } catch { /* ignore */ }
        resolve(result)
      }
      timer = setTimeout(() => finish({ ok: false, status: 'timeout', message: '等待接收方确认超时' }), timeoutMs)
      timer.unref?.()
      try {
        socket = net.connect({ host: target.address, port: target.transferPort })
      } catch (error) {
        finish({ ok: false, status: 'failed', message: `无法连接接收方：${error instanceof Error ? error.message : String(error)}` })
        return
      }
      socket.setEncoding('utf8')
      socket.on('connect', () => {
        try {
          socket.write(`${JSON.stringify(request)}\n`)
        } catch (error) {
          finish({ ok: false, status: 'failed', message: `发送失败：${error instanceof Error ? error.message : String(error)}` })
        }
      })
      socket.on('data', chunk => {
        buffer += chunk
        if (buffer.length > 65536) {
          finish({ ok: false, status: 'failed', message: '接收方应答过长' })
          return
        }
        const newline = buffer.indexOf('\n')
        if (newline < 0) return
        let response
        try {
          response = JSON.parse(buffer.slice(0, newline))
        } catch {
          finish({ ok: false, status: 'failed', message: '接收方应答不是合法 JSON' })
          return
        }
        finish(response)
      })
      socket.on('error', error => {
        finish({ ok: false, status: 'failed', message: `连接接收方失败：${error.message}` })
      })
      socket.on('close', () => {
        if (!settled) finish({ ok: false, status: 'failed', message: '接收方提前断开连接' })
      })
    })
  }

  function publicJob(current) {
    if (current === null || current === undefined) return null
    return {
      id: current.id,
      createdAt: current.createdAt,
      finishedAt: current.finishedAt ?? null,
      status: current.status,
      targets: current.targets.map(target => ({
        deviceId: target.deviceId,
        name: target.name,
        hostname: target.hostname,
        address: target.address,
        fingerprint: target.fingerprint,
        shortFingerprint: target.shortFingerprint,
        status: target.status,
        message: target.message,
        updatedAt: target.updatedAt ?? target.createdAt ?? 0,
      })),
    }
  }

  async function runJob(currentJob, payload, targets) {
    try {
      const plaintext = JSON.stringify(payload)
      const payloadHash = sha256Hex(plaintext)
      for (let index = 0; index < targets.length; index += 1) {
        const target = targets[index]
        const entry = currentJob.targets[index]
        const requestId = randomUUID()
        entry.status = 'waiting'
        entry.updatedAt = Date.now()
        const signedText = offerSignedText({ requestId, recipientFingerprint: target.fingerprint, payloadHash })
        const signature = signOffer(signedText)
        const cipher = encryptFor(target.encryptKey, plaintext)
        const request = {
          magic: LANDROP_MAGIC,
          version: LANDROP_VERSION,
          type: 'offer',
          requestId,
          sender: publicSender(),
          recipientFingerprint: target.fingerprint,
          cipher,
          signature,
          sentAt: Date.now(),
        }
        const response = await sendOffer(target, request, offerTimeoutMs + 15000)
        entry.updatedAt = Date.now()
        if (isPlainObject(response) && response.requestId === requestId && response.ok === true) {
          entry.status = 'accepted'
          entry.message = text(response.message, 200) || '接收方已接收'
        } else {
          const status = isPlainObject(response) && typeof response.status === 'string' && response.status.length > 0 ? response.status : 'failed'
          entry.status = ['rejected', 'blocked', 'timeout', 'duplicate', 'invalid'].includes(status) ? status : 'failed'
          entry.message = text(isPlainObject(response) ? response.message : '', 200) || (entry.status === 'timeout' ? '等待接收方确认超时' : '投送失败')
        }
      }
    } catch (error) {
      log('warn', `LanDrop 发送任务失败：${error instanceof Error ? error.message : String(error)}`)
      for (const target of currentJob.targets) {
        if (target.status === 'pending' || target.status === 'waiting') {
          target.status = 'failed'
          target.message = error instanceof Error ? error.message : String(error)
          target.updatedAt = Date.now()
        }
      }
    } finally {
      currentJob.status = 'done'
      currentJob.finishedAt = Date.now()
    }
  }

  function send({ deviceIds, machineIds } = {}) {
    if (job !== null && job.status === 'running') throw new StoreError('busy', '上一次发送还在进行中，请等待完成')
    if (!Array.isArray(deviceIds) || deviceIds.length === 0) throw new StoreError('invalid-input', '请至少选择一台接收设备')
    if (!Array.isArray(machineIds) || machineIds.length === 0) throw new StoreError('invalid-input', '请至少选择一台要发送的机器')
    const allMachines = store.read().machines
    const selectedMachines = []
    for (const id of machineIds) {
      if (typeof id !== 'string' || id.length === 0) continue
      const machine = allMachines.find(item => item.id === id)
      if (machine === undefined) throw new StoreError('not-found', '所选机器记录已不存在，请刷新后重试')
      if (!selectedMachines.some(item => item.id === id)) selectedMachines.push(machine)
    }
    if (selectedMachines.length === 0) throw new StoreError('invalid-input', '请至少选择一台要发送的机器')
    const targets = []
    for (const deviceId of deviceIds) {
      if (typeof deviceId !== 'string' || deviceId.length === 0) continue
      const target = [...discovered.values()].find(entry => entry.deviceId === deviceId || entry.fingerprint === deviceId)
      if (target === undefined) throw new StoreError('not-found', '设备列表已过期，请重新搜索局域网设备')
      if (!targets.some(entry => entry.fingerprint === target.fingerprint)) targets.push(target)
    }
    if (targets.length === 0) throw new StoreError('invalid-input', '请至少选择一台接收设备')
    const payload = {
      format: 'dsh-machine-context',
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      exportedFrom: {
        hostname: getHostname(),
        machineName: displayName(),
        deviceId: data.identity.deviceId,
      },
      machines: JSON.parse(JSON.stringify(selectedMachines)),
    }
    const currentJob = {
      id: randomUUID(),
      createdAt: Date.now(),
      status: 'running',
      targets: targets.map(target => ({
        deviceId: target.deviceId,
        name: target.name,
        hostname: target.hostname,
        address: target.address,
        fingerprint: target.fingerprint,
        shortFingerprint: shortFingerprint(target.fingerprint),
        status: 'pending',
        message: '',
        updatedAt: Date.now(),
      })),
    }
    job = currentJob
    void runJob(currentJob, payload, targets)
    return publicJob(currentJob)
  }

  function pendingList() {
    return [...pending.values()].map(entry => ({
      requestId: entry.requestId,
      sender: {
        deviceId: entry.sender.deviceId,
        fingerprint: entry.sender.fingerprint,
        shortFingerprint: entry.sender.shortFingerprint,
        name: entry.sender.name,
        hostname: entry.sender.hostname,
        platform: entry.sender.platform,
        address: entry.sender.address,
      },
      preview: entry.preview,
      createdAt: entry.createdAt,
    }))
  }

  async function respond(requestId, action) {
    const id = typeof requestId === 'string' ? requestId.trim() : ''
    const entry = pending.get(id)
    if (entry === undefined) throw new StoreError('not-found', '这条投送请求已失效或已处理')
    if (!['accept', 'acceptTrust', 'reject', 'block'].includes(action)) {
      throw new StoreError('invalid-input', 'action 只能是 accept / acceptTrust / reject / block')
    }
    clearTimeout(entry.timer)
    pending.delete(id)
    const base = { magic: LANDROP_MAGIC, version: LANDROP_VERSION, type: 'response', requestId: id }
    if (action === 'reject' || action === 'block') {
      if (action === 'block') addBlocked(entry.sender)
      entry.resolve({ ...base, ok: false, status: action === 'block' ? 'blocked' : 'rejected', message: action === 'block' ? '接收方拒绝并拉黑' : '接收方拒绝' })
      return { requestId: id, action, accepted: false }
    }
    try {
      const result = await acceptPayload(entry.sender, entry.payload, 'manual')
      if (action === 'acceptTrust') addTrusted(entry.sender)
      entry.resolve({ ...base, ok: true, status: 'accepted', message: action === 'acceptTrust' ? '接收方已接收并信任该设备' : '接收方已接收并合并' })
      return { requestId: id, action, accepted: true, importedCount: result.importedCount, backupDir: result.backupDir }
    } catch (error) {
      entry.resolve({ ...base, ok: false, status: 'error', message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }

  function updateTrust(fingerprint, action) {
    const fp = typeof fingerprint === 'string' ? fingerprint.trim() : ''
    if (fp.length === 0) throw new StoreError('invalid-input', '缺少设备指纹')
    if (action === 'untrust') {
      delete data.trusted[fp]
      saveData()
    } else if (action === 'unblock') {
      delete data.blocked[fp]
      saveData()
    } else if (action === 'trust') {
      const existing = data.trusted[fp]
      if (existing === undefined) {
        const found = [...discovered.values()].find(entry => entry.fingerprint === fp)
        data.trusted[fp] = {
          fingerprint: fp,
          name: found?.name ?? shortFingerprint(fp),
          hostname: found?.hostname ?? '',
          addedAt: Date.now(),
        }
      }
      delete data.blocked[fp]
      saveData()
    } else if (action === 'block') {
      if (data.blocked[fp] === undefined) {
        const found = [...discovered.values()].find(entry => entry.fingerprint === fp)
        data.blocked[fp] = {
          fingerprint: fp,
          name: found?.name ?? shortFingerprint(fp),
          hostname: found?.hostname ?? '',
          addedAt: Date.now(),
        }
      }
      delete data.trusted[fp]
      saveData()
    } else {
      throw new StoreError('invalid-input', 'action 只能是 trust / untrust / block / unblock')
    }
    return publicState()
  }

  function publicState() {
    return {
      enabled: data.enabled,
      enabledUntil: data.enabled ? data.enabledUntil : 0,
      remainingMs: data.enabled ? Math.max(0, data.enabledUntil - Date.now()) : 0,
      receiveWindowMs,
      listening,
      listenError,
      udpPort,
      transferPort: listening ? transferPort : 0,
      deviceId: data.identity.deviceId,
      fingerprint: ownFingerprint,
      shortFingerprint: shortFingerprint(ownFingerprint),
      name: displayName(),
      hostname: text(getHostname(), 120),
      platform: platformLabel,
      trusted: publicTrustList(data.trusted),
      blocked: publicTrustList(data.blocked),
      pending: pendingList(),
      job: publicJob(job),
      lastNotice: lastNotice === null ? null : { ...lastNotice },
      recent: Array.isArray(data.recent) ? data.recent.slice(0, 20).map(entry => ({ ...entry })) : [],
    }
  }

  async function setEnabled(enabled) {
    const next = enabled === true
    clearEnabledTimer()
    data.enabled = next
    data.enabledUntil = next ? Date.now() + receiveWindowMs : 0
    saveData()
    if (next) {
      await startListeners()
      if (data.enabled) scheduleEnabledExpiry()
    } else {
      stopListeners()
    }
    return publicState()
  }

  async function startIfEnabled() {
    if (!data.enabled) return
    if (!(data.enabledUntil > Date.now())) {
      expireEnabled()
      return
    }
    await startListeners()
    if (data.enabled) scheduleEnabledExpiry()
  }

  function dispose() {
    clearEnabledTimer()
    stopListeners()
  }

  return {
    state: publicState,
    setEnabled,
    startIfEnabled,
    scan,
    send,
    respond,
    pendingList,
    updateTrust,
    dispose,
    publicIdentity: () => ({ deviceId: data.identity.deviceId, fingerprint: ownFingerprint, shortFingerprint: shortFingerprint(ownFingerprint), signingPublicKey: data.identity.signingPublicKey, encryptPublicKey: data.identity.encryptPublicKey }),
  }
}
