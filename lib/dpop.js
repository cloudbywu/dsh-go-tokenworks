// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// DPoP (RFC 9449) ES256 proofs for the school OIDC service.
// Private keys never leave this module or the 0600 state file.
import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'

const b64u = (value) => Buffer.from(value).toString('base64url')

/** A fresh P-256 key pair, stored as a JWK (the state file is chmod 600). */
export function createDpopKey() {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'jwk' })
}

/** The public half that goes into the DPoP header's jwk. */
export function dpopPublicJwk(jwk) {
  return { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y }
}

/** RFC 7638 JWK thumbprint: SHA-256 over the required members in lexicographic order. */
export function dpopThumbprint(jwk) {
  const pub = dpopPublicJwk(jwk)
  const canonical = JSON.stringify({ crv: pub.crv, kty: pub.kty, x: pub.x, y: pub.y })
  return createHash('sha256').update(canonical).digest('base64url')
}

/** Access-token hash for the DPoP ath claim. */
export function accessTokenHash(accessToken) {
  return createHash('sha256').update(accessToken, 'ascii').digest('base64url')
}

/** Strip the query and fragment: the htu is the request URL the server sees. */
export function dpopHtu(url) {
  const parsed = new URL(url)
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

/**
 * Build a DPoP proof JWT.
 * @param {{jwk: object, htm: string, htu: string, accessToken?: string, nonce?: string, now?: number}} options
 */
export function createDpopProof({ jwk, htm, htu, accessToken, nonce, now = Date.now() }) {
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: dpopPublicJwk(jwk) }
  const claims = {
    htm: htm.toUpperCase(),
    htu,
    iat: Math.floor(now / 1000),
    jti: randomBytes(16).toString('base64url'),
    ...(accessToken === undefined ? {} : { ath: accessTokenHash(accessToken) }),
    ...(nonce === undefined ? {} : { nonce }),
  }
  const encoded = b64u(JSON.stringify(header)) + '.' + b64u(JSON.stringify(claims))
  const key = createPrivateKey({ key: jwk, format: 'jwk' })
  // RS/ES signatures use the raw 64-byte r||s form, which is what DPoP requires.
  const signature = sign('sha256', Buffer.from(encoded), { key, dsaEncoding: 'ieee-p1363' })
  return encoded + '.' + b64u(signature)
}
