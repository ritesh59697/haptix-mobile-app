/**
 * SOL amount parsing suite (utils/sol-amount.ts), used by the private balance card.
 * Checks exact conversion with no floating-point drift and rejection of bad input.
 */
import { LAMPORTS_PER_SOL } from '@solana/web3.js'
import { formatLamports, parseSolToLamports } from '../utils/sol-amount'

let passed = 0
let failed = 0
function assert(condition: boolean, name: string, detail?: string) {
  if (condition) {
    console.log(`  PASS: ${name}`)
    passed++
  } else {
    console.error(`  FAIL: ${name}`)
    if (detail) console.error(`        Detail: ${detail}`)
    failed++
  }
}

console.log('\n--- SOL AMOUNT SUITE ---\n')
const unit = BigInt(LAMPORTS_PER_SOL)
assert(parseSolToLamports('1') === unit, 'whole SOL')
assert(parseSolToLamports('0.1') === unit / 10n, 'one tenth')
assert(parseSolToLamports('.5') === unit / 2n, 'leading dot')
assert(parseSolToLamports('0.000000001') === 1n, 'one lamport')
assert(parseSolToLamports('0.0000000001') === null, 'below one lamport is rejected')
assert(parseSolToLamports('0.3') === (3n * unit) / 10n, '0.3 is exact (no float drift)')
for (const bad of ['', 'abc', '-1', '1.2.3', '1e3', ' ']) {
  assert(parseSolToLamports(bad) === null, `rejects ${JSON.stringify(bad)}`)
}
assert(formatLamports(unit) === '1', 'formats whole SOL')
assert(formatLamports(19206838n) === '0.019206838', 'formats lamports with trailing digits')
assert(formatLamports(unit / 10n) === '0.1', 'drops trailing zeros')
assert(formatLamports(0n) === '0', 'formats zero')
const sample = 123456789012n
assert(parseSolToLamports(formatLamports(sample)) === sample, 'format then parse round-trips')

console.log(`\n  SOL AMOUNT TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}\n`)
if (failed > 0) process.exit(1)
