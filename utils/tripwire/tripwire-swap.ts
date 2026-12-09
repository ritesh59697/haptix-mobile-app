/**
 * Builds the one-tap trade a tripped Tripwire offers: a Jupiter route for the
 * exact amount, returned as an unsigned transaction for the user's wallet.
 *
 * Amounts come from the chain (the signer's live balance) and CoinGecko (USD to
 * token), never from fixed numbers. Slippage and priority fees are left to
 * Jupiter's dynamic settings.
 */
import { Connection, LAMPORTS_PER_SOL, PublicKey, VersionedTransaction } from '@solana/web3.js'
import { AccountLayout, NATIVE_MINT } from '@solana/spl-token'
import { TripwireConfig } from '@/constants/tripwire-config'
import { getCoin, getMeta } from './tripwire-api'
import type { Tripwire } from './tripwire-store'

let connection: Connection | null = null
export const tripwireConnection = () => (connection ??= new Connection(TripwireConfig.rpcUrl, 'confirmed'))

const NATIVE_DECIMALS = Math.round(Math.log10(LAMPORTS_PER_SOL))

export type Leg = { mint: string; decimals: number; symbol: string; priceUsd: number }

/** Resolve the relay's mint label to a real mint + decimals. */
export async function resolveLeg(coinId: string): Promise<Leg> {
  const [coin, meta] = await Promise.all([getCoin(coinId), getMeta()])
  if (!coin.mint) throw new Error(`${coin.symbol} has no Solana mint on CoinGecko`)
  if (coin.mint === meta.nativeMintLabel) {
    return { mint: NATIVE_MINT.toBase58(), decimals: NATIVE_DECIMALS, symbol: coin.symbol, priceUsd: coin.priceUsd }
  }
  if (coin.decimals == null) throw new Error(`CoinGecko lists no decimals for ${coin.symbol}`)
  return { mint: coin.mint, decimals: coin.decimals, symbol: coin.symbol, priceUsd: coin.priceUsd }
}

/** Raw (smallest-unit) balance of `mint` held by `owner`. */
export async function rawBalance(owner: string, mint: string): Promise<bigint> {
  const conn = tripwireConnection()
  const ownerKey = new PublicKey(owner)
  if (mint === NATIVE_MINT.toBase58()) {
    const lamports = BigInt(await conn.getBalance(ownerKey))
    // Keep enough SOL for this swap's own fees and rent: what the network says one
    // token account costs, plus Jupiter's worst-case setup accounts.
    const rent = BigInt(await conn.getMinimumBalanceForRentExemption(AccountLayout.span))
    const reserve = rent * 3n
    return lamports > reserve ? lamports - reserve : 0n
  }
  const res = await conn.getParsedTokenAccountsByOwner(ownerKey, { mint: new PublicKey(mint) })
  return res.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount as string), 0n)
}

export type Quote = {
  inLeg: Leg
  outLeg: Leg
  inAmountRaw: string
  outAmountRaw: string
  priceImpactPct: number
  routeLabels: string[]
  raw: unknown
}

export const toUi = (raw: string | bigint, decimals: number) => Number(BigInt(raw)) / 10 ** decimals

/** Work out the input amount for a tripwire's action and fetch a Jupiter quote. */
export async function quoteForTripwire(t: Tripwire, signer: string): Promise<Quote> {
  const meta = await getMeta()
  const [tokenLeg, quoteLeg] = await Promise.all([resolveLeg(t.coinId), resolveLeg(meta.quoteCoinId)])
  const [inLeg, outLeg] = t.action.side === 'sell' ? [tokenLeg, quoteLeg] : [quoteLeg, tokenLeg]

  let amount: bigint
  if (t.action.side === 'sell') {
    const bal = await rawBalance(signer, inLeg.mint)
    amount = (bal * BigInt(Math.round(t.action.percent))) / 100n
  } else {
    // USD -> quote-coin units at CoinGecko's live price for the quote coin.
    const units = t.action.usd / inLeg.priceUsd
    amount = BigInt(Math.floor(units * 10 ** inLeg.decimals))
    const bal = await rawBalance(signer, inLeg.mint)
    if (bal < amount)
      throw new Error(
        `Not enough ${inLeg.symbol}: this buy needs ${toUi(amount, inLeg.decimals)} and the wallet has ${toUi(bal, inLeg.decimals)}`,
      )
  }
  if (amount <= 0n)
    throw new Error(`The connected wallet holds no ${inLeg.symbol} to ${t.action.side === 'sell' ? 'sell' : 'spend'}`)

  const url =
    `${TripwireConfig.jupiterApiUrl}/quote?inputMint=${inLeg.mint}&outputMint=${outLeg.mint}` +
    `&amount=${amount.toString()}&restrictIntermediateTokens=true`
  const res = await fetch(url)
  const body = await res.json()
  if (!res.ok || !body.outAmount) throw new Error(body.error || `Jupiter quote failed (HTTP ${res.status})`)
  return {
    inLeg,
    outLeg,
    inAmountRaw: body.inAmount,
    outAmountRaw: body.outAmount,
    priceImpactPct: Number(body.priceImpactPct || 0) * 100,
    routeLabels: (body.routePlan || [])
      .map((r: { swapInfo?: { label?: string } }) => r.swapInfo?.label)
      .filter(Boolean),
    raw: body,
  }
}

export async function buildSwapTx(q: Quote, signer: string): Promise<VersionedTransaction> {
  const res = await fetch(`${TripwireConfig.jupiterApiUrl}/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: q.raw,
      userPublicKey: signer,
      dynamicComputeUnitLimit: true,
      dynamicSlippage: true,
      prioritizationFeeLamports: 'auto',
    }),
  })
  const body = await res.json()
  if (!res.ok || !body.swapTransaction) throw new Error(body.error || `Jupiter swap build failed (HTTP ${res.status})`)
  return VersionedTransaction.deserialize(Buffer.from(body.swapTransaction, 'base64'))
}

/**
 * Poll the signature until it is confirmed, fails, or `timeoutMs` passes. RPC hiccups (rate limits,
 * a lagging public node) are retried rather than fatal, and history search is on so a swap that
 * already landed is still found.
 */
export async function waitForConfirmation(sig: string, timeoutMs = TripwireConfig.requestTimeoutMs * 8) {
  const conn = tripwireConnection()
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const { value } = await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })
      const st = value[0]
      if (st?.err) throw new Error('The swap landed but failed on-chain')
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('The swap landed')) throw e
    }
    await new Promise((r) => setTimeout(r, TripwireConfig.confirmPollMs))
  }
  throw new Error('Not confirmed yet. Check the explorer link.')
}
