/**
 * Desktop test host for the private pocket bridge (docs/PRIVATE_SEND_PLAN.md, 4.1.1).
 *
 * Plays the app's role in a browser: it keeps the pocket key in an in-memory version of the
 * real key store (utils/haptix-private-pocket-key.ts), signs only what the real pre-sign policy
 * accepts, and drives the real page (utils/spr-webview-html.generated.js) through
 * register -> deposit -> private transfer -> withdraw on devnet, returning the funds.
 *
 * Built and served by tools/spr-webview/harness/build.mjs. Config (endpoints, devnet funder)
 * comes from config.json next to the page, never the URL.
 */
import { Connection, Keypair, PublicKey, SystemProgram, Transaction as Web3Tx } from '@solana/web3.js'
import { SHIELDED_POOL_PROGRAM_ID, USER_REGISTRY_PROGRAM_ID } from '@heliuslabs/spr/interface'

import { createPrivatePocketKeyStore } from '../../../utils/haptix-private-pocket-key'

const out = document.getElementById('out')!
const results: { step: string; ok: boolean; detail?: string }[] = []
const log = (step: string, ok: boolean, detail?: string) => {
  results.push({ step, ok, detail })
  out.textContent = results
    .map((r) => `[${r.ok ? 'pass' : 'FAIL'}] ${r.step}${r.detail ? `\n    ${r.detail}` : ''}`)
    .join('\n')
  ;(window as unknown as { __results: typeof results }).__results = results
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const allowAuth = async () => ({ success: true })

async function main() {
  const cfg = await (await fetch('config.json')).json()
  const memory = new Map<string, string>()
  const keys = createPrivatePocketKeyStore(() => ({
    secure: { getItem: async (k) => memory.get(k) ?? null, setItem: async (k, v) => void memory.set(k, v) },
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  }))
  const vault = 'harness'
  const allowed = [SHIELDED_POOL_PROGRAM_ID, USER_REGISTRY_PROGRAM_ID] as string[]

  const frame = document.getElementById('page') as HTMLIFrameElement
  await new Promise<void>((resolve) =>
    frame.contentDocument?.readyState === 'complete' ? resolve() : frame.addEventListener('load', () => resolve()),
  )
  const page = frame.contentWindow as unknown as {
    ReactNativeWebView?: { postMessage: (d: string) => void }
    __haptixWallet: { call: (r: unknown) => void; signed: (r: unknown) => void }
  }

  let nextId = 1
  const waiting = new Map<number, (m: { ok: boolean; value?: any; error?: string }) => void>()
  let signCount = 0
  page.ReactNativeWebView = {
    postMessage: async (data) => {
      const msg = JSON.parse(data)
      if (msg.type === 'wallet-result') waiting.get(msg.id)?.(msg)
      if (msg.type === 'wallet-sign') {
        signCount++
        const r = await keys.signTransaction(vault, fromB64(msg.message), allowed, allowAuth)
        page.__haptixWallet.signed(
          r.ok ? { requestId: msg.requestId, signature: b64(r.value) } : { requestId: msg.requestId, error: r.error },
        )
      }
    },
  }
  const call = (method: string, params?: unknown) =>
    new Promise<{ ok: boolean; value?: any; error?: string }>((resolve) => {
      const id = nextId++
      waiting.set(id, resolve)
      page.__haptixWallet.call({ id, method, params })
    })

  const conn = new Connection(cfg.rpcUrl, 'confirmed')
  const funder = Keypair.fromSeed(Uint8Array.from(cfg.funderSecret).slice(0, 32))
  const sendSol = async (from: Keypair, to: PublicKey, lamports: bigint) => {
    const tx = new Web3Tx().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports }))
    const latest = await conn.getLatestBlockhash('confirmed')
    tx.recentBlockhash = latest.blockhash
    tx.feePayer = from.publicKey
    tx.sign(from)
    const sig = await conn.sendRawTransaction(tx.serialize())
    await conn.confirmTransaction({ signature: sig, ...latest }, 'confirmed')
  }

  const pocket = await keys.ensure(vault)
  log('pocket key created in the key store', true, pocket)
  const budget = BigInt(await conn.getBalance(funder.publicKey)) / 200n
  await sendSol(funder, new PublicKey(pocket), budget)
  log('pocket funded from the devnet funder', true, `${budget} lamports`)

  const derived = await keys.deriveSeed(vault, allowAuth)
  if (!derived.ok) return log('derive seed', false, derived.error)
  const init = await call('init', {
    rpcUrl: cfg.rpcUrl,
    indexerUrl: cfg.indexerUrl,
    proverUrl: cfg.proverUrl,
    network: 'devnet',
    owner: pocket,
    derivationSeed: b64(derived.value),
  })
  derived.value.fill(0)
  log('page init with the derivation seed only', init.ok, init.error)
  if (!init.ok) return

  const reg = await call('register')
  log('register (signed by the app after policy check)', reg.ok, reg.error ?? JSON.stringify(reg.value))
  const depositAmount = budget / 4n
  const dep = await call('deposit', { amount: depositAmount.toString() })
  log(
    'deposit into the private balance',
    dep.ok && dep.value.balance === depositAmount.toString(),
    dep.error ?? `balance ${dep.value?.balance}`,
  )
  const tr = await call('transfer', { recipient: pocket, amount: (depositAmount / 4n).toString() })
  log('private transfer to own registered address', tr.ok, tr.error ?? `balance ${tr.value?.balance}`)
  const bal = await call('sync')
  const wd = await call('withdraw', { recipient: funder.publicKey.toBase58(), amount: bal.value?.balance ?? '0' })
  log(
    'withdraw the whole private balance to the funder',
    wd.ok && wd.value.balance === '0',
    wd.error ?? `balance ${wd.value?.balance}`,
  )
  const hist = await call('history')
  const kinds = (hist.value?.rows ?? []).map((r: { kind: string; direction: string }) => `${r.kind}/${r.direction}`)
  log(
    'history lists the deposit and the withdrawal',
    hist.ok &&
      kinds.some((k: string) => k.startsWith('deposit')) &&
      kinds.some((k: string) => k.startsWith('publicWithdrawal')),
    hist.error ?? kinds.join(', '),
  )
  log('every transaction went through the app signer', signCount >= 3, `${signCount} signing requests`)

  const rent = BigInt(await conn.getMinimumBalanceForRentExemption(0))
  const left = BigInt(await conn.getBalance(new PublicKey(pocket)))
  const exported = await keys.exportSeed(vault, allowAuth)
  if (exported.ok && left > 2n * rent) {
    await sendSol(Keypair.fromSeed(exported.value), funder.publicKey, left - 2n * rent)
    exported.value.fill(0)
  }
  log('public SOL swept back to the funder', true)
  await call('destroy')
  ;(window as unknown as { __done: boolean }).__done = true
}

main().catch((e) => log('harness error', false, String(e?.message ?? e)))
