/**
 * Browser-engine entry for the Privacy Rings probe (docs/PRIVATE_SEND_PLAN.md, section 3.3).
 *
 * Hermes has no WebAssembly, no crypto.subtle and only a partial URL, so the probe could not
 * run there. This entry runs the same `runSprProbe` inside a hidden WebView (Android System
 * WebView is Chromium), which has all three. `build.mjs` bundles it into one HTML page.
 *
 * Protocol with the React Native screen (all messages are JSON strings):
 *   page -> RN  {type:'ready', loadMs}            page script evaluated, waiting for config
 *   RN -> page  window.__haptixRunProbe(config)   config holds no secrets in the bundle itself
 *   page -> RN  {type:'progress', report}         after every probe step
 *   page -> RN  {type:'done', report}
 *   page -> RN  {type:'error', detail}            uncaught errors and rejections
 *
 * BigInt values are sent as strings. Seeds and key material are never posted.
 */
import { describeProbeError, runSprProbe } from '../../utils/spr-probe'
import { installWallet } from './wallet'

interface ProbeConfigMessage {
  rpcUrl: string
  indexerUrl: string
  proverUrl: string
  funderSecret: number[]
  budgetLamports?: string
}

type Outbound =
  { type: 'ready'; loadMs: number } | { type: 'progress' | 'done'; report: unknown } | { type: 'error'; detail: string }

const w = window as unknown as {
  ReactNativeWebView?: { postMessage: (data: string) => void }
  __haptixRunProbe?: (config: ProbeConfigMessage) => Promise<void>
  __haptixWallet?: ReturnType<typeof installWallet>
}

function post(message: Outbound | Record<string, unknown>) {
  // Only the app's bridge receives messages: no console echo and no window.parent fallback,
  // because wallet traffic includes signing requests.
  const data = JSON.stringify(message, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  w.ReactNativeWebView?.postMessage(data)
}

window.addEventListener('error', (e) => post({ type: 'error', detail: describeProbeError(e.error ?? e.message) }))
window.addEventListener('unhandledrejection', (e) => post({ type: 'error', detail: describeProbeError(e.reason) }))

w.__haptixRunProbe = async (config) => {
  const funderSecret = Uint8Array.from(config.funderSecret)
  try {
    const report = await runSprProbe(
      {
        rpcUrl: config.rpcUrl,
        indexerUrl: config.indexerUrl,
        proverUrl: config.proverUrl,
        funderSecret,
        budgetLamports: config.budgetLamports ? BigInt(config.budgetLamports) : undefined,
        randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
      },
      (report) => post({ type: 'progress', report }),
    )
    post({ type: 'done', report })
  } catch (err) {
    post({ type: 'error', detail: describeProbeError(err) })
  } finally {
    funderSecret.fill(0)
  }
}

w.__haptixWallet = installWallet(post)

post({ type: 'ready', loadMs: Math.round(performance.now()) })
