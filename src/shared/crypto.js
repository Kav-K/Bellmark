'use strict'

// Domain-separated lookup tags and authenticated storage. Existing records depend on these labels.

const {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHmac,
  createHash,
  timingSafeEqual,
} = require('node:crypto')
const id = (n = 16) => randomBytes(n).toString('base64url')
const hash = (value) => createHash('sha256').update(value).digest('base64url')
const same = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b))
function vault(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Storage unavailable')
  const derive = (part) =>
    createHmac('sha256', key)
      .update('bellmark/v1/' + part)
      .digest()
  const mac = derive('index'),
    cipher = derive('content')
  return {
    tag: (kind, value) =>
      createHmac('sha256', mac)
        .update(kind + '\0' + value)
        .digest('base64url'),
    seal(aad, plain) {
      const iv = randomBytes(12),
        enc = createCipheriv('aes-256-gcm', cipher, iv)
      enc.setAAD(Buffer.from('b1/' + aad))
      const c = Buffer.concat([enc.update(JSON.stringify(plain), 'utf8'), enc.final()])
      return Buffer.concat([iv, enc.getAuthTag(), c]).toString('base64url')
    },
    open(aad, wrapped) {
      const b = Buffer.from(wrapped, 'base64url'),
        dec = createDecipheriv('aes-256-gcm', cipher, b.subarray(0, 12))
      dec.setAAD(Buffer.from('b1/' + aad))
      dec.setAuthTag(b.subarray(12, 28))
      return JSON.parse(Buffer.concat([dec.update(b.subarray(28)), dec.final()]).toString('utf8'))
    },
  }
}

module.exports = { id, hash, same, vault }
