/**
 * App side of the private pocket (docs/PRIVATE_SEND_PLAN.md, sections 4.1 and 4.1.1).
 *
 * Owns the hidden Privacy Rings WebView and the bridge to it. The page holds only the
 * derivation seed; every Ring transaction comes back here as a signing request, goes
 * through the pocket key store's pre-sign policy, and is signed after a biometric prompt.
 *
 * Config, from .env (literal reads so Expo inlines them):
 *   EXPO_PUBLIC_HAPTIX_PRIVATE_SEND             'true' turns the feature on
 *   EXPO_PUBLIC_HAPTIX_PRIVATE_BALANCE_CAP      max private balance, lamports
 *   EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL / _PROVER_URL, and the devnet RPC URL
 */
import { createContext, ReactNode, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { StyleSheet } from 'react-native'
import { Buffer } from 'buffer'
import { WebView, WebViewMessageEvent } from 'react-native-webview'

import { AppConfig } from '@/constants/app-config'
import { pocketAuthenticate, privatePocketKeys } from '@/utils/haptix-private-pocket-key'

/** Secure-context origin for the page (crypto.subtle needs one). Nothing is fetched from it. */
const POCKET_BASE_URL = 'https://spr-pocket.haptix.invalid/'

export function readPrivatePocketConfig() {
  const enabled = process.env.EXPO_PUBLIC_HAPTIX_PRIVATE_SEND?.trim() === 'true'
  const cap = process.env.EXPO_PUBLIC_HAPTIX_PRIVATE_BALANCE_CAP?.trim()
  const indexerUrl = process.env.EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL?.trim()
  const proverUrl = process.env.EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL?.trim()
  const missing = [
    !cap && 'EXPO_PUBLIC_HAPTIX_PRIVATE_BALANCE_CAP',
    !indexerUrl && 'EXPO_PUBLIC_HAPTIX_SPR_DEVNET_INDEXER_URL',
    !proverUrl && 'EXPO_PUBLIC_HAPTIX_SPR_DEVNET_PROVER_URL',
  ].filter(Boolean) as string[]
  return {
    enabled,
    missing,
    capLamports: cap && /^\d+$/.test(cap) ? BigInt(cap) : null,
    indexerUrl: indexerUrl ?? '',
    proverUrl: proverUrl ?? '',
  }
}

export interface PrivateActivityRow {
  signature: string
  slot: bigint
  kind: string
  direction: 'inbound' | 'outbound' | 'selfTransfer'
  amount: bigint
}

type Status = 'idle' | 'starting' | 'ready' | 'busy' | 'error'
type CallResult = { ok: boolean; value?: any; error?: string }

interface PrivatePocketApi {
  status: Status
  error: string | null
  pocketAddress: string | null
  /** Private balance in lamports, as last synced. */
  balance: bigint | null
  /** Opens the pocket and returns its address. */
  start(): Promise<string>
  sync(): Promise<bigint>
  /** Private SOL history, newest first, decrypted inside the WebView. */
  history(): Promise<PrivateActivityRow[]>
  register(): Promise<void>
  deposit(lamports: bigint): Promise<string>
  transfer(recipient: string, lamports: bigint): Promise<string>
  withdraw(recipient: string, lamports: bigint): Promise<string>
  stop(): void
}

const PrivatePocketContext = createContext<PrivatePocketApi | null>(null)

export function usePrivatePocket(): PrivatePocketApi {
  const api = useContext(PrivatePocketContext)
  if (!api) throw new Error('usePrivatePocket must be used inside <PrivatePocketProvider>')
  return api
}

export function PrivatePocketProvider({ vault, children }: { vault: string; children: ReactNode }) {
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [pocketAddress, setPocketAddress] = useState<string | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [html, setHtml] = useState<string | null>(null)
  const webviewRef = useRef<WebView>(null)
  const readyResolve = useRef<(() => void) | null>(null)
  const pending = useRef(new Map<number, (r: CallResult) => void>())
  const nextId = useRef(1)
  const allowedPrograms = useRef<string[] | null>(null)

  const inject = (code: string) => webviewRef.current?.injectJavaScript(`${code}; true;`)

  const call = useCallback((method: string, params?: unknown) => {
    return new Promise<CallResult>((resolve) => {
      const id = nextId.current++
      pending.current.set(id, resolve)
      inject(`window.__haptixWallet.call(${JSON.stringify({ id, method, params: params ?? {} })})`)
    })
  }, [])

  const expectOk = async (method: string, params?: unknown) => {
    const r = await call(method, params)
    if (!r.ok) throw new Error(r.error ?? `${method} failed`)
    return r.value
  }

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      let msg: any
      try {
        msg = JSON.parse(event.nativeEvent.data)
      } catch {
        return
      }
      if (msg.type === 'ready') {
        readyResolve.current?.()
        readyResolve.current = null
      } else if (msg.type === 'wallet-result') {
        const resolve = pending.current.get(msg.id)
        pending.current.delete(msg.id)
        resolve?.(msg)
      } else if (msg.type === 'wallet-sign') {
        const programs = allowedPrograms.current
        const reply = (body: Record<string, unknown>) =>
          inject(`window.__haptixWallet.signed(${JSON.stringify({ requestId: msg.requestId, ...body })})`)
        if (!programs) return reply({ error: 'program allowlist not loaded' })
        const result = await privatePocketKeys.signTransaction(
          vault,
          Uint8Array.from(Buffer.from(String(msg.message), 'base64')),
          programs,
          pocketAuthenticate('Approve a private pocket transaction'),
        )
        reply(result.ok ? { signature: Buffer.from(result.value).toString('base64') } : { error: result.error })
      }
    },
    [vault],
  )

  const start = useCallback(async () => {
    setError(null)
    setStatus('starting')
    try {
      const cfg = readPrivatePocketConfig()
      if (cfg.missing.length) throw new Error(`${cfg.missing.join(', ')} not set in .env (see .env.example)`)
      // Program IDs come from the SDK in the app itself, never from the page.
      const sdk = await import('@heliuslabs/spr/interface')
      allowedPrograms.current = [sdk.SHIELDED_POOL_PROGRAM_ID, sdk.USER_REGISTRY_PROGRAM_ID]
      const owner = await privatePocketKeys.ensure(vault)
      setPocketAddress(owner)
      const derived = await privatePocketKeys.deriveSeed(vault, pocketAuthenticate('Unlock your private pocket'))
      if (!derived.ok) throw new Error(derived.error)
      const ready = new Promise<void>((resolve) => (readyResolve.current = resolve))
      const { SPR_WEBVIEW_HTML } = await import('@/utils/spr-webview-html.generated')
      setHtml(SPR_WEBVIEW_HTML)
      await ready
      const seed = Buffer.from(derived.value).toString('base64')
      derived.value.fill(0)
      await expectOk('init', {
        rpcUrl: AppConfig.devnetRpcUrl,
        indexerUrl: cfg.indexerUrl,
        proverUrl: cfg.proverUrl,
        network: 'devnet',
        owner,
        derivationSeed: seed,
      })
      setBalance(BigInt((await expectOk('sync')).balance))
      setStatus('ready')
      return owner
    } catch (e) {
      setError(String((e as Error).message ?? e))
      setStatus('error')
      throw e
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, call])

  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    setStatus('busy')
    setError(null)
    try {
      const value = await fn()
      setStatus('ready')
      return value
    } catch (e) {
      setError(String((e as Error).message ?? e))
      setStatus('ready')
      throw e
    }
  }, [])

  const api = useMemo<PrivatePocketApi>(
    () => ({
      status,
      error,
      pocketAddress,
      balance,
      start,
      sync: () =>
        run(async () => {
          const b = BigInt((await expectOk('sync')).balance)
          setBalance(b)
          return b
        }),
      history: () =>
        run(async () => {
          const r = await expectOk('history')
          setBalance(BigInt(r.balance))
          return (
            r.rows as {
              signature: string
              slot: string
              kind: string
              direction: PrivateActivityRow['direction']
              amount: string
            }[]
          ).map((row) => ({ ...row, slot: BigInt(row.slot), amount: BigInt(row.amount) }))
        }),
      register: () => run(async () => void (await expectOk('register'))),
      deposit: (lamports) =>
        run(async () => {
          const cap = readPrivatePocketConfig().capLamports
          if (cap === null) throw new Error('EXPO_PUBLIC_HAPTIX_PRIVATE_BALANCE_CAP is not a lamport amount')
          const current = BigInt((await expectOk('sync')).balance)
          if (current + lamports > cap)
            throw new Error(`This would take the private balance over its cap (${cap} lamports).`)
          const r = await expectOk('deposit', { amount: lamports.toString() })
          setBalance(BigInt(r.balance))
          return r.signature as string
        }),
      transfer: (recipient, lamports) =>
        run(async () => {
          const r = await expectOk('transfer', { recipient, amount: lamports.toString() })
          setBalance(BigInt(r.balance))
          return r.signature as string
        }),
      withdraw: (recipient, lamports) =>
        run(async () => {
          const r = await expectOk('withdraw', { recipient, amount: lamports.toString() })
          setBalance(BigInt(r.balance))
          return r.signature as string
        }),
      stop: () => {
        void call('destroy')
        setHtml(null)
        setStatus('idle')
        setBalance(null)
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [status, error, pocketAddress, balance, start, run, call],
  )

  return (
    <PrivatePocketContext.Provider value={api}>
      {children}
      {html && (
        <WebView
          ref={webviewRef}
          style={styles.hidden}
          source={{ html, baseUrl: POCKET_BASE_URL }}
          originWhitelist={['*']}
          // The page never navigates; refuse anything that would replace it.
          onShouldStartLoadWithRequest={(req) => req.url === POCKET_BASE_URL || req.url === 'about:blank'}
          javaScriptEnabled
          onMessage={onMessage}
          onRenderProcessGone={() => {
            setError('The private pocket engine stopped. Open it again.')
            setHtml(null)
            setStatus('error')
          }}
        />
      )}
    </PrivatePocketContext.Provider>
  )
}

const styles = StyleSheet.create({
  // Tiny and transparent rather than hidden: Android may throttle a WebView with no size.
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, bottom: 0 },
})
