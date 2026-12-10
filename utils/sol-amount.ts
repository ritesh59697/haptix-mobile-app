/** Exact SOL <-> lamport conversion for user input, with no floating point. */
import { LAMPORTS_PER_SOL } from '@solana/web3.js'

const SOL_DECIMALS = Math.round(Math.log10(LAMPORTS_PER_SOL))

/** "0.05" -> 50_000_000n without floating point. Null when the text isn't a SOL amount. */
export function parseSolToLamports(text: string): bigint | null {
  const t = text.trim()
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return null
  const [whole, frac = ''] = t.split('.')
  if (frac.length > SOL_DECIMALS) return null
  return (
    BigInt(whole || '0') * BigInt(LAMPORTS_PER_SOL) + BigInt((frac + '0'.repeat(SOL_DECIMALS)).slice(0, SOL_DECIMALS))
  )
}

export function formatLamports(lamports: bigint): string {
  const unit = BigInt(LAMPORTS_PER_SOL)
  const whole = lamports / unit
  const frac = (lamports % unit).toString().padStart(SOL_DECIMALS, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole.toString()
}
