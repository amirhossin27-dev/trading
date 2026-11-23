import { useEffect, useId, useState } from 'react'
import type { Language } from '../../types/platform'
import { localeFor } from '../overview/overviewCopy'
import type { MarketAsset } from './marketAssets'
import { loadMetrics, loadPerformance } from './marketStatisticsData'
import type { MarketMetrics, Metric, MetricId } from './marketStatisticsData'
import './marketStatistics.css'

const names: Record<MetricId, [string, string]> = {
  marketCap: ['Marktkapitalisierung', 'Market capitalization'], peRatio: ['KGV', 'P/E ratio'],
  dividendYield: ['Dividendenrendite', 'Dividend yield'], high24h: ['24h-Hoch', '24h high'],
  low24h: ['24h-Tief', '24h low'], volume24h: ['Volumen · 24h', 'Volume · 24h'],
  supply: ['Umlaufmenge', 'Circulating supply'], marketRank: ['Rang nach Marktkapitalisierung', 'Market cap rank'],
  allTimeHigh: ['Allzeithoch', 'All-time high'], priceBook: ['Kurs-Buchwert-Verhältnis', 'Price-to-book ratio'],
  priceSales: ['Kurs-Umsatz-Verhältnis', 'Price-to-sales ratio'], dilutedEps: ['Verwässertes Ergebnis je Aktie', 'Diluted earnings per share'],
  enterpriseValue: ['Unternehmenswert', 'Enterprise value'],
}
const primary: MetricId[] = ['peRatio', 'dividendYield', 'high24h', 'low24h', 'volume24h', 'supply']
const additional: MetricId[] = ['priceBook', 'priceSales', 'dilutedEps', 'enterpriseValue', 'marketRank', 'allTimeHigh']
const withUnit: MetricId[] = ['marketCap', 'volume24h', 'supply', 'enterpriseValue', 'high24h', 'low24h', 'dilutedEps', 'allTimeHigh']
const compact: MetricId[] = ['marketCap', 'volume24h', 'supply', 'enterpriseValue']

function formatMetric(id: MetricId, metric: Metric | undefined, locale: string) {
  if (!metric || !Number.isFinite(metric.value) || (withUnit.includes(id) && !metric.currency)) return
  if (id === 'dividendYield') return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 }).format(metric.value)
  const number = new Intl.NumberFormat(locale, compact.includes(id)
    ? { notation: 'compact', maximumFractionDigits: 2 }
    : Math.abs(metric.value) < 0.01 ? { maximumSignificantDigits: 4 } : { maximumFractionDigits: 2 })
  return withUnit.includes(id) ? `${number.format(metric.value)} ${metric.currency}` : number.format(metric.value)
}

function dateLabel(date: string | number | undefined, locale: string) {
  if (date === undefined || !Number.isFinite(new Date(date).getTime())) return ''
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(date))
}

function StatisticsBody({ asset, language }: { asset: MarketAsset; language: Language }) {
  const de = language === 'de'
  const locale = localeFor(language)
  const [metrics, setMetrics] = useState<MarketMetrics>()
  const [history, setHistory] = useState<Awaited<ReturnType<typeof loadPerformance>>>()
  const [metricsFailed, setMetricsFailed] = useState(false)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)])
    setMetrics(undefined)
    setHistory(undefined)
    setMetricsFailed(false)
    setHistoryFailed(false)
    loadMetrics(asset, signal).then(
      (data) => { if (!controller.signal.aborted) setMetrics(data) },
      () => { if (!controller.signal.aborted) setMetricsFailed(true) },
    )
    loadPerformance(asset, signal).then(
      (data) => { if (!controller.signal.aborted) setHistory(data) },
      () => { if (!controller.signal.aborted) setHistoryFailed(true) },
    )
    return () => controller.abort()
  }, [asset, attempt])

  const source = asset.source === 'binance' ? 'CoinGecko' : 'Yahoo Finance'
  const percent = new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2 })
  const row = (id: MetricId) => {
    const metric = metrics?.[id]
    const value = formatMetric(id, metric, locale)
    if (!value && id !== 'marketCap') return null
    const date = dateLabel(metric?.date, locale)
    return <div key={id}>
      <dt>{names[id][de ? 0 : 1]}</dt>
      <dd title={value ? [source, date].filter(Boolean).join(' · ') : undefined}>
        {value ?? (metrics === undefined && !metricsFailed ? '…' : de ? 'Keine Angabe' : 'Unavailable')}
        {id === 'marketCap' && value && date && <small className="stat-asof">{de ? 'Stand' : 'As of'} {date}</small>}
      </dd>
    </div>
  }
  const details = additional.map(row).filter(Boolean)
  const performance = Object.entries(history?.changes ?? {})
  return <>
    <p className="stat-name">{asset.name} · {asset.symbol}</p>
    <dl>{row('marketCap')}{primary.map(row)}</dl>
    {performance.length > 0 && <>
      <h3>Performance</h3>
      <div className="stat-perf" title={history && `${history.source} · ${dateLabel(history.date, locale)}`}>
        {performance.map(([period, value]) => <div key={period} className={value > 0 ? 'stat-gain' : value < 0 ? 'stat-loss' : undefined}>
          <strong>{percent.format(value)}</strong>
          <small>{de && period === '1Y' ? '1J' : period}</small>
        </div>)}
      </div>
    </>}
    {details.length > 0 && <details><summary>{de ? 'Weitere Marktdaten' : 'More market data'}</summary><dl>{details}</dl></details>}
    {metricsFailed && <p className="stat-status" role="status">{de ? 'Kennzahlen nicht verfügbar.' : 'Market metrics unavailable.'}</p>}
    {historyFailed && <p className="stat-status" role="status">{de ? 'Kursverlauf nicht verfügbar.' : 'Price history unavailable.'}</p>}
    {(metricsFailed || historyFailed) && <button className="stat-retry" type="button" onClick={() => setAttempt((value) => value + 1)}>{de ? 'Erneut versuchen' : 'Retry'}</button>}
  </>
}

export function MarketStatistics({ asset, language }: { asset: MarketAsset; language: Language }) {
  const [open, setOpen] = useState(true)
  const id = useId()
  const de = language === 'de'
  const title = de ? 'Statistiken' : 'Statistics'
  const toggle = de ? (open ? 'Statistiken einklappen' : 'Statistiken ausklappen') : (open ? 'Collapse statistics' : 'Expand statistics')
  return <aside className={`stat-side ${open ? 'expanded' : 'folded'}`} aria-label={title}>
    <button type="button" className="stat-toggle" aria-label={toggle} title={toggle} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 3v17h18M8 16v-4m5 4V7m5 9v-6" /></svg>
      {open && <>{title}<span aria-hidden="true">‹</span></>}
    </button>
    <div id={id} hidden={!open}>{open && <StatisticsBody key={asset.id} asset={asset} language={language} />}</div>
  </aside>
}
