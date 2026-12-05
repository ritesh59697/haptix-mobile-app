/**
 * Client for the relay's /tw/* routes. All CoinGecko data in Tripwire comes
 * through here; the app never calls CoinGecko directly and never holds a key.
 */
import { TripwireConfig } from '@/constants/tripwire-config'

export type Attribution = { text: string; url: string }

export type CoinHit = { id: string; symbol: string; name: string; thumb: string; marketCapRank: number | null }

export type Coin = {
  id: string
  symbol: string
  name: string
  image: string
  priceUsd: number
  change1hPct: number | null
  change24hPct: number | null
  change7dPct: number | null
  marketCapUsd: number | null
  volume24hUsd: number | null
  high24hUsd: number | null
  low24hUsd: number | null
  sparkline7d: number[]
  lastUpdated: string
  /** Solana mint, the relay's native label for SOL, or null when the coin is not on Solana. */
  mint: string | null
  decimals: number | null
  coingeckoUrl: string
}

export type SafetyCheck = { id: string; label: string; pass: boolean; detail: string; severity: 'warn' | 'block' }

export type Safety = {
  mint: string
  symbol?: string
  gtVerified: boolean | null
  liquidityUsd: number
  pools: {
    address: string
    name: string
    reserveUsd: number
    createdAt: string
    change24hPct: number
    volume24hUsd: number
  }[]
  verdict: 'ok' | 'caution' | 'danger'
  checks: SafetyCheck[]
  checkedAt: string
}

export type TripwireKind = 'price_below' | 'price_above' | 'drop_pct_24h' | 'liquidity_below'

export type CheckResult = {
  id: string
  coinId: string
  kind: TripwireKind
  threshold: number
  value: number | null
  priceUsd: number | null
  fired: boolean
}

export type Meta = {
  attribution: Attribution
  keyed: boolean
  network: string
  vsCurrency: string
  quoteCoinId: string
  nativeMintLabel: string
}

export class RelayError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TripwireConfig.requestTimeoutMs)
  try {
    const res = await fetch(`${TripwireConfig.relayUrl}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new RelayError(res.status, body.error || `Relay answered HTTP ${res.status}`)
    return body as T
  } catch (e) {
    if (e instanceof RelayError) throw e
    throw new RelayError(0, ctrl.signal.aborted ? 'The relay took too long to answer' : 'Could not reach the relay')
  } finally {
    clearTimeout(timer)
  }
}

let metaPromise: Promise<Meta> | null = null
export const getMeta = () => {
  metaPromise ??= call<Meta>('/tw/meta').catch((e) => {
    metaPromise = null
    throw e
  })
  return metaPromise
}

export const searchCoins = (q: string) =>
  call<{ coins: CoinHit[] }>(`/tw/search?q=${encodeURIComponent(q)}`).then((r) => r.coins)
export const getCoin = (id: string) => call<{ coin: Coin }>(`/tw/coin?id=${encodeURIComponent(id)}`).then((r) => r.coin)
export const getChart = (id: string, days: number) =>
  call<{ prices: [number, number][] }>(`/tw/chart?id=${encodeURIComponent(id)}&days=${days}`).then((r) => r.prices)
export const getSafety = (mint: string) =>
  call<{ safety: Safety }>(`/tw/safety?mint=${encodeURIComponent(mint)}`).then((r) => r.safety)
export const checkTripwires = (
  tripwires: { id: string; coinId: string; mint?: string | null; kind: TripwireKind; threshold: number }[],
) =>
  call<{ results: CheckResult[]; checkedAt: string }>('/tw/check', {
    method: 'POST',
    body: JSON.stringify({ tripwires }),
  })
