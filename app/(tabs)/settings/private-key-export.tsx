/**
 * Export the private pocket key (docs/PRIVATE_SEND_PLAN.md, section 4.1).
 *
 * Guardian recovery cannot restore this key, so exporting it is the only backup today. The
 * key is shown as a 64-byte base58 secret, the format Phantom and Solflare import. Revealing
 * it needs a fingerprint, and it is cleared from the screen when the user leaves or hides it.
 */
import { useEffect, useState } from 'react'
import { Platform, StatusBar as RNStatusBar, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import MaterialIcons from '@expo/vector-icons/MaterialIcons'
import { Keypair } from '@solana/web3.js'
import { getBase58Decoder } from '@solana/kit'

import { useAuth } from '@/components/auth/auth-provider'
import { useAppTheme } from '@/components/theme/theme-context'
import { setString } from '@/utils/clipboard'
import { pocketAuthenticate, privatePocketKeys } from '@/utils/haptix-private-pocket-key'

export default function PrivateKeyExportScreen() {
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const { theme } = useAppTheme()
  const { activeWallet } = useAuth()
  const vault = activeWallet?.address
  const [pocket, setPocket] = useState<string | null>(null)
  const [secret, setSecret] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (vault) void privatePocketKeys.address(vault).then(setPocket)
    return () => setSecret(null)
  }, [vault])

  const reveal = async () => {
    if (!vault) return
    setError(null)
    const r = await privatePocketKeys.exportSeed(vault, pocketAuthenticate('Reveal your private pocket key'))
    if (!r.ok) return setError(r.error)
    const keypair = Keypair.fromSeed(r.value)
    r.value.fill(0)
    setSecret(getBase58Decoder().decode(keypair.secretKey))
    keypair.secretKey.fill(0)
  }

  const headerTop = Math.max(insets.top, RNStatusBar.currentHeight ?? 0) + (Platform.OS === 'android' ? 12 : 6)

  return (
    <View style={[styles.container, { backgroundColor: theme.bgApp }]}>
      <View style={[styles.header, { paddingTop: headerTop, borderBottomColor: theme.borderSubtle }]}>
        <TouchableOpacity
          style={[styles.back, { backgroundColor: theme.bgElevated, borderColor: theme.borderDefault }]}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <MaterialIcons name="arrow-back" size={18} color={theme.textPrimary} />
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.textPrimary }]}>Private pocket key</Text>
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 24) + 24 }]}>
        <View style={[styles.warn, { backgroundColor: theme.amberBg, borderColor: theme.amberBorder }]}>
          <Text style={[styles.warnText, { color: theme.amberText }]}>
            This key controls your private balance. Guardian recovery cannot restore it, so if you lose this phone
            without a copy, the private balance is gone. Anyone with this key can spend it. Store it offline and never
            share it.
          </Text>
        </View>
        {!vault ? (
          <Text style={{ color: theme.textMuted }}>Open a wallet first.</Text>
        ) : !pocket ? (
          <Text style={{ color: theme.textMuted }}>This wallet has no private pocket yet.</Text>
        ) : (
          <>
            <Text style={[styles.label, { color: theme.textMuted }]}>Pocket address</Text>
            <Text style={[styles.mono, { color: theme.textPrimary }]} selectable>
              {pocket}
            </Text>
            {secret ? (
              <>
                <Text style={[styles.label, { color: theme.textMuted }]}>Secret key (base58, Phantom format)</Text>
                <Text style={[styles.mono, { color: theme.textPrimary }]} selectable>
                  {secret}
                </Text>
                <View style={styles.row}>
                  <TouchableOpacity
                    style={[styles.button, { borderColor: theme.borderDefault }]}
                    onPress={() => void setString(secret).then(() => setCopied(true))}
                    accessibilityRole="button"
                  >
                    <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>{copied ? 'Copied' : 'Copy'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.button, { borderColor: theme.borderDefault }]}
                    onPress={() => {
                      setSecret(null)
                      setCopied(false)
                    }}
                    accessibilityRole="button"
                  >
                    <Text style={{ color: theme.textPrimary, fontWeight: '600' }}>Hide</Text>
                  </TouchableOpacity>
                </View>
              </>
            ) : (
              <TouchableOpacity
                style={[styles.primary, { backgroundColor: theme.accent }]}
                onPress={reveal}
                accessibilityRole="button"
              >
                <Text style={{ color: theme.accentForeground, fontWeight: '600' }}>Reveal with fingerprint</Text>
              </TouchableOpacity>
            )}
          </>
        )}
        {error && <Text style={{ color: theme.rose }}>{error}</Text>}
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  back: { width: 36, height: 36, borderRadius: 18, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 22, fontWeight: '700' },
  content: { padding: 16, gap: 12 },
  warn: { borderWidth: 1, borderRadius: 12, padding: 12 },
  warnText: { fontSize: 13, lineHeight: 19 },
  label: { fontSize: 12, marginTop: 4 },
  mono: { fontSize: 13, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  row: { flexDirection: 'row', gap: 12 },
  button: { flex: 1, height: 44, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  primary: { height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
})
