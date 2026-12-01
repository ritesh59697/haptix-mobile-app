/**
 * The private pocket's ed25519 key (docs/PRIVATE_SEND_PLAN.md, sections 4.1 and 4.1.1).
 *
 * Helius Privacy Rings only supports ed25519 owners, and Haptix funds sit in a passkey-owned
 * PDA, so private sends come from a separate, capped "pocket" key. This module owns that key:
 *
 * - **Storage:** one 32-byte seed per vault in OS secure storage, with no AsyncStorage
 *   fallback. Saving throws instead of degrading, and the seed must read back exactly.
 * - **No `requireAuthentication` keychain flag.** On Android a key stored that way can be
 *   invalidated for good when a new fingerprint is enrolled, and nothing can recover this
 *   key yet. Every use goes through an explicit biometric prompt instead, as with the
 *   guardian key in `haptix-auto-guardian.ts`.
 * - **Two entry points, nothing else signs:**
 *   - `deriveSeed` signs only the derivation message, which this module builds itself. The
 *     resulting seed goes to the Privacy Rings WebView, which can read the balance and
 *     build transactions but cannot spend (checked in tools/spr-checks).
 *   - `signTransaction` signs only a v1 transaction whose sole required signer is the
 *     pocket and whose programs are all on the caller's allowlist (the Privacy Rings
 *     registry and ring programs). Anything shaped like a derivation request is refused.
 *
 * The private transfer's hidden amount and recipient aren't visible in the transaction, so
 * this check can't confirm them; the private-balance cap bounds that trust.
 *
 * Testable in Node: the store takes its backends as arguments, and the app bindings at the
 * bottom load native modules lazily.
 */
import { ed25519 } from '@noble/curves/ed25519'
import { getAddressDecoder, getCompiledTransactionMessageDecoder } from '@solana/kit'

import type { AuthResult, SecureStoreLike } from './haptix-auto-guardian'

/** SecureStore key prefix; the vault address follows. SecureStore allows `[\w.-]` only. */
export const PRIVATE_POCKET_SECURE_KEY_PREFIX = 'haptix_private_pocket_v1_'
const SECURE_STORE_KEY_PATTERN = /^[\w.-]+$/
const SEED_LENGTH = 32

// Mirrors `ed25519DerivationMessage` in @heliuslabs/spr/keypair (pinned by
// tests/private-pocket-key.test.ts against the SDK), so the app can build it without
// loading the SDK under Hermes.
const OFFCHAIN_MESSAGE_MAGIC = Uint8Array.from([
  0xff, 0x73, 0x6f, 0x6c, 0x61, 0x6e, 0x61, 0x20, 0x6f, 0x66, 0x66, 0x63, 0x68, 0x61, 0x69, 0x6e,
])
const TSPP_APPLICATION_DOMAIN = Uint8Array.from([
  0x1d, 0x32, 0xa8, 0x85, 0x33, 0xaf, 0x12, 0xd3, 0x5e, 0x5a, 0xc6, 0xfc, 0xe8, 0x17, 0xa4, 0xcb, 0x81, 0x0b, 0xcc,
  0x41, 0x15, 0x38, 0x6b, 0x14, 0xa7, 0x8e, 0x8b, 0x2e, 0xf0, 0x9d, 0x86, 0x4c,
])
const DERIVATION_MESSAGE = 'TSPP/derive/v1'
const DERIVATION_PAYLOAD_PREFIX = 'TSPP/derive/'

export function pocketDerivationMessage(publicKey: Uint8Array): Uint8Array {
  const payload = new TextEncoder().encode(DERIVATION_MESSAGE)
  const message = new Uint8Array(85 + payload.length)
  message.set(OFFCHAIN_MESSAGE_MAGIC, 0)
  message[16] = 0
  message.set(TSPP_APPLICATION_DOMAIN, 17)
  message[49] = 0
  message[50] = 1
  message.set(publicKey, 51)
  message[83] = payload.length & 0xff
  message[84] = payload.length >> 8
  message.set(payload, 85)
  return message
}

function startsWith(bytes: Uint8Array, prefix: Uint8Array): boolean {
  return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b)
}

/** True for anything that could be a derivation request: off-chain envelopes or a bare payload. */
export function isDerivationShaped(message: Uint8Array): boolean {
  return (
    startsWith(message, OFFCHAIN_MESSAGE_MAGIC) ||
    startsWith(message, new TextEncoder().encode(DERIVATION_PAYLOAD_PREFIX))
  )
}

export type TxCheck = { ok: true } | { ok: false; reason: string }

/**
 * The pre-sign policy for Ring transactions. `allowedPrograms` comes from the Privacy Rings
 * SDK's address exports at runtime, never from a literal.
 */
export function checkPocketTransaction(
  messageBytes: Uint8Array,
  pocketAddress: string,
  allowedPrograms: readonly string[],
): TxCheck {
  if (isDerivationShaped(messageBytes)) return { ok: false, reason: 'derivation-shaped message' }
  let msg: {
    version: unknown
    header: { numSignerAccounts: number }
    staticAccounts: readonly string[]
    instructionHeaders?: readonly { programAccountIndex: number }[]
    addressTableLookups?: readonly unknown[]
  }
  try {
    msg = getCompiledTransactionMessageDecoder().decode(messageBytes) as unknown as typeof msg
  } catch {
    return { ok: false, reason: 'not a transaction message' }
  }
  if (msg.version !== 1) return { ok: false, reason: `unexpected transaction version ${String(msg.version)}` }
  if (msg.addressTableLookups?.length) return { ok: false, reason: 'address lookup tables are not allowed' }
  const signers = msg.staticAccounts.slice(0, msg.header.numSignerAccounts)
  if (signers.length !== 1 || signers[0] !== pocketAddress) {
    return { ok: false, reason: `the pocket must be the only signer (got ${signers.length})` }
  }
  const headers = msg.instructionHeaders ?? []
  if (headers.length === 0) return { ok: false, reason: 'no instructions' }
  for (const h of headers) {
    const program = msg.staticAccounts[h.programAccountIndex]
    if (!program || !allowedPrograms.includes(program)) {
      return { ok: false, reason: `program ${program ?? '(missing)'} is not allowed` }
    }
  }
  return { ok: true }
}

export interface PocketBackends {
  /** Null where OS secure storage is unavailable. */
  secure: SecureStoreLike | null
  randomBytes: (length: number) => Uint8Array
}

export type Authenticate = () => Promise<AuthResult>
export type PocketResult<T> = { ok: true; value: T } | { ok: false; error: string }

export const POCKET_SECURE_STORE_UNAVAILABLE =
  'This build cannot keep a private pocket key in secure device storage, so private sends are off.'

export function pocketSecureKeyFor(vault: string): string {
  const key = `${PRIVATE_POCKET_SECURE_KEY_PREFIX}${vault}`
  if (!SECURE_STORE_KEY_PATTERN.test(key)) throw new Error(`${JSON.stringify(vault)} does not form a SecureStore key`)
  return key
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
function fromHex(hex: string | null): Uint8Array | null {
  if (!hex || !/^[0-9a-f]{64}$/.test(hex)) return null
  return Uint8Array.from(hex.match(/../g)!, (h) => parseInt(h, 16))
}
const addressOf = (seed: Uint8Array) => getAddressDecoder().decode(ed25519.getPublicKey(seed)) as string

export function createPrivatePocketKeyStore(resolveBackends: () => PocketBackends) {
  async function load(vault: string): Promise<Uint8Array | null> {
    const { secure } = resolveBackends()
    if (!secure) return null
    return fromHex(await secure.getItem(pocketSecureKeyFor(vault)).catch(() => null))
  }

  /** Runs `fn` with the seed after `authenticate` succeeds, then wipes the copy. */
  async function withSeed<T>(vault: string, authenticate: Authenticate, fn: (seed: Uint8Array) => T) {
    const auth = await authenticate()
    if (!auth.success) return { ok: false, error: auth.error || 'Biometric verification was not completed.' } as const
    const seed = await load(vault)
    if (!seed) return { ok: false, error: 'This device has no private pocket key for this wallet.' } as const
    try {
      return { ok: true, value: fn(seed) } as const
    } finally {
      seed.fill(0)
    }
  }

  return {
    /** The pocket's Solana address, creating and storing the key on first use. */
    async ensure(vault: string): Promise<string> {
      const existing = await load(vault)
      if (existing) {
        const address = addressOf(existing)
        existing.fill(0)
        return address
      }
      const { secure, randomBytes } = resolveBackends()
      if (!secure) throw new Error(POCKET_SECURE_STORE_UNAVAILABLE)
      const seed = randomBytes(SEED_LENGTH)
      if (seed.length !== SEED_LENGTH || seed.every((b) => b === 0)) throw new Error('The random source failed.')
      const hex = toHex(seed)
      const address = addressOf(seed)
      seed.fill(0)
      await secure.setItem(pocketSecureKeyFor(vault), hex)
      if ((await secure.getItem(pocketSecureKeyFor(vault))) !== hex) {
        throw new Error('The private pocket key did not read back from secure storage. Please try again.')
      }
      return address
    },

    /** The pocket's address if a key exists, without creating one. */
    async address(vault: string): Promise<string | null> {
      const seed = await load(vault)
      if (!seed) return null
      const address = addressOf(seed)
      seed.fill(0)
      return address
    },

    /** Signs the derivation message for the WebView. The caller keeps the result in memory only. */
    deriveSeed(vault: string, authenticate: Authenticate): Promise<PocketResult<Uint8Array>> {
      return withSeed(vault, authenticate, (seed) =>
        ed25519.sign(pocketDerivationMessage(ed25519.getPublicKey(seed)), seed),
      )
    },

    /** Signs a Ring transaction's message after `checkPocketTransaction` accepts it. */
    async signTransaction(
      vault: string,
      messageBytes: Uint8Array,
      allowedPrograms: readonly string[],
      authenticate: Authenticate,
    ): Promise<PocketResult<Uint8Array>> {
      const address = await this.address(vault)
      if (!address) return { ok: false, error: 'This device has no private pocket key for this wallet.' }
      const verdict = checkPocketTransaction(messageBytes, address, allowedPrograms)
      if (!verdict.ok) return { ok: false, error: `Refused to sign: ${verdict.reason}` }
      return withSeed(vault, authenticate, (seed) => ed25519.sign(messageBytes, seed))
    },

    /** The raw 32-byte seed, for the export screen only. */
    exportSeed(vault: string, authenticate: Authenticate): Promise<PocketResult<Uint8Array>> {
      return withSeed(vault, authenticate, (seed) => seed.slice())
    },
  }
}

// ---------------------------------------------------------------------------
// App bindings
// ---------------------------------------------------------------------------

function resolveAppBackends(): PocketBackends {
  const { Platform } = require('react-native') as typeof import('react-native')
  return {
    secure: Platform.OS === 'web' ? null : appSecureStore(Platform.OS),
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  }
}

function appSecureStore(os: string): SecureStoreLike | null {
  try {
    const { requireOptionalNativeModule } = require('expo-modules-core') as typeof import('expo-modules-core')
    if (!requireOptionalNativeModule('ExpoSecureStore')) return null
    const store = require('expo-secure-store') as typeof import('expo-secure-store')
    const options = os === 'ios' ? { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY } : undefined
    return {
      getItem: (key) => store.getItemAsync(key),
      setItem: (key, value) => store.setItemAsync(key, value, options),
    }
  } catch {
    return null
  }
}

export const privatePocketKeys = createPrivatePocketKeyStore(resolveAppBackends)

/** Biometric prompt used for every pocket-key operation in the app. */
export function pocketAuthenticate(reason: string): Authenticate {
  return () => {
    const { promptBiometricAuth } = require('./haptix-passkey') as typeof import('./haptix-passkey')
    return promptBiometricAuth(reason)
  }
}
