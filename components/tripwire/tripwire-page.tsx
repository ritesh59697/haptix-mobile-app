/**
 * Tripwire: price and liquidity tripwires on CoinGecko data, with a one-tap exit
 * the user signs in their own wallet over Mobile Wallet Adapter.
 *
 * Built for the CoinGecko × Superteam "Long Tail" hackathon (Dec 2026). Rendered as
 * the Tripwire tab of the wallet dock; it shares nothing with the passkey vault.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  AppState,
  Image,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native'
import * as Haptics from 'expo-haptics'
import * as Notifications from 'expo-notifications'
import { NATIVE_MINT } from '@solana/spl-token'
import { useAppTheme } from '@/components/theme/theme-context'
import { radius, space, typeScale, ThemeTokens } from '@/theme/tokens'
import { TripwireConfig, explorerTx } from '@/constants/tripwire-config'
import { CoinGeckoAttribution, TripwireChart } from './tripwire-chart'
import {
  Attribution,
  Coin,
  CoinHit,
  Safety,
  TripwireKind,
  getChart,
  getCoin,
  getMeta,
  getSafety,
  searchCoins,
} from '@/utils/tripwire/tripwire-api'
import {
  KIND_LABEL,
  Tripwire,
  TripwireAction,
  describeAction,
  describeTrip,
  fmtCompactUsd,
  fmtUsd,
  fmtValue,
  loadTripwires,
  newTripwireId,
  rearmTripwire,
  removeTripwire,
  requestNotificationPermission,
  runTripwireCheck,
  subscribeTripwires,
  upsertTripwire,
} from '@/utils/tripwire/tripwire-store'
import { syncBackgroundTask } from '@/utils/tripwire/tripwire-background'
import {
  SignerSession,
  connectSigner,
  disconnectSigner,
  isMwaClientAvailable,
  loadSigner,
  signAndSend,
} from '@/utils/tripwire/tripwire-mwa'
import { Quote, buildSwapTx, quoteForTripwire, toUi, waitForConfirmation } from '@/utils/tripwire/tripwire-swap'

const MONO = 'SpaceMono'
const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Mint to run the on-chain safety check against (SOL maps to its wrapped mint). */
const safetyMint = (mint: string, nativeLabel: string | undefined) =>
  mint === nativeLabel ? NATIVE_MINT.toBase58() : mint

export function TripwirePage() {
  const { theme } = useAppTheme()
  const s = useMemo(() => makeStyles(theme), [theme])
  const [list, setList] = useState<Tripwire[]>([])
  const [attribution, setAttribution] = useState<Attribution | null>(null)
  const [nativeLabel, setNativeLabel] = useState<string>()
  const [signer, setSigner] = useState<SignerSession | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [lastCheck, setLastCheck] = useState<number | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [tradeId, setTradeId] = useState<string | null>(null)
  const [signerError, setSignerError] = useState<string | null>(null)

  useEffect(() => {
    loadTripwires().then(setList)
    loadSigner().then(setSigner)
    getMeta()
      .then((m) => {
        setAttribution(m.attribution)
        setNativeLabel(m.nativeMintLabel)
      })
      .catch(() => undefined)
    return subscribeTripwires(setList)
  }, [])

  useEffect(() => {
    syncBackgroundTask()
  }, [list])

  const check = useCallback(async () => {
    setChecking(true)
    try {
      const r = await runTripwireCheck()
      if (r.newlyTripped.length) Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)
      setCheckError(null)
      setLastCheck(Date.now())
    } catch (e) {
      setCheckError(errText(e))
    } finally {
      setChecking(false)
    }
  }, [])

  // Poll while the tab is open and the app is in front.
  useEffect(() => {
    check()
    const id = setInterval(() => {
      if (AppState.currentState === 'active') check()
    }, TripwireConfig.foregroundPollSeconds * 1000)
    return () => clearInterval(id)
  }, [check])

  // A tapped notification opens the trade for that tripwire.
  const lastResponse = Notifications.useLastNotificationResponse()
  const handledResponse = useRef<string | null>(null)
  useEffect(() => {
    const id = lastResponse?.notification.request.content.data?.tripwireId
    const key = lastResponse?.notification.request.identifier
    if (typeof id === 'string' && key && handledResponse.current !== key) {
      handledResponse.current = key
      setTradeId(id)
    }
  }, [lastResponse])

  const onConnect = async () => {
    setSignerError(null)
    try {
      setSigner(await connectSigner())
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } catch (e) {
      setSignerError(errText(e))
    }
  }

  const tripped = list.filter((t) => t.status === 'tripped')
  const armed = list.filter((t) => t.status === 'armed')
  const tradeFor = list.find((t) => t.id === tradeId) || null

  return (
    <View>
      <View style={s.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>Tripwire</Text>
          <Text style={s.lede}>A stop-loss that can&apos;t trade without you.</Text>
        </View>
        <TouchableOpacity style={s.pillPrimary} onPress={() => setAddOpen(true)} accessibilityRole="button">
          <Text style={s.pillPrimaryText}>New</Text>
        </TouchableOpacity>
      </View>

      {/* Signer */}
      <View style={s.card}>
        <Text style={s.label}>SIGNS YOUR EXITS</Text>
        {signer ? (
          <View style={s.rowBetween}>
            <Text style={s.mono}>
              {signer.label ? `${signer.label} · ` : ''}
              {short(signer.address)}
            </Text>
            <TouchableOpacity
              onPress={async () => {
                await disconnectSigner()
                setSigner(null)
              }}
            >
              <Text style={s.link}>Disconnect</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <Text style={s.body}>
              Connect your mainnet wallet (Seed Vault on Seeker, or any Mobile Wallet Adapter wallet). Tripwire only
              prepares the trade; your wallet asks you to approve every swap.
            </Text>
            <TouchableOpacity
              style={[
                s.pillPrimary,
                { alignSelf: 'flex-start', marginTop: space.md },
                !isMwaClientAvailable() && s.disabled,
              ]}
              disabled={!isMwaClientAvailable()}
              onPress={onConnect}
            >
              <Text style={s.pillPrimaryText}>
                {isMwaClientAvailable() ? 'Connect wallet' : 'Needs the Android app'}
              </Text>
            </TouchableOpacity>
          </>
        )}
        {signerError ? <Text style={s.errorText}>{signerError}</Text> : null}
      </View>

      {/* Status line */}
      <View style={[s.rowBetween, { marginBottom: space.sm }]}>
        <Text style={s.caption}>
          {checking
            ? 'Checking CoinGecko…'
            : lastCheck
              ? `Checked ${new Date(lastCheck).toLocaleTimeString()}`
              : 'Not checked yet'}
          {` · every ${TripwireConfig.foregroundPollSeconds}s open, ~${TripwireConfig.backgroundIntervalMinutes}m in background`}
        </Text>
        {checking ? <ActivityIndicator size="small" color={theme.textMuted} /> : null}
      </View>
      {checkError ? (
        <Text style={[s.errorText, { marginBottom: space.md }]}>Live check failed: {checkError}</Text>
      ) : null}

      {tripped.map((t) => (
        <TouchableOpacity
          key={t.id}
          style={[s.card, s.trippedCard]}
          onPress={() => setTradeId(t.id)}
          activeOpacity={0.85}
        >
          <View style={s.rowBetween}>
            <View style={[s.chip, { backgroundColor: theme.roseBg, borderColor: theme.roseBorder }]}>
              <Text style={[s.chipText, { color: theme.roseText }]}>{t.tradeSig ? 'EXITED' : 'TRIPPED'}</Text>
            </View>
            <Text style={s.caption}>{t.trippedAt ? new Date(t.trippedAt).toLocaleString() : ''}</Text>
          </View>
          <View style={[s.row, { marginTop: space.md }]}>
            {t.image ? <Image source={{ uri: t.image }} style={s.tokenImg} /> : null}
            <Text style={[s.bodyStrong, { flex: 1 }]}>{describeTrip(t, t.trippedValue ?? 0)}</Text>
          </View>
          <Text style={[s.body, { marginTop: space.sm }]}>
            {t.tradeSig
              ? 'Swap signed. Tap for the receipt.'
              : `Ready: ${describeAction(t.action, t.symbol)}. Tap to review and sign.`}
          </Text>
        </TouchableOpacity>
      ))}

      {armed.map((t) => (
        <ArmedRow key={t.id} t={t} s={s} theme={theme} onOpen={() => setTradeId(t.id)} />
      ))}

      {list.length === 0 ? (
        <View style={[s.card, { alignItems: 'flex-start' }]}>
          <Text style={s.bodyStrong}>No tripwires yet</Text>
          <Text style={[s.body, { marginTop: space.xs }]}>
            Pick a token, draw a line on its CoinGecko price, 24h drop or pool liquidity, and choose the exit. When the
            line breaks your phone buzzes with the swap ready to sign.
          </Text>
          <TouchableOpacity style={[s.pillGhost, { marginTop: space.md }]} onPress={() => setAddOpen(true)}>
            <Text style={s.pillGhostText}>Set your first tripwire</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View style={{ marginTop: space.md }}>
        <CoinGeckoAttribution attribution={attribution} />
      </View>

      <AddTripwireSheet
        visible={addOpen}
        onClose={() => setAddOpen(false)}
        attribution={attribution}
        nativeLabel={nativeLabel}
        onArmed={async () => {
          setAddOpen(false)
          await check()
        }}
      />
      <TradeSheet
        t={tradeFor}
        onClose={() => setTradeId(null)}
        attribution={attribution}
        nativeLabel={nativeLabel}
        signer={signer}
        onConnect={onConnect}
      />
    </View>
  )
}

// ---------------------------------------------------------------- armed row

function ArmedRow({ t, s, theme, onOpen }: { t: Tripwire; s: Styles; theme: ThemeTokens; onOpen: () => void }) {
  // Progress from where the price was when armed to the wire.
  let progress: number | null = null
  if (t.lastValue != null && t.startValue != null) {
    const span = t.startValue - t.threshold
    const kindSign = t.kind === 'price_above' ? -1 : 1
    if (t.kind === 'drop_pct_24h') progress = Math.min(1, Math.max(0, -t.lastValue / Math.abs(t.threshold)))
    else if (span !== 0)
      progress = Math.min(1, Math.max(0, (kindSign * (t.startValue - t.lastValue)) / (kindSign * span)))
  }
  return (
    <TouchableOpacity style={s.card} onPress={onOpen} activeOpacity={0.85}>
      <View style={s.rowBetween}>
        <View style={s.row}>
          {t.image ? <Image source={{ uri: t.image }} style={s.tokenImg} /> : null}
          <View>
            <Text style={s.bodyStrong}>{t.symbol}</Text>
            <Text style={s.caption}>
              {KIND_LABEL[t.kind]} {fmtValue(t.kind, t.kind === 'drop_pct_24h' ? -Math.abs(t.threshold) : t.threshold)}
            </Text>
          </View>
        </View>
        <View style={{ alignItems: 'flex-end' }}>
          <Text style={s.mono}>{fmtValue(t.kind, t.lastValue)}</Text>
          <Text style={s.caption}>now</Text>
        </View>
      </View>
      {progress != null ? (
        <View style={s.track}>
          <View
            style={[
              s.trackFill,
              { width: `${Math.round(progress * 100)}%`, backgroundColor: progress > 0.8 ? theme.amber : theme.accent },
            ]}
          />
        </View>
      ) : null}
      <Text style={[s.caption, { marginTop: space.sm }]}>Then: {describeAction(t.action, t.symbol)}</Text>
    </TouchableOpacity>
  )
}

// ---------------------------------------------------------------- add sheet

const KINDS: TripwireKind[] = ['drop_pct_24h', 'price_below', 'price_above', 'liquidity_below']

function AddTripwireSheet({
  visible,
  onClose,
  attribution,
  nativeLabel,
  onArmed,
}: {
  visible: boolean
  onClose: () => void
  attribution: Attribution | null
  nativeLabel?: string
  onArmed: () => void
}) {
  const { theme } = useAppTheme()
  const s = useMemo(() => makeStyles(theme), [theme])
  const { width } = useWindowDimensions()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<CoinHit[]>([])
  const [coin, setCoin] = useState<Coin | null>(null)
  const [liquidity, setLiquidity] = useState<number | null>(null)
  const [kind, setKind] = useState<TripwireKind>('drop_pct_24h')
  const [threshold, setThreshold] = useState('')
  const [action, setAction] = useState<TripwireAction>({ side: 'sell', percent: TripwireConfig.sellPercentPresets[1] })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!visible) {
      setQ('')
      setHits([])
      setCoin(null)
      setErr(null)
    }
  }, [visible])

  useEffect(() => {
    if (q.trim().length < 2 || coin) return
    const id = setTimeout(() => {
      searchCoins(q.trim())
        .then(setHits)
        .catch((e) => setErr(errText(e)))
    }, 350)
    return () => clearTimeout(id)
  }, [q, coin])

  // Suggest a line from live data so the default is never a made-up number.
  const suggest = useCallback((k: TripwireKind, c: Coin, liq: number | null) => {
    const move = Math.abs(c.change24hPct ?? 0)
    switch (k) {
      case 'drop_pct_24h':
        return String(Math.max(1, Math.round(move)))
      case 'price_below':
        return String(c.low24hUsd ?? c.priceUsd)
      case 'price_above':
        return String(c.high24hUsd ?? c.priceUsd)
      case 'liquidity_below':
        return liq != null ? String(Math.round(liq * (1 - Math.max(move, 1) / 100))) : ''
    }
  }, [])

  const pick = async (id: string) => {
    setBusy(true)
    setErr(null)
    try {
      const c = await getCoin(id)
      if (!c.mint) throw new Error(`${c.symbol} is not on Solana, so there is nothing to swap. Pick a Solana token.`)
      setCoin(c)
      setHits([])
      const liq = await getSafety(safetyMint(c.mint, nativeLabel))
        .then((x) => x.liquidityUsd)
        .catch(() => null)
      setLiquidity(liq)
      setThreshold(suggest(kind, c, liq))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const arm = async () => {
    if (!coin || !coin.mint) return
    const value = Number(threshold)
    if (!Number.isFinite(value) || value <= 0) {
      setErr('Enter a positive number for the line')
      return
    }
    const granted = await requestNotificationPermission()
    const startValue =
      kind === 'drop_pct_24h' ? (coin.change24hPct ?? null) : kind === 'liquidity_below' ? liquidity : coin.priceUsd
    await upsertTripwire({
      id: newTripwireId(),
      coinId: coin.id,
      symbol: coin.symbol,
      name: coin.name,
      image: coin.image,
      mint: kind === 'liquidity_below' ? safetyMint(coin.mint, nativeLabel) : coin.mint,
      decimals: coin.decimals,
      kind,
      threshold: value,
      action,
      status: 'armed',
      createdAt: Date.now(),
      startValue,
      lastValue: startValue,
      lastPriceUsd: coin.priceUsd,
      lastCheckedAt: null,
    })
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    if (!granted) setErr('Armed, but notifications are off: you will only see trips with the app open.')
    onArmed()
  }

  const chartW = width - space.xl * 2 - space.lg * 2
  const wire = coin && (kind === 'price_below' || kind === 'price_above') ? Number(threshold) || null : null

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.scrim}>
        <View style={s.sheet}>
          <View style={s.rowBetween}>
            <Text style={s.sheetTitle}>New tripwire</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={s.link}>Close</Text>
            </TouchableOpacity>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: space.xxxl }}>
            {!coin ? (
              <>
                <TextInput
                  value={q}
                  onChangeText={setQ}
                  placeholder="Search a token (SKR, JUP, BONK…)"
                  placeholderTextColor={theme.textMuted}
                  style={s.input}
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                {busy ? <ActivityIndicator style={{ marginTop: space.lg }} color={theme.textMuted} /> : null}
                {hits.map((h) => (
                  <TouchableOpacity key={h.id} style={s.hitRow} onPress={() => pick(h.id)}>
                    {h.thumb ? <Image source={{ uri: h.thumb }} style={s.tokenImg} /> : null}
                    <Text style={[s.bodyStrong, { flex: 1 }]}>
                      {h.name} <Text style={s.caption}>{h.symbol}</Text>
                    </Text>
                    {h.marketCapRank ? <Text style={s.caption}>#{h.marketCapRank}</Text> : null}
                  </TouchableOpacity>
                ))}
              </>
            ) : (
              <>
                <View style={[s.rowBetween, { marginTop: space.md }]}>
                  <View style={s.row}>
                    <Image source={{ uri: coin.image }} style={s.tokenImg} />
                    <Text style={s.bodyStrong}>
                      {coin.name} <Text style={s.caption}>{coin.symbol}</Text>
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => setCoin(null)}>
                    <Text style={s.link}>Change</Text>
                  </TouchableOpacity>
                </View>
                <View style={[s.row, { marginTop: space.sm, gap: space.lg }]}>
                  <Text style={s.monoLg}>{fmtUsd(coin.priceUsd)}</Text>
                  <Text style={[s.mono, { color: (coin.change24hPct ?? 0) >= 0 ? theme.emeraldText : theme.roseText }]}>
                    {fmtValue('drop_pct_24h', coin.change24hPct)} 24h
                  </Text>
                </View>
                <View style={{ marginTop: space.md }}>
                  <TripwireChart
                    points={coin.sparkline7d}
                    width={chartW}
                    height={120}
                    wire={wire}
                    wireLabel={wire ? fmtUsd(wire) : undefined}
                  />
                  <Text style={[s.caption, { marginTop: space.xs }]}>
                    7 days · liquidity {liquidity != null ? fmtCompactUsd(liquidity) : '—'}
                  </Text>
                </View>

                <Text style={[s.label, { marginTop: space.lg }]}>TRIP WHEN</Text>
                <View style={s.chipRow}>
                  {KINDS.map((k) => (
                    <Chip
                      key={k}
                      s={s}
                      active={kind === k}
                      label={KIND_LABEL[k]}
                      onPress={() => {
                        setKind(k)
                        setThreshold(suggest(k, coin, liquidity))
                      }}
                    />
                  ))}
                </View>
                <View style={[s.row, { marginTop: space.sm }]}>
                  <Text style={s.mono}>{kind === 'drop_pct_24h' ? '−' : '$'}</Text>
                  <TextInput
                    value={threshold}
                    onChangeText={setThreshold}
                    keyboardType="decimal-pad"
                    style={[s.input, { flex: 1, marginLeft: space.sm, marginTop: 0 }]}
                  />
                  {kind === 'drop_pct_24h' ? <Text style={[s.mono, { marginLeft: space.sm }]}>%</Text> : null}
                </View>
                <Text style={[s.caption, { marginTop: space.xs }]}>
                  Suggested from today&apos;s CoinGecko range. Edit freely.
                </Text>

                <Text style={[s.label, { marginTop: space.lg }]}>THEN OFFER</Text>
                <View style={s.chipRow}>
                  {TripwireConfig.sellPercentPresets.map((p) => (
                    <Chip
                      key={`s${p}`}
                      s={s}
                      active={action.side === 'sell' && action.percent === p}
                      label={`Exit ${p}%`}
                      onPress={() => setAction({ side: 'sell', percent: p })}
                    />
                  ))}
                  {TripwireConfig.buyUsdPresets.map((u) => (
                    <Chip
                      key={`b${u}`}
                      s={s}
                      active={action.side === 'buy' && action.usd === u}
                      label={`Buy $${u}`}
                      onPress={() => setAction({ side: 'buy', usd: u })}
                    />
                  ))}
                </View>

                {err ? <Text style={[s.errorText, { marginTop: space.md }]}>{err}</Text> : null}
                <TouchableOpacity style={[s.pillPrimary, s.cta]} onPress={arm}>
                  <Text style={s.pillPrimaryText}>Arm tripwire</Text>
                </TouchableOpacity>
                <Text style={[s.caption, { textAlign: 'center', marginTop: space.sm }]}>
                  Arming signs nothing. You approve the swap in your wallet when it trips.
                </Text>
              </>
            )}
            {!coin && err ? <Text style={[s.errorText, { marginTop: space.md }]}>{err}</Text> : null}
            <View style={{ marginTop: space.lg }}>
              <CoinGeckoAttribution attribution={attribution} align="center" />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

// ---------------------------------------------------------------- trade sheet

type TradeState =
  | { step: 'idle' }
  | { step: 'quoting' }
  | { step: 'quoted'; quote: Quote }
  | { step: 'signing'; quote: Quote }
  | { step: 'confirming'; quote: Quote; sig: string }
  | { step: 'done'; sig: string }
  | { step: 'error'; message: string; quote?: Quote }

function TradeSheet({
  t,
  onClose,
  attribution,
  nativeLabel,
  signer,
  onConnect,
}: {
  t: Tripwire | null
  onClose: () => void
  attribution: Attribution | null
  nativeLabel?: string
  signer: SignerSession | null
  onConnect: () => Promise<void>
}) {
  const { theme } = useAppTheme()
  const s = useMemo(() => makeStyles(theme), [theme])
  const { width } = useWindowDimensions()
  const [chart, setChart] = useState<number[]>([])
  const [safety, setSafety] = useState<Safety | null>(null)
  const [safetyErr, setSafetyErr] = useState<string | null>(null)
  const [state, setState] = useState<TradeState>({ step: 'idle' })
  const tid = t?.id

  useEffect(() => {
    if (!t) return
    setChart([])
    setSafety(null)
    setSafetyErr(null)
    setState(t.tradeSig ? { step: 'done', sig: t.tradeSig } : { step: 'idle' })
    getChart(t.coinId, 1)
      .then((p) => setChart(p.map(([, v]) => v)))
      .catch(() => setChart([]))
    getSafety(safetyMint(t.mint, nativeLabel))
      .then(setSafety)
      .catch((e) => setSafetyErr(errText(e)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tid])

  const blockedBuy = t?.action.side === 'buy' && safety?.verdict === 'danger'

  const getQuote = useCallback(async () => {
    if (!t || !signer) return
    setState({ step: 'quoting' })
    try {
      setState({ step: 'quoted', quote: await quoteForTripwire(t, signer.address) })
    } catch (e) {
      setState({ step: 'error', message: errText(e) })
    }
  }, [t, signer])

  useEffect(() => {
    if (t && signer && !t.tradeSig && state.step === 'idle' && !blockedBuy) getQuote()
  }, [t, signer, state.step, blockedBuy, getQuote])

  const sign = async (quote: Quote) => {
    if (!t || !signer) return
    setState({ step: 'signing', quote })
    try {
      // Re-quote right before signing so the route is fresh.
      const fresh = await quoteForTripwire(t, signer.address)
      const tx = await buildSwapTx(fresh, signer.address)
      const sig = await signAndSend(tx, signer.address)
      setState({ step: 'confirming', quote: fresh, sig })
      await upsertTripwire({ ...t, status: 'tripped', trippedAt: t.trippedAt ?? Date.now(), tradeSig: sig })
      await waitForConfirmation(sig)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
      setState({ step: 'done', sig })
    } catch (e) {
      setState({ step: 'error', message: errText(e), quote })
    }
  }

  if (!t) return null
  const chartW = width - space.xl * 2 - space.lg * 2
  const wire = t.kind === 'price_below' || t.kind === 'price_above' ? t.threshold : null
  const quote = 'quote' in state ? state.quote : undefined

  return (
    <Modal visible={!!t} animationType="slide" transparent onRequestClose={onClose}>
      <View style={s.scrim}>
        <View style={s.sheet}>
          <View style={s.rowBetween}>
            <Text style={s.sheetTitle}>{t.status === 'tripped' ? `${t.symbol} tripped` : `${t.symbol} tripwire`}</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Text style={s.link}>Close</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={{ paddingBottom: space.xxxl }}>
            <Text style={[s.body, { marginTop: space.sm }]}>
              {t.status === 'tripped' && t.trippedValue != null
                ? describeTrip(t, t.trippedValue)
                : `${KIND_LABEL[t.kind]} ${fmtValue(t.kind, t.kind === 'drop_pct_24h' ? -Math.abs(t.threshold) : t.threshold)} · now ${fmtValue(t.kind, t.lastValue)}`}
            </Text>
            <View style={{ marginTop: space.md }}>
              <TripwireChart
                points={chart}
                width={chartW}
                height={130}
                wire={wire}
                wireLabel={wire ? fmtUsd(wire) : undefined}
                tripped={t.status === 'tripped'}
              />
              <Text style={[s.caption, { marginTop: space.xs }]}>
                24 hours · {t.lastPriceUsd != null ? fmtUsd(t.lastPriceUsd) : '—'}
              </Text>
            </View>

            {/* Safety */}
            <View style={[s.card, { marginTop: space.lg }]}>
              <View style={s.rowBetween}>
                <Text style={s.label}>PRE-TRADE CHECK</Text>
                {safety ? <VerdictChip verdict={safety.verdict} s={s} theme={theme} /> : null}
              </View>
              {!safety && !safetyErr ? (
                <ActivityIndicator color={theme.textMuted} style={{ marginTop: space.sm }} />
              ) : null}
              {safetyErr ? <Text style={s.errorText}>Could not run the check: {safetyErr}</Text> : null}
              {safety?.checks.map((c) => (
                <View key={c.id} style={[s.rowBetween, { marginTop: space.sm }]}>
                  <Text
                    style={[
                      s.body,
                      {
                        flex: 1,
                        color: c.pass ? theme.textSecondary : c.severity === 'block' ? theme.roseText : theme.amberText,
                      },
                    ]}
                  >
                    {c.pass ? '✓' : c.severity === 'block' ? '✕' : '!'} {c.label}
                  </Text>
                  <Text style={s.mono}>{c.detail}</Text>
                </View>
              ))}
              {blockedBuy ? (
                <Text style={[s.errorText, { marginTop: space.md }]}>
                  Tripwire won&apos;t prepare a buy into a token that fails a blocking check. Exits are always allowed.
                </Text>
              ) : null}
            </View>

            {/* Trade */}
            <View style={[s.card, { marginTop: space.md }]}>
              <Text style={s.label}>{describeAction(t.action, t.symbol).toUpperCase()}</Text>
              {!signer ? (
                <>
                  <Text style={s.body}>
                    Connect the wallet that holds the tokens. It will sign the swap; Haptix never sees its keys.
                  </Text>
                  <TouchableOpacity
                    style={[s.pillPrimary, s.cta]}
                    onPress={onConnect}
                    disabled={!isMwaClientAvailable()}
                  >
                    <Text style={s.pillPrimaryText}>Connect wallet</Text>
                  </TouchableOpacity>
                </>
              ) : null}
              {state.step === 'quoting' ? (
                <ActivityIndicator color={theme.textMuted} style={{ marginTop: space.sm }} />
              ) : null}
              {quote ? (
                <>
                  <View style={[s.rowBetween, { marginTop: space.sm }]}>
                    <Text style={s.body}>You pay</Text>
                    <Text style={s.mono}>
                      {toUi(quote.inAmountRaw, quote.inLeg.decimals).toLocaleString('en-US', {
                        maximumFractionDigits: 6,
                      })}{' '}
                      {quote.inLeg.symbol}
                    </Text>
                  </View>
                  <View style={[s.rowBetween, { marginTop: space.xs }]}>
                    <Text style={s.body}>You get about</Text>
                    <Text style={s.mono}>
                      {toUi(quote.outAmountRaw, quote.outLeg.decimals).toLocaleString('en-US', {
                        maximumFractionDigits: 6,
                      })}{' '}
                      {quote.outLeg.symbol}
                    </Text>
                  </View>
                  <View style={[s.rowBetween, { marginTop: space.xs }]}>
                    <Text style={s.body}>Price impact · route</Text>
                    <Text style={s.mono}>
                      {quote.priceImpactPct.toFixed(2)}% · {quote.routeLabels.slice(0, 2).join(' → ') || 'Jupiter'}
                    </Text>
                  </View>
                  <Text style={[s.caption, { marginTop: space.xs }]}>
                    Route by Jupiter. Slippage and fees set dynamically at signing.
                  </Text>
                </>
              ) : null}
              {state.step === 'quoted' || (state.step === 'error' && state.quote) ? (
                <TouchableOpacity style={[s.pillPrimary, s.cta]} onPress={() => quote && sign(quote)}>
                  <Text style={s.pillPrimaryText}>Sign with wallet</Text>
                </TouchableOpacity>
              ) : null}
              {state.step === 'signing' ? (
                <Text style={[s.body, { marginTop: space.md }]}>Approve the swap in your wallet…</Text>
              ) : null}
              {state.step === 'confirming' || state.step === 'done' ? (
                <View style={{ marginTop: space.md }}>
                  <Text
                    style={[s.bodyStrong, { color: state.step === 'done' ? theme.emeraldText : theme.textPrimary }]}
                  >
                    {state.step === 'done' ? 'Swap confirmed on mainnet' : 'Sent. Waiting for confirmation…'}
                  </Text>
                  <TouchableOpacity
                    onPress={() => Linking.openURL(explorerTx(state.sig))}
                    style={{ marginTop: space.xs }}
                  >
                    <Text style={[s.link, { fontFamily: MONO }]}>{short(state.sig)} ↗</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              {state.step === 'error' ? (
                <>
                  <Text style={[s.errorText, { marginTop: space.md }]}>{state.message}</Text>
                  {!state.quote ? (
                    <TouchableOpacity
                      style={[s.pillGhost, { marginTop: space.sm, alignSelf: 'flex-start' }]}
                      onPress={getQuote}
                    >
                      <Text style={s.pillGhostText}>Try again</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              ) : null}
            </View>

            <View style={[s.rowBetween, { marginTop: space.lg }]}>
              {t.status === 'tripped' ? (
                <TouchableOpacity
                  onPress={async () => {
                    await rearmTripwire(t.id)
                    onClose()
                  }}
                >
                  <Text style={s.link}>Re-arm</Text>
                </TouchableOpacity>
              ) : (
                <View />
              )}
              <TouchableOpacity
                onPress={async () => {
                  await removeTripwire(t.id)
                  onClose()
                }}
              >
                <Text style={[s.link, { color: theme.roseText }]}>Delete tripwire</Text>
              </TouchableOpacity>
            </View>
            <View style={{ marginTop: space.lg }}>
              <CoinGeckoAttribution attribution={attribution} align="center" />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

// ---------------------------------------------------------------- bits

function Chip({ s, active, label, onPress }: { s: Styles; active: boolean; label: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={[s.chipBtn, active && s.chipBtnActive]} onPress={onPress}>
      <Text style={[s.chipBtnText, active && s.chipBtnTextActive]}>{label}</Text>
    </TouchableOpacity>
  )
}

function VerdictChip({ verdict, s, theme }: { verdict: Safety['verdict']; s: Styles; theme: ThemeTokens }) {
  const map = {
    ok: { bg: theme.emeraldBg, border: theme.emeraldBorder, fg: theme.emeraldText, label: 'LOOKS OK' },
    caution: { bg: theme.amberBg, border: theme.amberBorder, fg: theme.amberText, label: 'CAUTION' },
    danger: { bg: theme.roseBg, border: theme.roseBorder, fg: theme.roseText, label: 'DANGER' },
  }[verdict]
  return (
    <View style={[s.chip, { backgroundColor: map.bg, borderColor: map.border }]}>
      <Text style={[s.chipText, { color: map.fg }]}>{map.label}</Text>
    </View>
  )
}

type Styles = ReturnType<typeof makeStyles>

function makeStyles(t: ThemeTokens) {
  return StyleSheet.create({
    headerRow: { flexDirection: 'row', alignItems: 'center', marginBottom: space.lg },
    title: { color: t.textPrimary, fontSize: typeScale.heading, fontWeight: '600' },
    lede: { color: t.textSecondary, fontSize: typeScale.body, marginTop: space.xxs },
    card: {
      backgroundColor: t.bgCard,
      borderColor: t.borderDefault,
      borderWidth: 1,
      borderRadius: radius.md,
      padding: space.lg,
      marginBottom: space.md,
    },
    trippedCard: { borderColor: t.roseBorder, backgroundColor: t.roseSurface },
    label: {
      color: t.textMuted,
      fontSize: typeScale.micro,
      fontFamily: MONO,
      letterSpacing: 1,
      marginBottom: space.sm,
    },
    body: { color: t.textSecondary, fontSize: typeScale.body, lineHeight: 19 },
    bodyStrong: { color: t.textPrimary, fontSize: typeScale.bodyLg, fontWeight: '600' },
    caption: { color: t.textMuted, fontSize: typeScale.caption },
    mono: { color: t.textPrimary, fontSize: typeScale.footnote, fontFamily: MONO },
    monoLg: { color: t.textPrimary, fontSize: typeScale.displaySm, fontFamily: MONO },
    link: { color: t.accent, fontSize: typeScale.body, fontWeight: '600' },
    errorText: { color: t.roseText, fontSize: typeScale.footnote, marginTop: space.xs },
    row: { flexDirection: 'row', alignItems: 'center' },
    rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    tokenImg: {
      width: 28,
      height: 28,
      borderRadius: radius.pill,
      marginRight: space.md,
      backgroundColor: t.bgElevated,
    },
    chip: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: space.xxs },
    chipText: { fontSize: typeScale.micro, fontFamily: MONO, letterSpacing: 0.8 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
    chipBtn: {
      borderWidth: 1,
      borderColor: t.borderDefault,
      backgroundColor: t.bgElevated,
      borderRadius: radius.pill,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
    },
    chipBtnActive: { borderColor: t.accent, backgroundColor: t.accent },
    chipBtnText: { color: t.textSecondary, fontSize: typeScale.footnote, fontWeight: '600' },
    chipBtnTextActive: { color: t.accentForeground },
    pillPrimary: {
      backgroundColor: t.accent,
      borderRadius: radius.pill,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm + 2,
      alignItems: 'center',
    },
    pillPrimaryText: { color: t.accentForeground, fontSize: typeScale.body, fontWeight: '700' },
    pillGhost: {
      borderWidth: 1,
      borderColor: t.borderDefault,
      borderRadius: radius.pill,
      paddingHorizontal: space.lg,
      paddingVertical: space.sm,
    },
    pillGhostText: { color: t.textPrimary, fontSize: typeScale.body, fontWeight: '600' },
    disabled: { opacity: 0.4 },
    cta: { marginTop: space.lg, paddingVertical: space.md },
    track: {
      height: 4,
      borderRadius: radius.pill,
      backgroundColor: t.bgElevated,
      marginTop: space.md,
      overflow: 'hidden',
    },
    trackFill: { height: 4, borderRadius: radius.pill },
    scrim: { flex: 1, backgroundColor: t.scrim, justifyContent: 'flex-end' },
    sheet: {
      backgroundColor: t.bgApp,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      borderColor: t.borderDefault,
      borderWidth: 1,
      paddingHorizontal: space.xl,
      paddingTop: space.xl,
      maxHeight: '92%',
    },
    sheetTitle: { color: t.textPrimary, fontSize: typeScale.title, fontWeight: '600' },
    input: {
      backgroundColor: t.bgInput,
      borderColor: t.borderDefault,
      borderWidth: 1,
      borderRadius: radius.sm,
      color: t.textPrimary,
      paddingHorizontal: space.md,
      paddingVertical: space.md,
      fontSize: typeScale.bodyLg,
      fontFamily: MONO,
      marginTop: space.md,
    },
    hitRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: space.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: t.borderDefault,
    },
  })
}
