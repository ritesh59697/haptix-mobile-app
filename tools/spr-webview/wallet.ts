/**
 * Private pocket wallet API inside the Privacy Rings WebView (docs/PRIVATE_SEND_PLAN.md, 4.1.1).
 *
 * The page holds only the derivation seed: it can sync, decrypt and build Ring transactions,
 * but every transaction needs the pocket's signature, which only the app can produce. For
 * each transaction the page asks the app to sign the message bytes; the app checks them
 * (`checkPocketTransaction`) and asks for biometrics before signing.
 *
 * Protocol, all JSON:
 *   app  -> page  window.__haptixWallet.call({ id, method, params })
 *   page -> app   { type: 'wallet-result', id, ok, value? , error? }
 *   page -> app   { type: 'wallet-sign', requestId, message }     message: base64
 *   app  -> page  window.__haptixWallet.signed({ requestId, signature?, error? })  signature: base64
 *
 * One call and one signing request at a time. Amounts are decimal strings of lamports.
 */
import {
  LocalKeys,
  SOL_MINT,
  Wallet,
  buildDepositTransaction,
  buildRegistrationTransaction,
  buildTransferTransaction,
  buildWithdrawalTransaction,
  createSprClient,
  getPrivateTransactions,
  syncWallet,
} from '@heliuslabs/spr'
import { SignedTeePolicy } from '@heliuslabs/spr/client'
import { address, getBase64EncodedWireTransaction, type Address, type Transaction } from '@solana/kit'

import { describeProbeError } from '../../utils/spr-probe'

type Post = (message: Record<string, unknown>) => void

interface InitParams {
  rpcUrl: string
  indexerUrl: string
  proverUrl: string
  network: 'devnet' | 'mainnet'
  owner: string
  derivationSeed: string
}

const b64 = {
  encode: (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)),
  decode: (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
}

export function installWallet(post: Post) {
  let state:
    | {
        client: Awaited<ReturnType<typeof createSprClient>>
        keys: LocalKeys
        wallet: Wallet
        owner: Address
      }
    | undefined
  let busy = false
  let pendingSign: { requestId: number; resolve: (sig: Uint8Array) => void; reject: (e: Error) => void } | undefined
  let nextSignId = 1

  const need = () => {
    if (!state) throw new Error('wallet is not initialized')
    return state
  }

  /** Asks the app to sign; resolves with the 64-byte signature or rejects with its refusal. */
  function requestSignature(message: Uint8Array): Promise<Uint8Array> {
    if (pendingSign) return Promise.reject(new Error('a signing request is already open'))
    const requestId = nextSignId++
    return new Promise((resolve, reject) => {
      pendingSign = { requestId, resolve, reject }
      post({ type: 'wallet-sign', requestId, message: b64.encode(message) })
    })
  }

  async function signAndSubmit(tx: Transaction): Promise<{ signature: string; slot: bigint }> {
    const s = need()
    const signers = Object.keys(tx.signatures)
    if (signers.length !== 1 || signers[0] !== s.owner) throw new Error('unexpected signer set')
    const signature = await requestSignature(Uint8Array.from(tx.messageBytes))
    const signed = { ...tx, signatures: { [s.owner]: signature } } as unknown as Transaction
    const sig = await s.client.solanaRpc
      .sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64' })
      .send()
    const slot = await s.client.confirmTransaction(sig)
    return { signature: sig, slot }
  }

  async function sync(requireSlot?: bigint) {
    const s = need()
    await syncWallet({
      client: s.client,
      wallet: s.wallet,
      keys: s.keys,
      ...(requireSlot === undefined ? {} : { config: { requireSlot } }),
    })
    return s.wallet.balance(SOL_MINT).amount.toString()
  }

  const methods: Record<string, (params: any) => Promise<unknown>> = {
    async init(p: InitParams) {
      const seed = b64.decode(p.derivationSeed)
      try {
        // The Helius key rides on the RPC URL. The indexer takes it as `apiKey`; the prover
        // reads it only from its own URL's query (see utils/spr-probe.ts).
        const apiKey = new URL(p.rpcUrl).searchParams.get('api-key') ?? undefined
        const proverUrl = new URL(p.proverUrl)
        if (apiKey && !proverUrl.searchParams.has('api-key')) proverUrl.searchParams.set('api-key', apiKey)
        const client = await createSprClient({
          solanaRpcUrl: p.rpcUrl,
          indexerUrl: p.indexerUrl,
          proverUrl: proverUrl.toString(),
          apiKey,
          proverTee: SignedTeePolicy.forNetwork(p.network),
        })
        const owner = address(p.owner)
        const keys = LocalKeys.fromDerivationSeed({ solanaPublicKey: owner, derivationSeed: seed }, client.proofService)
        state?.keys.destroy()
        state = { client, keys, wallet: new Wallet({ identity: keys.address() }), owner }
        return { owner: p.owner }
      } finally {
        seed.fill(0)
      }
    },

    async sync() {
      return { balance: await sync() }
    },

    /** SOL rows of the private history, newest first. Decrypted here; amounts never leave the device. */
    async history() {
      const balance = await sync()
      const rows = getPrivateTransactions(need().wallet)
        .filter((t) => t.asset === SOL_MINT)
        .map((t) => ({
          signature: t.id.signature,
          slot: t.id.slot.toString(),
          kind: t.kind,
          direction: t.direction,
          amount: t.amount.toString(),
        }))
        .sort((a, b) => (BigInt(b.slot) > BigInt(a.slot) ? 1 : BigInt(b.slot) < BigInt(a.slot) ? -1 : 0))
      return { balance, rows }
    },

    async register() {
      const s = need()
      const tx = await buildRegistrationTransaction({ client: s.client, owner: s.owner, address: s.keys.address() })
      if (!tx) return { registered: true, alreadyRegistered: true }
      const { signature } = await signAndSubmit(tx as Transaction)
      return { registered: true, signature }
    },

    async deposit(p: { amount: string }) {
      const s = need()
      await sync()
      const tx = await buildDepositTransaction({
        client: s.client,
        feePayer: s.owner,
        recipient: s.keys.address(),
        amount: BigInt(p.amount),
      })
      const { signature, slot } = await signAndSubmit(tx as Transaction)
      return { signature, balance: await sync(slot) }
    },

    async transfer(p: { recipient: string; amount: string }) {
      const s = need()
      await sync()
      const tx = await buildTransferTransaction({
        client: s.client,
        wallet: s.wallet,
        keys: s.keys,
        feePayer: s.owner,
        recipient: address(p.recipient),
        amount: BigInt(p.amount),
      })
      const { signature, slot } = await signAndSubmit(tx as Transaction)
      return { signature, balance: await sync(slot) }
    },

    async withdraw(p: { recipient: string; amount: string }) {
      const s = need()
      await sync()
      const tx = await buildWithdrawalTransaction({
        client: s.client,
        wallet: s.wallet,
        keys: s.keys,
        feePayer: s.owner,
        recipient: address(p.recipient),
        amount: BigInt(p.amount),
      })
      const { signature, slot } = await signAndSubmit(tx as Transaction)
      return { signature, balance: await sync(slot) }
    },

    async destroy() {
      state?.keys.destroy()
      state = undefined
      return {}
    },
  }

  return {
    async call(request: { id: number; method: string; params?: unknown }) {
      const respond = (ok: boolean, payload: Record<string, unknown>) =>
        post({ type: 'wallet-result', id: request.id, ok, ...payload })
      const method = methods[request.method]
      if (!method) return respond(false, { error: `unknown method ${request.method}` })
      if (busy) return respond(false, { error: 'another wallet call is in progress' })
      busy = true
      try {
        respond(true, { value: await method(request.params ?? {}) })
      } catch (err) {
        respond(false, { error: describeProbeError(err) })
      } finally {
        busy = false
      }
    },

    signed(response: { requestId: number; signature?: string; error?: string }) {
      const pending = pendingSign
      if (!pending || pending.requestId !== response.requestId) return
      pendingSign = undefined
      if (response.signature) pending.resolve(b64.decode(response.signature))
      else pending.reject(new Error(response.error ?? 'signing was refused'))
    },
  }
}
