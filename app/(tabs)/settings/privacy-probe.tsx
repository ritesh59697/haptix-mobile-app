/**
 * Dev-only screen for the Privacy Rings runtime probe (docs/PRIVATE_SEND_PLAN.md, section 3.2).
 *
 * Runs `utils/spr-probe.ts` either under the app's own Hermes runtime or, since Hermes has no
 * WebAssembly or crypto.subtle (section 3.2), inside a hidden WebView loaded with the bundled
 * page from tools/spr-webview (section 3.3). Each step shows as it finishes. "Copy report" puts the full plain-text report on the clipboard so it can leave
 * the phone; it is also printed to the Metro console. Only reachable when
 * EXPO_PUBLIC_HAPTIX_DEV_MODE is on, because it spends devnet SOL from the dev funder.
 */
import { useCallback, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  StatusBar as RNStatusBar,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import * as Haptics from 'expo-haptics'
import { WebView, WebViewMessageEvent } from 'react-native-webview'

import { AppConfig } from '@/constants/app-config'
import { PrivatePocketDevTest } from '@/components/haptix/private-pocket-dev-test'
import { useAppTheme } from '@/components/theme/theme-context'
import { getFundedDevnetPayer } from '@/utils/haptix-funder'
import { setString } from '@/utils/clipboard'
import {
  SprProbeReport,
  SprProbeStatus,
  describeProbeError,
  formatSprProbeReport,
  runSprProbe,
} from '@/utils/spr-probe'

/** Reads the probe's config. Literal member expressions, so Expo inlines them at bundle time. */
function readProbeEnv() {
  const indexerUrl = process.env.EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL?.trim()
  const proverUrl = process.env.EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL?.trim()
  const budget = process.env.EXPO_PUBLIC_HAPTIX_SPR_PROBE_BUDGET_LAMPORTS?.trim()
  const missing = [
    !indexerUrl && 'EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL',
    !proverUrl && 'EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL',
  ].filter(Boolean)
  if (missing.length) throw new Error(`${missing.join(' and ')} not set in .env (see .env.example)`)
  return { indexerUrl: indexerUrl!, proverUrl: proverUrl!, budgetLamports: budget ? BigInt(budget) : undefined }
}

type Engine = 'webview' | 'hermes'

/**
 * Secure-context origin for the WebView page. crypto.subtle only exists in a secure context,
 * and a page loaded from an HTML string without a base URL gets an opaque, insecure origin.
 * Nothing is fetched from this host; it only names the page's origin.
 */
const WEBVIEW_BASE_URL = 'https://spr-probe.haptix.invalid/'

/** Reports from the page carry BigInt fields as strings (JSON has no BigInt). */
function reviveReport(raw: SprProbeReport): SprProbeReport {
  const net = raw.netSpentLamports as unknown
  return { ...raw, netSpentLamports: net === undefined || net === null ? undefined : BigInt(net as string) }
}

export default function PrivacyProbeScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { theme } = useAppTheme()
  const [report, setReport] = useState<SprProbeReport | null>(null)
  const [running, setRunning] = useState(false)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [engine, setEngine] = useState<Engine>('webview')
  // The bundled page (about 7 MB) is only loaded when a WebView run starts.
  const [webHtml, setWebHtml] = useState<string | null>(null)
  const [webRunId, setWebRunId] = useState(0)
  const [webLoadMs, setWebLoadMs] = useState<number | null>(null)
  const webviewRef = useRef<WebView>(null)
  const pendingConfig = useRef<string | null>(null)

  const statusBarHeight = RNStatusBar.currentHeight ?? insets.top ?? 0
  const headerPaddingTop = Math.max(insets.top, statusBarHeight) + (Platform.OS === 'android' ? 12 : 6)

  const finishWebRun = useCallback(() => {
    pendingConfig.current = null
    setWebHtml(null)
    setRunning(false)
  }, [])

  const onWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let msg: { type?: string; loadMs?: number; report?: SprProbeReport; detail?: string }
      try {
        msg = JSON.parse(event.nativeEvent.data)
      } catch {
        return
      }
      if (msg.type === 'ready') {
        setWebLoadMs(msg.loadMs ?? null)
        const config = pendingConfig.current
        pendingConfig.current = null
        if (config) webviewRef.current?.injectJavaScript(`window.__haptixRunProbe(${config}); true;`)
      } else if (msg.type === 'progress' && msg.report) {
        setReport(reviveReport(msg.report))
      } else if (msg.type === 'done' && msg.report) {
        const result = reviveReport(msg.report)
        setReport(result)
        console.log(`[Haptix SPR probe, WebView]\n${formatSprProbeReport(result)}`)
        finishWebRun()
      } else if (msg.type === 'error') {
        setSetupError(`WebView page error: ${msg.detail ?? 'unknown'}`)
      }
    },
    [finishWebRun],
  )

  const runInWebView = useCallback(async () => {
    const env = readProbeEnv()
    const funder = await getFundedDevnetPayer()
    pendingConfig.current = JSON.stringify({
      rpcUrl: AppConfig.devnetRpcUrl,
      indexerUrl: env.indexerUrl,
      proverUrl: env.proverUrl,
      funderSecret: Array.from(funder.secretKey),
      budgetLamports: env.budgetLamports?.toString(),
    })
    // Generated by `npm run build:spr-webview` (also runs on npm install).
    const { SPR_WEBVIEW_HTML } = await import('@/utils/spr-webview-html.generated')
    setWebLoadMs(null)
    setWebRunId((n) => n + 1)
    setWebHtml(SPR_WEBVIEW_HTML)
  }, [])

  const run = useCallback(async () => {
    Haptics.selectionAsync()
    setRunning(true)
    setSetupError(null)
    setCopied(false)
    setReport(null)
    if (engine === 'webview') {
      try {
        await runInWebView()
      } catch (err) {
        setSetupError(describeProbeError(err))
        finishWebRun()
      }
      return
    }
    try {
      const env = readProbeEnv()
      const funder = await getFundedDevnetPayer()
      const result = await runSprProbe(
        {
          rpcUrl: AppConfig.devnetRpcUrl,
          indexerUrl: env.indexerUrl,
          proverUrl: env.proverUrl,
          funderSecret: funder.secretKey,
          budgetLamports: env.budgetLamports,
          randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
        },
        setReport,
      )
      console.log(`[Haptix SPR probe, Hermes]\n${formatSprProbeReport(result)}`)
    } catch (err) {
      setSetupError(describeProbeError(err))
    } finally {
      setRunning(false)
    }
  }, [engine, runInWebView, finishWebRun])

  const cancel = useCallback(() => {
    if (engine !== 'webview') return
    setSetupError('Cancelled. Funds already moved stay on the throwaway devnet wallets.')
    finishWebRun()
  }, [engine, finishWebRun])

  const copy = useCallback(async () => {
    if (!report) return
    await setString(formatSprProbeReport(report))
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    setCopied(true)
  }, [report])

  const tone = (status: SprProbeStatus) => {
    switch (status) {
      case 'pass':
        return { icon: 'check-circle' as const, color: theme.emerald }
      case 'fail':
        return { icon: 'cancel' as const, color: theme.rose }
      case 'skip':
        return { icon: 'remove-circle-outline' as const, color: theme.textMuted }
      default:
        return { icon: 'info-outline' as const, color: theme.info }
    }
  }

  if (!AppConfig.devMode) {
    return (
      <View style={[styles.container, styles.center, { backgroundColor: theme.bgApp }]}>
        <Text style={{ color: theme.textMuted }}>The Privacy Rings probe is only available in dev mode.</Text>
      </View>
    )
  }

  const verdictColor =
    report?.verdict === 'go' ? theme.emerald : report?.verdict === 'no-go' ? theme.rose : theme.textMuted

  return (
    <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
      <View style={[styles.header, { borderBottomColor: theme.borderSubtle, paddingTop: headerPaddingTop }]}>
        <TouchableOpacity
          style={[styles.backBtn, { backgroundColor: theme.bgElevated, borderColor: theme.borderDefault }]}
          onPress={() => router.back()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel="Go back to settings"
        >
          <MaterialIcons name="arrow-back" size={18} color={theme.textPrimary} />
        </TouchableOpacity>
        <View style={styles.titleBlock}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>Privacy Rings probe</Text>
          <Text style={[styles.subtitle, { color: theme.textMuted }]}>
            Devnet go/no-go for private send on this phone
          </Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 24) + 32 }]}>
        <Text style={[styles.body, { color: theme.textSecondary }]}>
          Loads the Helius SDK and runs a full private transfer between two throwaway devnet wallets, paid from the dev
          funder (1% of its balance unless a budget is set). Funds go back to the funder at the end. Takes about a
          minute.
        </Text>

        <View style={[styles.segment, { borderColor: theme.borderDefault }]}>
          {(
            [
              ['webview', 'Hidden WebView'],
              ['hermes', 'Hermes (app engine)'],
            ] as const
          ).map(([value, label]) => (
            <TouchableOpacity
              key={value}
              style={[styles.segmentItem, engine === value && { backgroundColor: theme.accentLight }]}
              onPress={() => setEngine(value)}
              disabled={running}
              accessibilityRole="button"
              accessibilityState={{ selected: engine === value }}
            >
              <Text style={[styles.segmentText, { color: engine === value ? theme.accent : theme.textMuted }]}>
                {label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: theme.accent, opacity: running ? 0.6 : 1 }]}
            onPress={run}
            disabled={running}
            accessibilityRole="button"
          >
            {running ? (
              <ActivityIndicator color={theme.accentForeground} />
            ) : (
              <Text style={[styles.buttonText, { color: theme.accentForeground }]}>
                {report ? 'Run again' : 'Run probe'}
              </Text>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, styles.secondary, { borderColor: theme.borderDefault, opacity: report ? 1 : 0.4 }]}
            onPress={running && engine === 'webview' ? cancel : copy}
            disabled={!report && !(running && engine === 'webview')}
            accessibilityRole="button"
          >
            <Text style={[styles.buttonText, { color: theme.textPrimary }]}>
              {running && engine === 'webview' ? 'Cancel' : copied ? 'Copied' : 'Copy report'}
            </Text>
          </TouchableOpacity>
        </View>

        {webLoadMs !== null && (
          <Text style={[styles.detail, { color: theme.textMuted }]}>WebView page ready in {webLoadMs} ms</Text>
        )}

        {setupError && (
          <View style={[styles.card, { backgroundColor: theme.roseBg, borderColor: theme.roseBorder }]}>
            <Text style={[styles.detail, { color: theme.roseText }]}>{setupError}</Text>
          </View>
        )}

        {report && (
          <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: theme.borderSubtle }]}>
            <Text style={[styles.verdict, { color: verdictColor }]}>
              {report.verdict === 'running' ? 'Running…' : report.verdict.toUpperCase()}
            </Text>
            <Text style={[styles.detail, { color: theme.textMuted }]}>{report.runtime}</Text>
            {report.steps.map((s, i) => {
              const t = tone(s.status)
              return (
                <View key={`${i}-${s.name}`} style={styles.stepRow}>
                  <MaterialIcons name={t.icon} size={18} color={t.color} style={styles.stepIcon} />
                  <View style={styles.stepText}>
                    <Text style={[styles.stepName, { color: theme.textPrimary }]}>
                      {s.name}
                      {s.ms !== undefined ? <Text style={{ color: theme.textMuted }}> · {s.ms} ms</Text> : null}
                    </Text>
                    {s.detail ? (
                      <Text style={[styles.detail, { color: theme.textMuted }]} selectable>
                        {s.detail}
                      </Text>
                    ) : null}
                  </View>
                </View>
              )
            })}
          </View>
        )}
        <PrivatePocketDevTest />
      </ScrollView>

      {webHtml && (
        // Tiny and transparent rather than hidden: Android may throttle a WebView with no size.
        <WebView
          key={webRunId}
          ref={webviewRef}
          style={styles.hiddenWebView}
          source={{ html: webHtml, baseUrl: WEBVIEW_BASE_URL }}
          originWhitelist={['*']}
          javaScriptEnabled
          onMessage={onWebMessage}
          onError={(e) => {
            setSetupError(`WebView failed to load: ${e.nativeEvent.description}`)
            finishWebRun()
          }}
          onRenderProcessGone={() => {
            setSetupError('The WebView process stopped (out of memory or crashed).')
            finishWebRun()
          }}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center', padding: 24 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: { flex: 1 },
  title: { fontSize: 22, fontWeight: '700' },
  subtitle: { fontSize: 13, marginTop: 2 },
  content: { padding: 16, gap: 16 },
  body: { fontSize: 14, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 12 },
  button: { flex: 1, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  secondary: { borderWidth: 1 },
  buttonText: { fontSize: 15, fontWeight: '600' },
  card: { borderWidth: 1, borderRadius: 16, padding: 14, gap: 10 },
  verdict: { fontSize: 18, fontWeight: '700' },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start' },
  stepIcon: { marginTop: 1, marginRight: 8 },
  stepText: { flex: 1 },
  stepName: { fontSize: 14, fontWeight: '500' },
  detail: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  segment: { flexDirection: 'row', borderWidth: 1, borderRadius: 12, padding: 3 },
  segmentItem: { flex: 1, height: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  segmentText: { fontSize: 13, fontWeight: '600' },
  hiddenWebView: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, bottom: 0 },
})
