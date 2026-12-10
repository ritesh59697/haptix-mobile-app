/**
 * Tripwires live on the phone (AsyncStorage). The relay is stateless: each check
 * posts the armed list and gets back which ones fired.
 *
 * A tripwire fires once. It then stays "tripped" until the user trades or re-arms
 * it, so a price that hovers around the line does not buzz the phone every poll.
 */
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { TripwireConfig } from '@/constants/tripwire-config'
import { checkTripwires, CheckResult, TripwireKind } from './tripwire-api'

const STORAGE_KEY = 'haptix.tripwire.list.v1'

export type TripwireAction = { side: 'sell'; percent: number } | { side: 'buy'; usd: number }

export type Tripwire = {
  id: string
  coinId: string
  symbol: string
  name: string
  image: string
  mint: string
  decimals: number | null
  kind: TripwireKind
  threshold: number
  action: TripwireAction
  status: 'armed' | 'tripped'
  createdAt: number
  /** Live value when it was created, for the progress bar. */
  startValue: number | null
  lastValue: number | null
  lastPriceUsd: number | null
  lastCheckedAt: number | null
  trippedAt?: number
  trippedValue?: number
  /** Signature of the swap the user signed from this trip, if any. */
  tradeSig?: string
}

type Listener = (list: Tripwire[]) => void
const listeners = new Set<Listener>()

export async function loadTripwires(): Promise<Tripwire[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    return raw ? (JSON.parse(raw) as Tripwire[]) : []
  } catch {
    return []
  }
}

export async function saveTripwires(list: Tripwire[]) {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  listeners.forEach((l) => l(list))
}

export function subscribeTripwires(l: Listener) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export async function upsertTripwire(t: Tripwire) {
  const list = await loadTripwires()
  const i = list.findIndex((x) => x.id === t.id)
  if (i >= 0) list[i] = t
  else list.unshift(t)
  await saveTripwires(list)
}

export async function removeTripwire(id: string) {
  await saveTripwires((await loadTripwires()).filter((t) => t.id !== id))
}

export async function rearmTripwire(id: string) {
  const list = await loadTripwires()
  await saveTripwires(
    list.map((t) =>
      t.id === id
        ? { ...t, status: 'armed', trippedAt: undefined, trippedValue: undefined, startValue: t.lastValue }
        : t,
    ),
  )
}

export const newTripwireId = () => `tw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

// ------------------------------------------------------------ notifications

let channelReady = false
export async function ensureNotificationChannel() {
  if (channelReady || Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync(TripwireConfig.notificationChannelId, {
    name: 'Tripwire alerts',
    importance: Notifications.AndroidImportance.MAX,
    vibrationPattern: [...TripwireConfig.vibrationPatternMs],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  })
  channelReady = true
}

export async function requestNotificationPermission() {
  await ensureNotificationChannel()
  const current = await Notifications.getPermissionsAsync()
  if (current.granted) return true
  return (await Notifications.requestPermissionsAsync()).granted
}

export function describeTrip(t: Tripwire, value: number) {
  switch (t.kind) {
    case 'drop_pct_24h':
      return `${t.symbol} is down ${Math.abs(value).toFixed(1)}% in 24h (your line: ${t.threshold}%)`
    case 'price_below':
      return `${t.symbol} fell to ${fmtUsd(value)} (your line: ${fmtUsd(t.threshold)})`
    case 'price_above':
      return `${t.symbol} rose to ${fmtUsd(value)} (your line: ${fmtUsd(t.threshold)})`
    case 'liquidity_below':
      return `${t.symbol} liquidity dropped to ${fmtCompactUsd(value)} (your line: ${fmtCompactUsd(t.threshold)})`
  }
}

export function describeAction(a: TripwireAction, symbol: string) {
  return a.side === 'sell' ? `Exit ${a.percent}% of your ${symbol} to USDC` : `Buy ${fmtUsd(a.usd)} of ${symbol}`
}

async function notifyTrip(t: Tripwire, value: number) {
  await ensureNotificationChannel()
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `Tripwire: ${t.symbol}`,
      body: `${describeTrip(t, value)}. Tap to review: ${describeAction(t.action, t.symbol)}. Data by CoinGecko.`,
      data: { tripwireId: t.id },
    },
    // Android routes by the trigger's channel (content.channelId is ignored), so the
    // alert uses the Tripwire channel's max importance and vibration.
    trigger: Platform.OS === 'android' ? { channelId: TripwireConfig.notificationChannelId } : null,
  })
}

// ------------------------------------------------------------ the check

export type RunResult = { checked: number; newlyTripped: Tripwire[]; results: CheckResult[] }

/** Evaluate every armed tripwire once, persist live values, notify new trips. */
export async function runTripwireCheck(): Promise<RunResult> {
  const list = await loadTripwires()
  const armed = list.filter((t) => t.status === 'armed')
  if (armed.length === 0) return { checked: 0, newlyTripped: [], results: [] }
  const { results } = await checkTripwires(
    armed.map(({ id, coinId, mint, kind, threshold }) => ({ id, coinId, mint, kind, threshold })),
  )
  const byId = new Map(results.map((r) => [r.id, r]))
  const now = Date.now()
  const newlyTripped: Tripwire[] = []
  const next = list.map((t) => {
    const r = byId.get(t.id)
    if (!r) return t
    const updated: Tripwire = { ...t, lastValue: r.value, lastPriceUsd: r.priceUsd, lastCheckedAt: now }
    if (t.status === 'armed' && r.fired && r.value != null) {
      updated.status = 'tripped'
      updated.trippedAt = now
      updated.trippedValue = r.value
      newlyTripped.push(updated)
    }
    return updated
  })
  await saveTripwires(next)
  for (const t of newlyTripped) await notifyTrip(t, t.trippedValue as number)
  return { checked: armed.length, newlyTripped, results }
}

// ------------------------------------------------------------ formatting

export function fmtUsd(v: number) {
  if (!Number.isFinite(v)) return '—'
  if (Math.abs(v) >= 1) {
    return `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }
  // Sub-dollar tokens (BONK sits near $0.00001): keep 4 significant digits so moves stay visible.
  return `$${v.toLocaleString('en-US', { maximumSignificantDigits: 4 })}`
}

export function fmtCompactUsd(v: number) {
  if (!Number.isFinite(v)) return '—'
  const abs = Math.abs(v)
  const [div, suf] = abs >= 1e9 ? [1e9, 'B'] : abs >= 1e6 ? [1e6, 'M'] : abs >= 1e3 ? [1e3, 'K'] : [1, '']
  return `$${(v / div).toFixed(div === 1 ? 0 : 1)}${suf}`
}

export function fmtValue(kind: TripwireKind, v: number | null) {
  if (v == null) return '—'
  if (kind === 'drop_pct_24h') return `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
  if (kind === 'liquidity_below') return fmtCompactUsd(v)
  return fmtUsd(v)
}

export const KIND_LABEL: Record<TripwireKind, string> = {
  drop_pct_24h: '24h drop',
  price_below: 'Price below',
  price_above: 'Price above',
  liquidity_below: 'Liquidity below',
}
