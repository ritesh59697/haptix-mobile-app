/**
 * Tripwire: CoinGecko proxy and alert evaluator for the Haptix relay.
 *
 * Built for the Long Tail hackathon (Dec 2026) as a separate module so the new
 * feature stays apart from the vault relay. The app never holds a CoinGecko key:
 * it calls these /tw/* routes, and this module adds the key from the relay's
 * environment (CG_API_KEY). With no key set it falls back to CoinGecko's keyless
 * public API and GeckoTerminal's public on-chain API, both CoinGecko products.
 *
 * Stateless by design. The free relay host sleeps when idle, so tripwires live on
 * the phone and are posted to /tw/check for evaluation; nothing here is lost on a
 * restart.
 *
 * Routes (all GET unless noted, all JSON):
 *   /tw/meta                       attribution + whether a key is configured
 *   /tw/search?q=                  coins that have a Solana mint
 *   /tw/coin?id=                   market data + Solana mint and decimals
 *   /tw/chart?id=&days=            price series
 *   /tw/safety?mint=               pre-trade safety verdict from on-chain data
 *   POST /tw/check {tripwires:[]}  which tripwires have fired, with live values
 *
 * Zero dependencies; Node 18+ (global fetch).
 */
const fs = require('fs')
const path = require('path')

const CONFIG_PATH = process.env.TRIPWIRE_CONFIG_PATH || path.join(__dirname, 'tripwire-config.json')

function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
  for (const [dotted, envName] of Object.entries(cfg.envOverrides || {})) {
    const raw = process.env[envName]
    if (raw === undefined || raw === '') continue
    const keys = dotted.split('.')
    let node = cfg
    for (const k of keys.slice(0, -1)) node = node[k]
    const leaf = keys[keys.length - 1]
    node[leaf] = typeof node[leaf] === 'number' ? Number(raw) : raw
  }
  return cfg
}

const CFG = loadConfig()
const API_KEY = process.env.CG_API_KEY || ''
const KEYED = API_KEY.length > 0
const CG = CFG.coingecko
const BASE = KEYED ? CG.keyedBaseUrl : CG.publicBaseUrl
const ONCHAIN = KEYED ? CG.keyedOnchainBaseUrl : CG.publicOnchainBaseUrl

// ---------------------------------------------------------------- cache + limits

const cache = new Map() // url -> { at, ttlMs, body }
const hits = new Map() // ip -> { windowStart, count }

function rateLimited(ip) {
  const now = Date.now()
  const windowMs = CFG.rateLimit.windowSeconds * 1000
  const h = hits.get(ip)
  if (!h || now - h.windowStart > windowMs) {
    hits.set(ip, { windowStart: now, count: 1 })
    return false
  }
  h.count += 1
  return h.count > CFG.rateLimit.maxRequestsPerIp
}

setInterval(() => {
  const now = Date.now()
  for (const [k, v] of cache) if (now - v.at > v.ttlMs) cache.delete(k)
  const windowMs = CFG.rateLimit.windowSeconds * 1000
  for (const [k, v] of hits) if (now - v.windowStart > windowMs) hits.delete(k)
}, CFG.rateLimit.windowSeconds * 1000).unref()

class UpstreamError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function cgGet(base, pathAndQuery, ttlKey) {
  const url = base + pathAndQuery
  const ttlMs = CFG.cacheTtlSeconds[ttlKey] * 1000
  const hit = cache.get(url)
  if (hit && Date.now() - hit.at < hit.ttlMs) return hit.body
  const headers = { accept: 'application/json' }
  if (KEYED) headers[CG.keyHeader] = API_KEY
  const res = await fetch(url, { headers })
  if (!res.ok) {
    // Never echo upstream bodies: they can quote the request, key header included.
    throw new UpstreamError(res.status === 429 ? 429 : 502, `CoinGecko answered HTTP ${res.status}`)
  }
  const body = await res.json()
  cache.set(url, { at: Date.now(), ttlMs, body })
  return body
}

const enc = encodeURIComponent

// ---------------------------------------------------------------- data shapes

async function getCoin(id) {
  const [markets, coin] = await Promise.all([
    cgGet(
      BASE,
      `/coins/markets?vs_currency=${enc(CG.vsCurrency)}&ids=${enc(id)}&sparkline=true&price_change_percentage=1h,24h,7d`,
      'markets',
    ),
    cgGet(
      BASE,
      `/coins/${enc(id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`,
      'coin',
    ),
  ])
  const m = markets[0]
  if (!m) throw new UpstreamError(404, `No CoinGecko market for "${id}"`)
  // The chain's own coin (SOL) has no token contract on CoinGecko; label it so the
  // app can map it to the wrapped-native mint its swap router expects.
  const isNative = m.id === CG.nativeCoinId
  const detail = isNative ? null : (coin.detail_platforms || {})[CG.network] || null
  return {
    id: m.id,
    symbol: String(m.symbol || '').toUpperCase(),
    name: m.name,
    image: m.image,
    priceUsd: m.current_price,
    change1hPct: m.price_change_percentage_1h_in_currency,
    change24hPct: m.price_change_percentage_24h_in_currency ?? m.price_change_percentage_24h,
    change7dPct: m.price_change_percentage_7d_in_currency,
    marketCapUsd: m.market_cap,
    volume24hUsd: m.total_volume,
    high24hUsd: m.high_24h,
    low24hUsd: m.low_24h,
    sparkline7d: (m.sparkline_in_7d && m.sparkline_in_7d.price) || [],
    lastUpdated: m.last_updated,
    mint: isNative ? CG.nativeMintLabel : detail && detail.contract_address ? detail.contract_address : null,
    decimals: detail ? detail.decimal_place : null,
    coingeckoUrl: `https://www.coingecko.com/en/coins/${m.id}`,
  }
}

async function searchCoins(q) {
  const res = await cgGet(BASE, `/search?query=${enc(q)}`, 'search')
  return (res.coins || []).slice(0, 10).map((c) => ({
    id: c.id,
    symbol: String(c.symbol || '').toUpperCase(),
    name: c.name,
    thumb: c.thumb,
    marketCapRank: c.market_cap_rank,
  }))
}

async function getChart(id, days) {
  const res = await cgGet(
    BASE,
    `/coins/${enc(id)}/market_chart?vs_currency=${enc(CG.vsCurrency)}&days=${days}`,
    'chart',
  )
  return { prices: res.prices || [] }
}

async function getPools(mint) {
  const res = await cgGet(ONCHAIN, `/networks/${enc(CG.network)}/tokens/${enc(mint)}/pools?page=1`, 'onchainPools')
  const pools = (res.data || []).slice(0, CFG.limits.poolsForLiquidity).map((p) => {
    const a = p.attributes || {}
    return {
      address: a.address,
      name: a.name,
      reserveUsd: Number(a.reserve_in_usd || 0),
      createdAt: a.pool_created_at,
      change24hPct: Number((a.price_change_percentage || {}).h24 || 0),
      volume24hUsd: Number((a.volume_usd || {}).h24 || 0),
    }
  })
  const liquidityUsd = pools.reduce((s, p) => s + p.reserveUsd, 0)
  return { pools, liquidityUsd }
}

function scoreSafety(info, pools) {
  const S = CFG.safety
  const checks = []
  const add = (id, label, pass, detail, severity) => checks.push({ id, label, pass, detail, severity })

  const gt = info.gt_score
  add(
    'gt_score',
    'GeckoTerminal trust score',
    gt != null && gt >= S.minGtScore,
    gt != null ? `${gt.toFixed(0)} / 100` : 'not rated',
    'warn',
  )
  add(
    'liquidity',
    'Liquidity in top pools',
    pools.liquidityUsd >= S.minLiquidityUsd,
    `$${Math.round(pools.liquidityUsd).toLocaleString('en-US')}`,
    'block',
  )
  add(
    'mint_authority',
    'Supply can be minted',
    info.mint_authority === 'no',
    `mint authority: ${info.mint_authority ?? 'unknown'}`,
    'warn',
  )
  add(
    'freeze_authority',
    'Your tokens can be frozen',
    info.freeze_authority === 'no',
    `freeze authority: ${info.freeze_authority ?? 'unknown'}`,
    'block',
  )
  add('honeypot', 'Honeypot flag', info.is_honeypot !== 'yes', `honeypot: ${info.is_honeypot ?? 'unknown'}`, 'block')

  const holders = info.holders || {}
  const top10 = Number((holders.distribution_percentage || {}).top_10)
  if (Number.isFinite(top10))
    add('top10', 'Top 10 wallets hold', top10 <= S.maxTop10HolderPct, `${top10.toFixed(1)}%`, 'warn')
  if (holders.count != null)
    add('holders', 'Holder count', holders.count >= S.minHolderCount, holders.count.toLocaleString('en-US'), 'warn')
  const dev = Number(info.developer_holding_percentage)
  if (Number.isFinite(dev))
    add('developer', 'Developer wallet holds', dev <= S.maxDeveloperHoldingPct, `${dev.toFixed(1)}%`, 'warn')

  const oldest = pools.pools
    .map((p) => Date.parse(p.createdAt))
    .filter(Number.isFinite)
    .sort((a, b) => a - b)[0]
  if (oldest) {
    const ageDays = (Date.now() - oldest) / 86_400_000
    add('pool_age', 'Oldest pool age', ageDays >= S.minPoolAgeDays, `${Math.floor(ageDays)} days`, 'warn')
  }

  const blocked = checks.some((c) => !c.pass && c.severity === 'block')
  const warns = checks.filter((c) => !c.pass && c.severity === 'warn').length
  const verdict = blocked ? 'danger' : warns > 0 ? 'caution' : 'ok'
  return { verdict, checks }
}

async function getSafety(mint) {
  const [infoRes, pools] = await Promise.all([
    cgGet(ONCHAIN, `/networks/${enc(CG.network)}/tokens/${enc(mint)}/info`, 'onchainInfo'),
    getPools(mint),
  ])
  const info = (infoRes.data && infoRes.data.attributes) || {}
  return {
    mint,
    symbol: info.symbol,
    gtVerified: info.gt_verified ?? null,
    liquidityUsd: pools.liquidityUsd,
    pools: pools.pools,
    ...scoreSafety(info, pools),
    checkedAt: new Date().toISOString(),
  }
}

const KINDS = new Set(['price_below', 'price_above', 'drop_pct_24h', 'liquidity_below'])

async function checkTripwires(list) {
  const valid = list
    .filter(
      (t) =>
        t &&
        typeof t.id === 'string' &&
        typeof t.coinId === 'string' &&
        KINDS.has(t.kind) &&
        Number.isFinite(t.threshold),
    )
    .slice(0, CFG.limits.maxTripwiresPerCheck)
  const ids = [...new Set(valid.map((t) => t.coinId))]
  const markets = ids.length
    ? await cgGet(BASE, `/coins/markets?vs_currency=${enc(CG.vsCurrency)}&ids=${ids.map(enc).join(',')}`, 'markets')
    : []
  const byId = new Map(markets.map((m) => [m.id, m]))
  const liquidity = new Map()
  for (const t of valid) {
    if (t.kind === 'liquidity_below' && typeof t.mint === 'string' && !liquidity.has(t.mint)) {
      liquidity.set(t.mint, (await getPools(t.mint)).liquidityUsd)
    }
  }
  return valid.map((t) => {
    const m = byId.get(t.coinId)
    let value = null
    if (t.kind === 'liquidity_below') value = liquidity.get(t.mint) ?? null
    else if (t.kind === 'drop_pct_24h') value = m ? m.price_change_percentage_24h : null
    else value = m ? m.current_price : null
    let fired = false
    if (value != null) {
      if (t.kind === 'price_below' || t.kind === 'liquidity_below') fired = value <= t.threshold
      else if (t.kind === 'price_above') fired = value >= t.threshold
      else if (t.kind === 'drop_pct_24h') fired = value <= -Math.abs(t.threshold)
    }
    return {
      id: t.id,
      coinId: t.coinId,
      kind: t.kind,
      threshold: t.threshold,
      value,
      priceUsd: m ? m.current_price : null,
      fired,
    }
  })
}

// ---------------------------------------------------------------- http plumbing

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > CFG.limits.maxBodyBytes) {
        reject(new UpstreamError(413, 'Body too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'))
      } catch {
        reject(new UpstreamError(400, 'Invalid JSON'))
      }
    })
    req.on('error', reject)
  })
}

const ID_RE = /^[a-z0-9-]{1,100}$/
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

/** Returns true when the request was a /tw/* route and has been answered. */
function handleTripwire(req, res, url) {
  if (!url.pathname.startsWith('/tw/')) return false
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || 'unknown'
  if (rateLimited(ip)) {
    send(res, 429, { error: 'Too many requests' })
    return true
  }
  const q = url.searchParams
  const route = `${req.method} ${url.pathname}`
  const run = async () => {
    switch (route) {
      case 'GET /tw/meta':
        return {
          attribution: CG.attribution,
          keyed: KEYED,
          network: CG.network,
          vsCurrency: CG.vsCurrency,
          quoteCoinId: CG.quoteCoinId,
          nativeMintLabel: CG.nativeMintLabel,
        }
      case 'GET /tw/search': {
        const term = (q.get('q') || '').trim()
        if (term.length < 2 || term.length > 50) throw new UpstreamError(400, 'q must be 2-50 characters')
        return { coins: await searchCoins(term), attribution: CG.attribution }
      }
      case 'GET /tw/coin': {
        const id = q.get('id') || ''
        if (!ID_RE.test(id)) throw new UpstreamError(400, 'Bad coin id')
        return { coin: await getCoin(id), attribution: CG.attribution }
      }
      case 'GET /tw/chart': {
        const id = q.get('id') || ''
        const days = Number(q.get('days') || 1)
        if (!ID_RE.test(id)) throw new UpstreamError(400, 'Bad coin id')
        if (!Number.isInteger(days) || days < 1 || days > CFG.limits.maxChartDays)
          throw new UpstreamError(400, 'Bad days')
        return { ...(await getChart(id, days)), attribution: CG.attribution }
      }
      case 'GET /tw/safety': {
        const mint = q.get('mint') || ''
        if (!MINT_RE.test(mint)) throw new UpstreamError(400, 'Bad mint')
        return { safety: await getSafety(mint), attribution: CG.attribution }
      }
      case 'POST /tw/check': {
        const body = await readJson(req)
        if (!Array.isArray(body.tripwires)) throw new UpstreamError(400, 'tripwires must be an array')
        return {
          results: await checkTripwires(body.tripwires),
          checkedAt: new Date().toISOString(),
          attribution: CG.attribution,
        }
      }
      default:
        throw new UpstreamError(404, 'Unknown tripwire route')
    }
  }
  run()
    .then((body) => send(res, 200, body))
    .catch((err) =>
      send(res, err instanceof UpstreamError ? err.status : 500, {
        error: err instanceof UpstreamError ? err.message : 'Internal error',
      }),
    )
  return true
}

module.exports = { handleTripwire, scoreSafety, _config: CFG }
