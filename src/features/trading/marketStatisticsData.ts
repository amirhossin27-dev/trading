import { fetchJson } from '../../services/platformApi'
import type { MarketAsset } from './marketAssets'
import { loadSeries } from './marketData'

export interface Metric {
  value: number
  currency?: string
  date?: string
}

export type MetricId = 'marketCap' | 'peRatio' | 'dividendYield' | 'priceBook' | 'priceSales' | 'dilutedEps' | 'enterpriseValue' |
  'high24h' | 'low24h' | 'volume24h' | 'supply' | 'marketRank' | 'allTimeHigh'

export type MarketMetrics = Partial<Record<MetricId, Metric>>
export type Period = '1W' | '1M' | '3M' | '6M' | 'YTD' | '1Y'
type ClosingPrice = { t: number; c: number }

export async function loadMetrics(asset: MarketAsset, signal: AbortSignal): Promise<MarketMetrics> {
  if (asset.source === 'yahoo') {
    if (asset.group !== 'stock') return {}
    return fetchJson<MarketMetrics>(`/api/trading/statistics?symbol=${encodeURIComponent(asset.yahoo)}`, { signal })
  }
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(asset.coingecko)}`
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const records: Array<Record<string, unknown>> = await response.json()
  const item = records.find((row) => row.id === asset.coingecko)
  if (!item) return {}
  const result: MarketMetrics = {}
  const add = (id: MetricId, field: string, currency?: string) => {
    const value = item[field]
    if (typeof value === 'number' && Number.isFinite(value) && (id === 'volume24h' ? value >= 0 : value > 0)) {
      result[id] = { value, currency, date: typeof item.last_updated === 'string' ? item.last_updated : undefined }
    }
  }
  add('marketCap', 'market_cap', 'USD')
  add('high24h', 'high_24h', 'USD')
  add('low24h', 'low_24h', 'USD')
  add('volume24h', 'total_volume', 'USD')
  add('supply', 'circulating_supply', asset.symbol)
  add('marketRank', 'market_cap_rank')
  add('allTimeHigh', 'ath', 'USD')
  return result
}

const dayMs = 86_400_000

/** Use the last close on or before the target date, allowing for exchange holidays.
 * Clamp calendar months at month end: one month before March 31 is February 28/29. */
export function calendarPerformance(candles: ClosingPrice[], maxGapDays = 5) {
  const changes: Partial<Record<Period, number>> = {}
  const rows = candles.filter(({ t, c }) => Number.isFinite(t) && Number.isFinite(c)).sort((a, b) => a.t - b.t)
  const latest = rows.at(-1)
  if (!latest) return changes
  const end = new Date(latest.t)
  const year = end.getUTCFullYear(), month = end.getUTCMonth(), day = end.getUTCDate()
  const monthBack = (months: number) => {
    const lastDay = new Date(Date.UTC(year, month - months + 1, 0)).getUTCDate()
    return Date.UTC(year, month - months, Math.min(day, lastDay))
  }
  const targets: Array<[Period, number]> = [
    ['1W', Date.UTC(year, month, day - 7)], ['1M', monthBack(1)], ['3M', monthBack(3)],
    ['6M', monthBack(6)], ['YTD', Date.UTC(year, 0, 0)], ['1Y', monthBack(12)],
  ]
  for (const [period, target] of targets) {
    const anchor = rows.findLast(({ t }) => t < target + dayMs)
    if (!anchor || anchor.c <= 0 || anchor.t < target - maxGapDays * dayMs) continue
    changes[period] = (latest.c - anchor.c) / anchor.c
  }
  return changes
}

export async function loadPerformance(asset: MarketAsset, signal: AbortSignal) {
  const series = await loadSeries(asset, { interval: '1d', limit: 380, visible: 380, yahoo: { fetch: '1d', days: 380 } }, signal)
  const changes = calendarPerformance(series.candles, asset.source === 'binance' ? 0 : 5)
  return { changes, date: series.candles.at(-1)!.t, source: series.source }
}
