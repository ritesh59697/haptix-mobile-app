/**
 * Phase 1 design check (docs/PRIVATE_SEND_PLAN.md, section 4.1): can the WebView hold only the
 * derivation seed while the app keeps the ed25519 key?
 *
 * 1. `LocalKeys.fromDerivationSeed` (seed = owner's signature over `ed25519DerivationMessage`)
 *    yields the same shielded address as `ShieldedKeypair.fromKeypair`.
 * 2. A transfer or withdrawal built with a fee payer other than the owner still requires the
 *    owner's signature, so the derivation seed alone cannot spend.
 * 3. For each Ring transaction, which programs, signers and accounts the app can see before
 *    signing (the app cannot run the SDK, so this is what its pre-sign check can rely on).
 *
 * Runs on devnet with a small budget from the dev funder and returns the funds at the end.
 * Same .env as tools/spr-probe-node.ts. Never prints seeds or keys.
 *
 * Run:  npx -y tsx tools/spr-checks/split-keys-check.mts
 */
import { join } from 'node:path'
import { ed25519 } from '@noble/curves/ed25519'
import { Connection, Keypair, PublicKey, SystemProgram, Transaction as Web3Tx } from '@solana/web3.js'
import {
  getAddressDecoder,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  type Transaction,
} from '@solana/kit'
import {
  LocalKeys,
  SOL_MINT,
  ShieldedKeypair,
  SigningKey,
  Wallet,
  buildDepositTransaction,
  buildRegistrationTransaction,
  buildTransferTransaction,
  buildWithdrawalTransaction,
  createSprClient,
  syncWallet,
} from '@heliuslabs/spr'
import { SignedTeePolicy } from '@heliuslabs/spr/client'
import { bytes32, ed25519DerivationMessage } from '@heliuslabs/spr/keypair'

process.loadEnvFile(join(import.meta.dirname, '..', '..', '.env'))
const env = (n: string) => {
  const v = process.env[n]?.trim()
  if (!v) throw new Error(`${n} is not set`)
  return v
}

let passed = 0
let failed = 0
const check = (ok: boolean, name: string, detail?: string) => {
  ok ? passed++ : failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${name}${detail ? `\n        ${detail}` : ''}`)
}

async function main() {
  const rpcUrl = env('EXPO_PUBLIC_HAPTIX_DEVNET_RPC_URL')
  const apiKey = new URL(rpcUrl).searchParams.get('api-key') ?? undefined
  const prover = new URL(env('EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL'))
  if (apiKey) prover.searchParams.set('api-key', apiKey)
  const client = await createSprClient({
    solanaRpcUrl: rpcUrl,
    indexerUrl: env('EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL'),
    proverUrl: prover.toString(),
    apiKey,
    proverTee: SignedTeePolicy.forNetwork('devnet'),
  })
  const conn = new Connection(rpcUrl, 'confirmed')
  const funder = Keypair.fromSeed(
    Uint8Array.from(JSON.parse(env('EXPO_PUBLIC_HAPTIX_FUNDER_KEY')) as number[]).slice(0, 32),
  )
  const addr = (pk: Uint8Array) => getAddressDecoder().decode(pk)

  const mk = () => {
    const seed = crypto.getRandomValues(new Uint8Array(32))
    const pub = ed25519.getPublicKey(seed)
    return { seed, pub, address: addr(pub), web3: Keypair.fromSeed(seed) }
  }
  const owner = mk()
  const payer = mk() // a fee payer that is not the owner
  const other = mk() // a registered recipient

  // 1. Address equivalence.
  const full = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(bytes32(owner.seed.slice())))
  const derivationSeed = ed25519.sign(ed25519DerivationMessage(owner.pub), owner.seed)
  const split = LocalKeys.fromDerivationSeed({ solanaPublicKey: owner.address, derivationSeed }, client.proofService)
  const same = Buffer.from(full.shieldedAddress().toBytes()).equals(Buffer.from(split.address().toBytes()))
  check(same, 'fromDerivationSeed gives the same shielded address as fromKeypair')
  const otherKp = ShieldedKeypair.fromKeypair(SigningKey.fromEd25519Bytes(bytes32(other.seed.slice())))

  // Fund owner, payer, other.
  const balance = BigInt(await conn.getBalance(funder.publicKey))
  const budget = balance / 200n
  const send = async (from: Keypair, to: PublicKey, lamports: bigint) => {
    const tx = new Web3Tx().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports }))
    const latest = await conn.getLatestBlockhash('confirmed')
    tx.recentBlockhash = latest.blockhash
    tx.feePayer = from.publicKey
    tx.sign(from)
    const sig = await conn.sendRawTransaction(tx.serialize())
    await conn.confirmTransaction({ signature: sig, ...latest }, 'confirmed')
  }
  await send(funder, owner.web3.publicKey, budget / 2n)
  await send(funder, payer.web3.publicKey, budget / 4n)
  await send(funder, other.web3.publicKey, budget / 4n)

  const signWith = (tx: Transaction, seeds: Map<string, Uint8Array>) => {
    const signatures = { ...tx.signatures } as Record<string, Uint8Array | null>
    for (const a of Object.keys(signatures)) {
      const s = seeds.get(a)
      if (!s) throw new Error(`no key for required signer ${a}`)
      signatures[a] = ed25519.sign(Uint8Array.from(tx.messageBytes), s)
    }
    return { ...tx, signatures } as unknown as Transaction
  }
  const seeds = new Map([
    [owner.address as string, owner.seed],
    [payer.address as string, payer.seed],
    [other.address as string, other.seed],
  ])
  const submit = async (tx: Transaction) => {
    const sig = await client.solanaRpc
      .sendTransaction(getBase64EncodedWireTransaction(signWith(tx, seeds)), { encoding: 'base64' })
      .send()
    return client.confirmTransaction(sig)
  }
  const describe = (label: string, tx: Transaction) => {
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
    const keys = msg.staticAccounts
    const signers = Object.keys(tx.signatures)
    // v1 messages (the SDK's 4096-byte format) list instructions as headers + payloads.
    const m = msg as unknown as {
      instructions?: { programAddressIndex: number }[]
      instructionHeaders?: { programAccountIndex?: number; programAddressIndex?: number }[]
      addressTableLookups?: unknown[]
      version: unknown
    }
    const idx = (m.instructions ?? m.instructionHeaders ?? []).map(
      (i) =>
        (i as { programAddressIndex?: number; programAccountIndex?: number }).programAddressIndex ??
        (i as { programAccountIndex?: number }).programAccountIndex ??
        -1,
    )
    const programs = [...new Set(idx.map((i) => keys[i]))]
    const who = (a: string) =>
      a === owner.address ? 'OWNER' : a === payer.address ? 'PAYER' : a === other.address ? 'RECIPIENT' : a
    console.log(
      `  ${label}: signers=[${signers.map(who).join(', ')}] programs=[${programs.join(', ')}] ` +
        `recipientVisible=${keys.includes(other.address)} version=${String(m.version)} lookupTables=${m.addressTableLookups?.length ?? 0}`,
    )
    return signers
  }

  // Register owner and other (each signs its own).
  for (const [who, kp] of [
    [owner, full],
    [other, otherKp],
  ] as const) {
    const reg = await buildRegistrationTransaction({ client, owner: who.address, address: kp.shieldedAddress() })
    if (reg) {
      describe(`register ${who === owner ? 'owner' : 'recipient'}`, reg as Transaction)
      await submit(reg as Transaction)
    }
  }

  // Deposit into owner with the split keys' wallet.
  const wallet = new Wallet({ identity: split.address() })
  await syncWallet({ client, wallet, keys: split })
  const dep = await buildDepositTransaction({
    client,
    feePayer: owner.address,
    recipient: split.address(),
    amount: budget / 4n,
  })
  describe('deposit', dep as Transaction)
  const depSlot = await submit(dep as Transaction)
  await syncWallet({ client, wallet, keys: split, config: { requireSlot: depSlot } })
  check(wallet.balance(SOL_MINT).amount === budget / 4n, 'split keys decrypt the deposited balance')

  // 2. Transfer and withdrawal with a non-owner fee payer.
  const tr = await buildTransferTransaction({
    client,
    wallet,
    keys: split,
    feePayer: payer.address,
    recipient: other.address,
    amount: budget / 16n,
  })
  const trSigners = describe('private transfer (payer != owner)', tr as Transaction)
  check(trSigners.includes(owner.address), 'transfer still requires the OWNER signature', `signers: ${trSigners}`)
  const trSlot = await submit(tr as Transaction)
  check(trSlot !== undefined, 'transfer built from split keys lands on devnet')
  await syncWallet({ client, wallet, keys: split, config: { requireSlot: trSlot } })

  const left = wallet.balance(SOL_MINT).amount
  const wd = await buildWithdrawalTransaction({
    client,
    wallet,
    keys: split,
    feePayer: payer.address,
    recipient: addr(funder.publicKey.toBytes()),
    amount: left,
  })
  const wdSigners = describe('withdraw (payer != owner)', wd as Transaction)
  check(wdSigners.includes(owner.address), 'withdrawal still requires the OWNER signature', `signers: ${wdSigners}`)
  await submit(wd as Transaction)

  // Return the recipient's private balance and sweep public SOL.
  const otherKeys = LocalKeys.fromKeypair(otherKp, client.proofService)
  const otherWallet = new Wallet({ identity: otherKp.shieldedAddress() })
  await syncWallet({ client, wallet: otherWallet, keys: otherKeys, config: { requireSlot: trSlot } })
  const got = otherWallet.balance(SOL_MINT).amount
  if (got > 0n) {
    await submit(
      (await buildWithdrawalTransaction({
        client,
        wallet: otherWallet,
        keys: otherKeys,
        feePayer: other.address,
        recipient: addr(funder.publicKey.toBytes()),
        amount: got,
      })) as Transaction,
    )
  }
  const rent = BigInt(await conn.getMinimumBalanceForRentExemption(0))
  for (const k of [owner, payer, other]) {
    const b = BigInt(await conn.getBalance(k.web3.publicKey))
    if (b > 2n * rent) await send(k.web3, funder.publicKey, b - 2n * rent).catch(() => {})
  }
  for (const k of [owner, payer, other]) k.seed.fill(0)
  console.log(`\n  SPLIT KEYS TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}\n`)
  process.exit(failed ? 1 : 0)
}

main().catch((e) => {
  console.error(String(e?.code ?? ''), String(e?.message ?? e).replace(/api-key=[^&\s"]+/g, 'api-key=REDACTED'))
  process.exit(1)
})
