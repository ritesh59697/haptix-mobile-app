/**
 * "Private balance" card on the wallet home screen (docs/PRIVATE_SEND_PLAN.md, section 4.4).
 *
 * Shown only when EXPO_PUBLIC_HAPTIX_PRIVATE_SEND is 'true'. Nothing starts until the user
 * taps Unlock, which asks for a fingerprint. After that:
 * - Add funds: the pocket's own Solana address, to send public SOL into the pocket.
 *   (Topping up straight from the passkey vault is a later step.)
 * - Deposit: moves the pocket's public SOL into the private balance, leaving a fee reserve
 *   read from the network, and never past the private-balance cap.
 * - Send privately: amount hidden on-chain; sender and recipient stay visible. The recipient
 *   must have registered for private receiving.
 * - Move to vault: withdraws the whole private balance back to this wallet's vault.
 * - Export key: the only backup for this key today.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native'
import { useRouter } from 'expo-router'
import { Connection, PublicKey } from '@solana/web3.js'

import { AppConfig } from '@/constants/app-config'
import { useAuth } from '@/components/auth/auth-provider'
import { useAppTheme } from '@/components/theme/theme-context'
import { setString } from '@/utils/clipboard'
import { formatLamports, parseSolToLamports } from '@/utils/sol-amount'
import {
  PrivateActivityRow,
  PrivatePocketProvider,
  readPrivatePocketConfig,
  usePrivatePocket,
} from './private-pocket-provider'

/** How many private rows the card shows; the card is a summary, not the full history. */
const PRIVATE_ACTIVITY_ROWS = 5

const KIND_LABELS: Record<string, string> = {
  deposit: 'Deposited privately',
  ringEntry: 'Deposited privately',
  publicWithdrawal: 'Moved out of private',
  split: 'Reorganized private notes',
  merge: 'Reorganized private notes',
}

function rowLabel(row: PrivateActivityRow): string {
  if (row.kind === 'privateTransfer') {
    return row.direction === 'inbound'
      ? 'Received privately'
      : row.direction === 'outbound'
        ? 'Sent privately'
        : 'Moved within private'
  }
  return KIND_LABELS[row.kind] ?? row.kind
}

function rowSign(row: PrivateActivityRow): string {
  if (row.kind === 'deposit' || row.kind === 'ringEntry' || row.direction === 'inbound') return '+'
  if (row.kind === 'publicWithdrawal' || row.direction === 'outbound') return '−'
  return ''
}

interface CardProps {
  /** Opens the vault send sheet pre-filled to the pocket (passkeys approve it as usual). */
  onTopUp: (pocketAddress: string, amountSol: string) => void
  /** Set by the wallet screen once a vault transfer to the pocket was broadcast. */
  topUp: { signature: string; lamports: bigint } | null
  /** Re-reads the vault balance after SOL moves back into it. */
  onVaultChanged: () => void
}

export function PrivateBalanceCard(props: CardProps) {
  const { activeWallet } = useAuth()
  if (!readPrivatePocketConfig().enabled || !activeWallet?.address) return null
  return (
    <PrivatePocketProvider vault={activeWallet.address}>
      <Card vault={activeWallet.address} {...props} />
    </PrivatePocketProvider>
  )
}

type Mode = 'none' | 'topup' | 'deposit' | 'send'

function Card({ vault, onTopUp, topUp, onVaultChanged }: CardProps & { vault: string }) {
  const pocket = usePrivatePocket()
  const router = useRouter()
  const { theme } = useAppTheme()
  const [publicLamports, setPublicLamports] = useState<bigint | null>(null)
  const [reserve, setReserve] = useState<bigint | null>(null)
  const [mode, setMode] = useState<Mode>('none')
  const [amount, setAmount] = useState('')
  const [recipient, setRecipient] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [activity, setActivity] = useState<{ row: PrivateActivityRow; time: number | null }[] | null>(null)
  // Bumped on unlock and after every completed action. history() changes the pocket status
  // itself, so it must not be driven by an effect that watches the status.
  const [historyNonce, setHistoryNonce] = useState(0)

  const busy = pocket.status === 'starting' || pocket.status === 'busy'

  const refreshPublic = useCallback(async () => {
    if (!pocket.pocketAddress) return
    const conn = new Connection(AppConfig.devnetRpcUrl, 'confirmed')
    const [bal, rent] = await Promise.all([
      conn.getBalance(new PublicKey(pocket.pocketAddress), 'confirmed'),
      conn.getMinimumBalanceForRentExemption(0),
    ])
    setPublicLamports(BigInt(bal))
    // Keep the account rent-exempt and leave as much again for Ring fees.
    setReserve(2n * BigInt(rent))
  }, [pocket.pocketAddress])

  useEffect(() => {
    if (pocket.status === 'ready') void refreshPublic().catch(() => {})
  }, [pocket.status, pocket.balance, refreshPublic])

  const unlockedOnce = useRef(false)
  useEffect(() => {
    if (pocket.status === 'ready' && !unlockedOnce.current) {
      unlockedOnce.current = true
      setHistoryNonce((n) => n + 1)
    }
  }, [pocket.status])

  useEffect(() => {
    if (historyNonce === 0) return
    let cancelled = false
    void (async () => {
      try {
        const rows = (await pocket.history()).slice(0, PRIVATE_ACTIVITY_ROWS)
        const conn = new Connection(AppConfig.devnetRpcUrl, 'confirmed')
        const times = await Promise.all(rows.map((r) => conn.getBlockTime(Number(r.slot)).catch(() => null)))
        if (!cancelled) setActivity(rows.map((row, i) => ({ row, time: times[i] })))
      } catch {
        // The balance above still shows; history is best effort.
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyNonce])

  // A vault top-up landed in the pocket's public account: move it into the private balance,
  // keeping the fee reserve, which is read fresh from the network here.
  const handledTopUp = useRef<string | null>(null)
  useEffect(() => {
    if (!topUp || handledTopUp.current === topUp.signature || pocket.status !== 'ready' || !pocket.pocketAddress) return
    handledTopUp.current = topUp.signature
    void act(async () => {
      const conn = new Connection(AppConfig.devnetRpcUrl, 'confirmed')
      const [bal, rent] = await Promise.all([
        conn.getBalance(new PublicKey(pocket.pocketAddress!), 'confirmed'),
        conn.getMinimumBalanceForRentExemption(0),
      ])
      const available = BigInt(bal) - 2n * BigInt(rent)
      const lamports = topUp.lamports < available ? topUp.lamports : available
      if (lamports <= 0n)
        throw new Error('The top-up has not reached the pocket yet. Use Deposit pocket SOL in a moment.')
      await pocket.register()
      return pocket.deposit(lamports)
    }, 'Topped up from vault')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topUp, pocket.status, pocket.pocketAddress])

  const act = async (fn: () => Promise<string | void>, done: string) => {
    setLocalError(null)
    setNotice(null)
    try {
      const sig = await fn()
      setNotice(sig ? `${done} · ${sig.slice(0, 8)}…` : done)
      setMode('none')
      setAmount('')
      setRecipient('')
      await refreshPublic().catch(() => {})
      setHistoryNonce((n) => n + 1)
    } catch (e) {
      const msg = String((e as Error).message ?? e)
      setLocalError(
        msg.includes('WALLET_RECIPIENT_NOT_REGISTERED')
          ? "This address hasn't set up private receiving yet, so it can't get a private send."
          : msg,
      )
    }
  }

  const depositMax =
    publicLamports !== null && reserve !== null && publicLamports > reserve ? publicLamports - reserve : 0n

  const submit = () => {
    const lamports = parseSolToLamports(amount)
    if (!lamports || lamports <= 0n) return setLocalError('Enter an amount in SOL.')
    if (mode === 'topup') {
      const cap = readPrivatePocketConfig().capLamports
      if (cap !== null && (pocket.balance ?? 0n) + lamports > cap) {
        return setLocalError(`That would take the private balance over its ${formatLamports(cap)} SOL cap.`)
      }
      setMode('none')
      return onTopUp(pocket.pocketAddress!, amount.trim())
    }
    if (mode === 'deposit') {
      if (lamports > depositMax) return setLocalError(`You can deposit up to ${formatLamports(depositMax)} SOL.`)
      return act(async () => {
        await pocket.register()
        return pocket.deposit(lamports)
      }, 'Deposited')
    }
    if (mode === 'send') {
      try {
        new PublicKey(recipient.trim())
      } catch {
        return setLocalError('Enter a valid Solana address.')
      }
      if (recipient.trim() === vault) {
        return setLocalError("That's this wallet's own vault. Use Move to vault to bring the private balance back.")
      }
      if (pocket.balance !== null && lamports > pocket.balance) {
        return setLocalError(`The private balance is ${formatLamports(pocket.balance)} SOL.`)
      }
      return act(() => pocket.transfer(recipient.trim(), lamports), 'Sent privately')
    }
  }

  return (
    <View style={[styles.card, { backgroundColor: theme.bgCard, borderColor: theme.borderSubtle }]}>
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>Private balance</Text>
        <Text style={[styles.badge, { color: theme.accent, backgroundColor: theme.accentLight }]}>devnet</Text>
      </View>
      <Text style={[styles.sub, { color: theme.textMuted }]}>
        Amount hidden on-chain · sender and recipient visible
      </Text>

      {pocket.status === 'idle' || pocket.status === 'error' ? (
        <TouchableOpacity
          style={[styles.primary, { backgroundColor: theme.accent }]}
          onPress={() => void pocket.start().catch(() => {})}
          accessibilityRole="button"
        >
          <Text style={[styles.primaryText, { color: theme.accentForeground }]}>Unlock private pocket</Text>
        </TouchableOpacity>
      ) : pocket.status === 'starting' ? (
        <View style={styles.row}>
          <ActivityIndicator color={theme.accent} />
          <Text style={[styles.sub, { color: theme.textMuted }]}>Unlocking…</Text>
        </View>
      ) : (
        <>
          <Text style={[styles.balance, { color: theme.textPrimary }]}>
            {pocket.balance === null ? '—' : `${formatLamports(pocket.balance)} SOL`}
          </Text>
          <Text style={[styles.sub, { color: theme.textMuted }]}>
            Pocket wallet (public, pays fees): {publicLamports === null ? '…' : `${formatLamports(publicLamports)} SOL`}
          </Text>

          <View style={styles.actions}>
            {(
              [
                ['Top up', () => setMode(mode === 'topup' ? 'none' : 'topup')],
                ['Send privately', () => setMode(mode === 'send' ? 'none' : 'send')],
                [
                  'Move to vault',
                  () =>
                    pocket.balance && pocket.balance > 0n
                      ? act(async () => {
                          const sig = await pocket.withdraw(vault, pocket.balance!)
                          onVaultChanged()
                          return sig
                        }, 'Moved to vault')
                      : setLocalError('The private balance is empty.'),
                ],
              ] as const
            ).map(([label, onPress]) => (
              <TouchableOpacity
                key={label}
                style={[styles.secondary, { borderColor: theme.borderDefault, opacity: busy ? 0.5 : 1 }]}
                onPress={onPress}
                disabled={busy}
                accessibilityRole="button"
              >
                <Text style={[styles.secondaryText, { color: theme.textPrimary }]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          {mode !== 'none' && (
            <View style={styles.form}>
              {mode === 'topup' && (
                <Text style={[styles.sub, { color: theme.textMuted }]}>
                  From your vault, approved with your passkeys like any send. Once it arrives, it moves into the private
                  balance.
                </Text>
              )}
              {mode === 'deposit' && (
                <Text style={[styles.sub, { color: theme.textMuted }]}>
                  Up to {formatLamports(depositMax)} SOL from the pocket wallet. Registers the pocket the first time.
                </Text>
              )}
              {mode === 'send' && (
                <TextInput
                  value={recipient}
                  onChangeText={setRecipient}
                  placeholder="Recipient Solana address"
                  placeholderTextColor={theme.textMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { color: theme.textPrimary, borderColor: theme.borderDefault }]}
                />
              )}
              <TextInput
                value={amount}
                onChangeText={setAmount}
                placeholder="Amount in SOL"
                placeholderTextColor={theme.textMuted}
                keyboardType="decimal-pad"
                style={[styles.input, { color: theme.textPrimary, borderColor: theme.borderDefault }]}
              />
              <TouchableOpacity
                style={[styles.primary, { backgroundColor: theme.accent, opacity: busy ? 0.6 : 1 }]}
                onPress={submit}
                disabled={busy}
                accessibilityRole="button"
              >
                {busy ? (
                  <ActivityIndicator color={theme.accentForeground} />
                ) : (
                  <Text style={[styles.primaryText, { color: theme.accentForeground }]}>
                    {mode === 'topup'
                      ? 'Continue to approve'
                      : mode === 'deposit'
                        ? 'Deposit privately'
                        : 'Send privately'}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          )}

          <View style={styles.row}>
            <TouchableOpacity
              onPress={() =>
                pocket.pocketAddress &&
                void setString(pocket.pocketAddress).then(() => setNotice('Pocket address copied'))
              }
              accessibilityRole="button"
            >
              <Text style={[styles.link, { color: theme.accent }]}>Copy pocket address</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setMode(mode === 'deposit' ? 'none' : 'deposit')}
              accessibilityRole="button"
            >
              <Text style={[styles.link, { color: theme.accent }]}>Deposit pocket SOL</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push('/(tabs)/settings/private-key-export')}
              accessibilityRole="button"
            >
              <Text style={[styles.link, { color: theme.accent }]}>Export key</Text>
            </TouchableOpacity>
          </View>
        </>
      )}

      {activity && activity.length > 0 && (
        <View style={styles.activity}>
          <Text style={[styles.activityTitle, { color: theme.textMuted }]}>
            Private activity · only this device sees amounts
          </Text>
          {activity.map(({ row, time }) => (
            <View key={`${row.signature}-${row.slot}-${row.kind}-${row.direction}`} style={styles.activityRow}>
              <View style={styles.activityText}>
                <Text style={[styles.activityLabel, { color: theme.textPrimary }]}>{rowLabel(row)}</Text>
                <Text style={[styles.sub, { color: theme.textMuted }]}>
                  {time ? new Date(time * 1000).toLocaleString() : `slot ${row.slot}`} · {row.signature.slice(0, 8)}…
                </Text>
              </View>
              <Text style={[styles.activityAmount, { color: theme.textPrimary }]}>
                {rowSign(row)}
                {formatLamports(row.amount)} SOL
              </Text>
            </View>
          ))}
        </View>
      )}

      {notice && <Text style={[styles.sub, { color: theme.emerald }]}>{notice}</Text>}
      {(localError || pocket.error) && (
        <Text style={[styles.sub, { color: theme.rose }]}>{localError ?? pocket.error}</Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { marginHorizontal: 16, marginTop: 12, borderWidth: 1, borderRadius: 16, padding: 14, gap: 8 },
  headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 16, fontWeight: '700' },
  badge: {
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 8,
    overflow: 'hidden',
  },
  sub: { fontSize: 12, lineHeight: 17 },
  balance: { fontSize: 24, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  actions: { flexDirection: 'row', gap: 8 },
  secondary: { flex: 1, height: 38, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { fontSize: 12, fontWeight: '600' },
  primary: { height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 14, fontWeight: '600' },
  form: { gap: 8 },
  input: { height: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 14 },
  link: { fontSize: 12, fontWeight: '600' },
  activity: { gap: 8, marginTop: 4 },
  activityTitle: { fontSize: 12, fontWeight: '600' },
  activityRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  activityText: { flex: 1 },
  activityLabel: { fontSize: 13, fontWeight: '600' },
  activityAmount: { fontSize: 13, fontWeight: '600' },
})
