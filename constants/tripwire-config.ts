/**
 * Tripwire (Long Tail hackathon feature, Dec 2026) app-side settings.
 *
 * Every value reads an EXPO_PUBLIC_* override first. None of these is a secret:
 * the CoinGecko key lives only on the relay (see tools/tripwire/).
 */
import { AppConfig } from '@/constants/app-config'

const num = (raw: string | undefined, fallback: number) => {
  const n = Number(raw)
  return raw !== undefined && raw !== '' && Number.isFinite(n) ? n : fallback
}

export const TripwireConfig = {
  /** Relay that proxies CoinGecko. Defaults to the same relay the vault uses. */
  relayUrl: process.env.EXPO_PUBLIC_TRIPWIRE_RELAY_URL || AppConfig.vaultRelayUrl,
  /** Jupiter Swap API (keyless tier). */
  jupiterApiUrl: process.env.EXPO_PUBLIC_JUPITER_API_URL || 'https://lite-api.jup.ag/swap/v1',
  /** Explorer for transaction links. `{sig}` is replaced with the signature. */
  explorerTxUrl: process.env.EXPO_PUBLIC_TRIPWIRE_EXPLORER_TX_URL || 'https://solscan.io/tx/{sig}',
  /** MWA chain the swap is signed on. Jupiter routes on mainnet only. */
  chain: (process.env.EXPO_PUBLIC_TRIPWIRE_CHAIN || 'solana:mainnet') as `solana:${string}`,
  rpcUrl: process.env.EXPO_PUBLIC_TRIPWIRE_RPC_URL || AppConfig.mainnetRpcUrl,
  /** How often the open screen re-checks tripwires, in seconds. */
  foregroundPollSeconds: num(process.env.EXPO_PUBLIC_TRIPWIRE_POLL_SECONDS, 30),
  /** Android WorkManager floor is 15 minutes; asking for less is ignored by the OS. */
  backgroundIntervalMinutes: num(process.env.EXPO_PUBLIC_TRIPWIRE_BG_MINUTES, 15),
  /** Request timeout for relay and Jupiter calls, in ms. */
  confirmPollMs: num(process.env.EXPO_PUBLIC_TRIPWIRE_CONFIRM_POLL_MS, 1500),
  requestTimeoutMs: num(process.env.EXPO_PUBLIC_TRIPWIRE_TIMEOUT_MS, 15000),
  /** Android notification channel id. */
  notificationChannelId: 'tripwire',
  /** Alert buzz: wait, buzz, pause, buzz, pause, long buzz (ms). */
  vibrationPatternMs: [0, 120, 80, 120, 80, 360],
  /** MWA dApp identity shown in the wallet's approval sheet. */
  identity: {
    name: 'Haptix Tripwire',
    uri: AppConfig.uri,
    icon: 'haptix-new-logo.png',
  },
  /** Percent-of-balance presets offered for an exit. */
  sellPercentPresets: [25, 50, 100],
  /** USD presets offered for a buy. */
  buyUsdPresets: [5, 10, 25],
} as const

export const explorerTx = (sig: string) => TripwireConfig.explorerTxUrl.replace('{sig}', sig)
