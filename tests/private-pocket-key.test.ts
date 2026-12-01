/**
 * Private pocket key suite (utils/haptix-private-pocket-key.ts)
 *
 * 1. The app's derivation message matches the Privacy Rings SDK byte for byte
 * 2. Keys are created once, stored in secure storage only, and must read back
 * 3. Every key use needs biometrics; a denied prompt signs nothing
 * 4. The pre-sign policy accepts only v1 Ring transactions signed by the pocket alone
 * 5. Derivation-shaped and malformed messages are never signed as transactions
 */
import { ed25519 } from '@noble/curves/ed25519'
import {
  address,
  appendTransactionMessageInstruction,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'
import {
  checkPocketTransaction,
  createPrivatePocketKeyStore,
  isDerivationShaped,
  pocketDerivationMessage,
  pocketSecureKeyFor,
  POCKET_SECURE_STORE_UNAVAILABLE,
} from '../utils/haptix-private-pocket-key'

let passed = 0
let failed = 0
function assert(condition: boolean, name: string, detail?: string) {
  if (condition) {
    console.log(`  PASS: ${name}`)
    passed++
  } else {
    console.error(`  FAIL: ${name}`)
    if (detail) console.error(`        Detail: ${detail}`)
    failed++
  }
}

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const memoryStore = () => {
  const map = new Map<string, string>()
  return {
    map,
    store: {
      getItem: async (k: string) => map.get(k) ?? null,
      setItem: async (k: string, v: string) => void map.set(k, v),
    },
  }
}
const allow = async () => ({ success: true })
const deny = async () => ({ success: false, error: 'cancelled' })

function v1Message(feePayer: string, programs: string[], extraSigner?: string): Uint8Array {
  let m: any = pipe(
    createTransactionMessage({ version: 1 } as never),
    (x: any) => setTransactionMessageFeePayer(address(feePayer), x),
    (x: any) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 1n },
        x,
      ),
  )
  for (const program of programs) {
    m = appendTransactionMessageInstruction(
      {
        programAddress: address(program),
        accounts: extraSigner ? [{ address: address(extraSigner), role: 3 }] : [],
        data: new Uint8Array([1, 2, 3]),
      } as never,
      m,
    )
  }
  return Uint8Array.from(compileTransaction(m).messageBytes)
}

async function main() {
  console.log('\n--- PRIVATE POCKET KEY SUITE ---\n')
  const sdkKeypair = await import('@heliuslabs/spr/keypair')
  const sdkInterface = await import('@heliuslabs/spr/interface')
  const allowed = [sdkInterface.SHIELDED_POOL_PROGRAM_ID, sdkInterface.USER_REGISTRY_PROGRAM_ID] as string[]

  // 1. Derivation message parity with the SDK.
  let same = true
  for (let i = 0; i < 16; i++) {
    const pub = ed25519.getPublicKey(rand(32))
    const ours = pocketDerivationMessage(pub)
    const theirs = sdkKeypair.ed25519DerivationMessage(sdkKeypair.bytes32(pub))
    if (Buffer.compare(Buffer.from(ours), Buffer.from(theirs)) !== 0) same = false
  }
  assert(same, 'derivation message matches the SDK for 16 random keys')
  assert(
    isDerivationShaped(pocketDerivationMessage(ed25519.getPublicKey(rand(32)))),
    'derivation message is flagged as derivation-shaped',
  )

  // 2. Storage.
  const vault = '9wC1ok8d4PrBDG3TS7iyEu9QxMCYv6BKrdLb3q4yZbke'
  const { map, store } = memoryStore()
  const keys = createPrivatePocketKeyStore(() => ({ secure: store, randomBytes: rand }))
  assert((await keys.address(vault)) === null, 'no address before the key exists')
  const pocket = await keys.ensure(vault)
  assert(map.has(pocketSecureKeyFor(vault)), 'key is stored under the per-vault SecureStore key')
  assert(/^[0-9a-f]{64}$/.test(map.get(pocketSecureKeyFor(vault)) ?? ''), 'stored value is a 32-byte hex seed')
  assert((await keys.ensure(vault)) === pocket, 'ensure returns the same pocket on the second call')
  assert((await keys.address(vault)) === pocket, 'address matches the created pocket')

  const noSecure = createPrivatePocketKeyStore(() => ({ secure: null, randomBytes: rand }))
  let threw = ''
  try {
    await noSecure.ensure(vault)
  } catch (e) {
    threw = String((e as Error).message)
  }
  assert(threw === POCKET_SECURE_STORE_UNAVAILABLE, 'no secure storage: ensure throws instead of falling back')

  const lossy = createPrivatePocketKeyStore(() => ({
    secure: { getItem: async () => null, setItem: async () => {} },
    randomBytes: rand,
  }))
  threw = ''
  try {
    await lossy.ensure('other-vault')
  } catch (e) {
    threw = String((e as Error).message)
  }
  assert(threw.includes('did not read back'), 'a write that does not read back throws')

  const zeroRng = createPrivatePocketKeyStore(() => ({
    secure: memoryStore().store,
    randomBytes: (n) => new Uint8Array(n),
  }))
  threw = ''
  try {
    await zeroRng.ensure(vault)
  } catch (e) {
    threw = String((e as Error).message)
  }
  assert(threw.includes('random source'), 'an all-zero random source is refused')

  // 3. Biometric gate and derivation seed.
  const denied = await keys.deriveSeed(vault, deny)
  assert(!denied.ok, 'deriveSeed with a denied prompt returns no seed')
  const derived = await keys.deriveSeed(vault, allow)
  const exported = await keys.exportSeed(vault, allow)
  assert(derived.ok && exported.ok, 'deriveSeed and exportSeed succeed after biometrics')
  if (derived.ok && exported.ok) {
    const expected = ed25519.sign(pocketDerivationMessage(ed25519.getPublicKey(exported.value)), exported.value)
    assert(
      Buffer.from(derived.value).equals(Buffer.from(expected)),
      'derivation seed is the pocket signature over the derivation message',
    )
  }

  // 4. Pre-sign policy.
  const [ring, registry] = allowed
  const good = v1Message(pocket, [ring])
  assert(checkPocketTransaction(good, pocket, allowed).ok, 'accepts a v1 ring transaction signed by the pocket alone')
  assert(checkPocketTransaction(v1Message(pocket, [registry]), pocket, allowed).ok, 'accepts a v1 registry transaction')
  const signed = await keys.signTransaction(vault, good, allowed, allow)
  assert(
    signed.ok && ed25519.verify(signed.value, good, ed25519.getPublicKey(exported.ok ? exported.value : rand(32))),
    'signs an accepted transaction with the pocket key',
  )
  assert(!(await keys.signTransaction(vault, good, allowed, deny)).ok, 'a denied prompt signs nothing')

  const systemProgram = '11111111111111111111111111111111'
  assert(
    !checkPocketTransaction(v1Message(pocket, [ring, systemProgram]), pocket, allowed).ok,
    'rejects an extra program outside the allowlist',
  )
  const otherPayer = ed25519.getPublicKey(rand(32))
  const { getAddressDecoder } = await import('@solana/kit')
  const otherAddress = getAddressDecoder().decode(otherPayer) as string
  assert(
    !checkPocketTransaction(v1Message(otherAddress, [ring]), pocket, allowed).ok,
    'rejects a transaction the pocket is not the signer of',
  )
  assert(
    !checkPocketTransaction(v1Message(pocket, [ring], otherAddress), pocket, allowed).ok,
    'rejects a second required signer',
  )

  // 5. Derivation-shaped and garbage input.
  const derivation = pocketDerivationMessage(ed25519.getPublicKey(rand(32)))
  const refused = await keys.signTransaction(vault, derivation, allowed, allow)
  assert(!refused.ok && refused.error.includes('derivation'), 'signTransaction refuses a derivation message')
  assert(
    !checkPocketTransaction(new TextEncoder().encode('TSPP/derive/v1'), pocket, allowed).ok,
    'rejects a bare derivation payload',
  )
  assert(!checkPocketTransaction(rand(40), pocket, allowed).ok, 'rejects random bytes')

  console.log(`\n  PRIVATE POCKET KEY TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}\n`)
  if (failed > 0) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
