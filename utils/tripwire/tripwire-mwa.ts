/**
 * dApp-side Mobile Wallet Adapter for Tripwire.
 *
 * Haptix's passkey vault is a devnet smart wallet and has no Jupiter route, so the
 * Tripwire swap is signed by the user's own mainnet wallet (Seed Vault on Seeker,
 * or any MWA wallet) through `transact()`. Every swap is a wallet approval sheet:
 * nothing is signed in the background.
 *
 * The MWA client is required lazily: importing it evaluates a native-module lookup
 * that throws in builds without the module (Expo Go, web). See app-providers.tsx.
 */
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import { PublicKey, VersionedTransaction } from '@solana/web3.js'
import { TripwireConfig } from '@/constants/tripwire-config'

const AUTH_KEY = 'haptix.tripwire.mwa.v1'

export type SignerSession = { address: string; authToken: string; walletUriBase: string | null; label: string | null }

type MwaModule = typeof import('@solana-mobile/mobile-wallet-adapter-protocol-web3js')

function loadMwa(): MwaModule | null {
  if (Platform.OS !== 'android') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('@solana-mobile/mobile-wallet-adapter-protocol-web3js') as MwaModule
  } catch {
    return null
  }
}

export const isMwaClientAvailable = () => loadMwa() !== null

export async function loadSigner(): Promise<SignerSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(AUTH_KEY)
    return raw ? (JSON.parse(raw) as SignerSession) : null
  } catch {
    return null
  }
}

async function saveSigner(s: SignerSession | null) {
  if (s) await SecureStore.setItemAsync(AUTH_KEY, JSON.stringify(s))
  else await SecureStore.deleteItemAsync(AUTH_KEY)
}

const toBase58 = (b64: string) => new PublicKey(Buffer.from(b64, 'base64')).toBase58()

type Wallet = Parameters<Parameters<MwaModule['transact']>[0]>[0]

async function authorize(wallet: Wallet, prev: SignerSession | null): Promise<SignerSession> {
  const request = (token?: string) =>
    wallet.authorize({
      chain: TripwireConfig.chain,
      identity: { ...TripwireConfig.identity },
      ...(token ? { auth_token: token } : {}),
    })
  // Some wallets (Phantom on Android) refuse to re-authorize from a stored token with
  // "authorization request failed". Fall back to a fresh authorization in the same session.
  const res = prev ? await request(prev.authToken).catch(() => request()) : await request()
  const acct = res.accounts[0]
  const session: SignerSession = {
    address: toBase58(acct.address),
    authToken: res.auth_token,
    walletUriBase: res.wallet_uri_base ?? null,
    label: acct.label ?? null,
  }
  await saveSigner(session)
  return session
}

function requireMwa(): MwaModule {
  const m = loadMwa()
  if (!m) throw new Error('Mobile Wallet Adapter is not available in this build')
  return m
}

export async function connectSigner(): Promise<SignerSession> {
  const { transact } = requireMwa()
  const prev = await loadSigner()
  return transact((wallet) => authorize(wallet, prev))
}

export async function disconnectSigner() {
  const prev = await loadSigner()
  await saveSigner(null)
  const m = loadMwa()
  if (!m || !prev) return
  try {
    await m.transact((wallet) => wallet.deauthorize({ auth_token: prev.authToken }))
  } catch {
    // The token is already forgotten locally; a wallet that is gone cannot be told.
  }
}

/**
 * Ask the wallet to sign and send one transaction. Returns the base58 signature.
 * Re-authorizes in the same session, so a stale token costs no extra sheet.
 */
export async function signAndSend(tx: VersionedTransaction, expectedSigner: string): Promise<string> {
  const { transact } = requireMwa()
  const prev = await loadSigner()
  const sig = await transact(async (wallet) => {
    const session = await authorize(wallet, prev)
    if (session.address !== expectedSigner) {
      throw new Error('The wallet switched accounts. Review the trade again with the new account.')
    }
    const [signature] = await wallet.signAndSendTransactions({ transactions: [tx] })
    return signature
  })
  // web3js wrapper returns base58 signatures already.
  return sig
}
