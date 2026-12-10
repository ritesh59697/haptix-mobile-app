/**
 * Dev-only end-to-end test of the private pocket on a real phone (docs/PRIVATE_SEND_PLAN.md,
 * section 4.1.1). Runs the app side for real: the pocket key in SecureStore, biometric
 * prompts, the pre-sign policy under Hermes, and the WebView bridge.
 *
 * Steps: create or load the pocket key, fund it from the dev funder, register, deposit, and
 * withdraw the private balance back to the funder. The pocket keeps a little public SOL for
 * fees afterwards; it can't be swept, because the pocket signs Ring transactions only.
 */
import { useCallback, useState } from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { Connection, PublicKey, SystemProgram, Transaction } from '@solana/web3.js'

import { AppConfig } from '@/constants/app-config'
import { useAuth } from '@/components/auth/auth-provider'
import { useAppTheme } from '@/components/theme/theme-context'
import { PrivatePocketProvider, readPrivatePocketConfig, usePrivatePocket } from './private-pocket-provider'
import { getFundedDevnetPayer } from '@/utils/haptix-funder'

export function PrivatePocketDevTest() {
  const { activeWallet } = useAuth()
  const vault = activeWallet?.address
  const { theme } = useAppTheme()
  if (!AppConfig.devMode) return null
  if (!vault) {
    return <Text style={{ color: theme.textMuted }}>Open a wallet first to test its private pocket.</Text>
  }
  return (
    <PrivatePocketProvider vault={vault}>
      <PocketTestCard />
    </PrivatePocketProvider>
  )
}

function PocketTestCard() {
  const pocket = usePrivatePocket()
  const { theme } = useAppTheme()
  const [lines, setLines] = useState<string[]>([])
  const [running, setRunning] = useState(false)

  const log = (line: string) => setLines((l) => [...l, line])

  const run = useCallback(async () => {
    setRunning(true)
    setLines([])
    const t0 = Date.now()
    const step = async <T,>(name: string, fn: () => Promise<T>, show?: (v: T) => string) => {
      const t = Date.now()
      try {
        const v = await fn()
        log(`[pass] ${name} (${Date.now() - t} ms)${show ? ` ${show(v)}` : ''}`)
        return v
      } catch (e) {
        log(`[fail] ${name}: ${String((e as Error).message ?? e)}`)
        throw e
      }
    }
    try {
      const cfg = readPrivatePocketConfig()
      log(`feature flag EXPO_PUBLIC_HAPTIX_PRIVATE_SEND=${cfg.enabled}, cap=${cfg.capLamports ?? 'unset'} lamports`)
      // Use the returned address: `pocket` in this closure is the state from before start().
      const pocketAddress = await step('start: key, biometrics, WebView, init', () => pocket.start())
      const conn = new Connection(AppConfig.devnetRpcUrl, 'confirmed')
      const funder = await getFundedDevnetPayer()
      const funderBalance = BigInt(await conn.getBalance(funder.publicKey))
      // A small slice of the dev funder, kept under the cap with room for fees.
      const budget = funderBalance / 1000n
      const pocketKey = new PublicKey(pocketAddress)
      await step(
        'fund the pocket from the dev funder',
        async () => {
          const tx = new Transaction().add(
            SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: pocketKey, lamports: budget }),
          )
          const latest = await conn.getLatestBlockhash('confirmed')
          tx.recentBlockhash = latest.blockhash
          tx.feePayer = funder.publicKey
          tx.sign(funder)
          const sig = await conn.sendRawTransaction(tx.serialize())
          await conn.confirmTransaction({ signature: sig, ...latest }, 'confirmed')
        },
        () => `${budget} lamports`,
      )
      await step('register', () => pocket.register())
      const cap = cfg.capLamports ?? 0n
      const amount = budget / 2n < cap ? budget / 2n : cap
      await step(
        'deposit (cap enforced)',
        () => pocket.deposit(amount),
        (sig) => sig.slice(0, 12) + '…',
      )
      const bal = await step(
        'sync',
        () => pocket.sync(),
        (b) => `${b} lamports private`,
      )
      await step(
        'withdraw the private balance to the funder',
        () => pocket.withdraw(funder.publicKey.toBase58(), bal),
        (sig) => sig.slice(0, 12) + '…',
      )
      log(`GO — total ${Date.now() - t0} ms`)
    } catch (e) {
      log(`error: ${String((e as Error)?.message ?? e)}`)
      log('NO-GO')
    } finally {
      setRunning(false)
    }
  }, [pocket])

  return (
    <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: theme.borderSubtle }]}>
      <Text style={[styles.title, { color: theme.textPrimary }]}>Private pocket test (app side)</Text>
      <Text style={[styles.line, { color: theme.textMuted }]}>
        Real key storage, fingerprint prompts and signing in the app, with the SDK in the WebView. Expect about four
        fingerprint prompts.
      </Text>
      <TouchableOpacity
        style={[styles.button, { backgroundColor: theme.accent, opacity: running ? 0.6 : 1 }]}
        onPress={run}
        disabled={running}
        accessibilityRole="button"
      >
        <Text style={{ color: theme.accentForeground, fontWeight: '600' }}>
          {running ? 'Running…' : 'Run pocket test'}
        </Text>
      </TouchableOpacity>
      {pocket.pocketAddress && (
        <Text style={[styles.line, { color: theme.textMuted }]} selectable>
          pocket {pocket.pocketAddress}
        </Text>
      )}
      {lines.map((l, i) => (
        <Text key={i} style={[styles.line, { color: theme.textSecondary }]} selectable>
          {l}
        </Text>
      ))}
      {pocket.error && <Text style={[styles.line, { color: theme.rose }]}>{pocket.error}</Text>}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 16, padding: 14, gap: 8 },
  title: { fontSize: 16, fontWeight: '700' },
  line: { fontSize: 12, lineHeight: 17 },
  button: { height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
})
