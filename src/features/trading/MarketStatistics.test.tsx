import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { assetById } from './marketAssets'
import { MarketStatistics } from './MarketStatistics'
import { calendarPerformance } from './marketStatisticsData'

const btc = assetById('btc')!
const dax = assetById('yf:^GDAXI')!
const day = (text: string, c: number) => ({ t: Date.parse(text), c })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('uses the prior session at month end and the previous year end for YTD, and omits unsupported periods', () => {
  const dates = [day('2025-12-31', 80), day('2026-01-01', 90), day('2026-02-27', 100), day('2026-03-30', 105), day('2026-03-31', 120)]
  const performance = calendarPerformance(dates)
  expect(performance['1M']).toBeCloseTo(0.2)
  expect(performance.YTD).toBeCloseTo(0.5)
  expect(performance['1Y']).toBeUndefined()
  expect(performance['1W']).toBeUndefined()
})

it('shows CoinGecko market metrics, suppresses stock-only fields and keeps available statistics on history failure', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input) => String(input).includes('/coins/markets?')
    ? Response.json([{ id: 'bitcoin', market_cap: 1450000000000, high_24h: 78200, low_24h: null, total_volume: 4500000000, circulating_supply: 20000000 }])
    : new Response(null, { status: 503 })))
  const { container } = render(<MarketStatistics asset={btc} language="de" />)
  await screen.findByText('24h-Hoch')
  expect(container.querySelector('dt')?.textContent).toBe('Marktkapitalisierung')
  expect(container.querySelector('dd')?.textContent).toContain('USD')
  expect(screen.getByText('Volumen · 24h').nextElementSibling?.textContent).toContain('USD')
  expect(screen.queryByText('KGV')).toBeNull()
  expect(screen.queryByText('24h-Tief')).toBeNull()
  await screen.findByText('Kursverlauf nicht verfügbar.')
})

it('clears previous asset data, skips fundamentals for an index, and pauses requests while collapsed', async () => {
  const fetcher = vi.fn(async (input) => {
    const url = String(input)
    if (url.includes('/statistics?symbol=SAP.DE')) return Response.json({
      marketCap: { value: 220000000000, currency: 'EUR', date: '2026-11-20' },
      peRatio: { value: 22.1, currency: 'EUR', date: '2026-11-20' }, dividendYield: { value: 0.01, date: '2026-10-30' },
    })
    if (url.includes('/candles?')) return Response.json({ candles: [day('2026-03-24', 100), day('2026-03-31', 120)] })
    throw Error('Unexpected URL')
  })
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<MarketStatistics asset={assetById('yf:SAP.DE')!} language="en" />)
  await screen.findByText('P/E ratio')
  expect(screen.getByText('Market capitalization').nextElementSibling?.textContent).toContain('EUR')
  expect(screen.getByText('P/E ratio').nextElementSibling?.textContent).toBe('22.1')
  expect(screen.getByText(/As of.*20 Nov 2026/)).toBeTruthy()
  expect(screen.getByText('Dividend yield').nextElementSibling?.textContent).toContain('1%')
  fireEvent.click(screen.getByRole('button', { name: 'Collapse statistics' }))
  const calls = fetcher.mock.calls.length
  rerender(<MarketStatistics asset={dax} language="en" />)
  expect(fetcher.mock.calls.length).toBe(calls)
  fireEvent.click(screen.getByRole('button', { name: 'Expand statistics' }))
  expect(screen.queryByText('P/E ratio')).toBeNull()
  await waitFor(() => expect(screen.getByText('Market capitalization').nextElementSibling?.textContent).toBe('Unavailable'))
  await screen.findByText('1W')
  expect(fetcher.mock.calls.filter(([url]) => String(url).includes('/statistics?')).length).toBe(1)
})

it('requires a complete year even across leap day and a close on the target day for crypto', () => {
  const closes = [day('2023-02-28', 50), day('2024-02-21', 100), day('2024-02-29', 75)]
  const result = calendarPerformance(closes, 0)
  expect(result['1Y']).toBeCloseTo(0.5)
  expect(result['1W']).toBeUndefined()
  expect(calendarPerformance(closes.slice(1), 0)['1Y']).toBeUndefined()
})

it('does not present unknown capitalization or supply as a reported zero', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input) => String(input).includes('/coins/markets?')
    ? Response.json([{ id: 'bitcoin', market_cap: 0, circulating_supply: 0, total_volume: 0 }])
    : new Response(null, { status: 503 })))
  render(<MarketStatistics asset={btc} language="en" />)
  await screen.findByText('Volume · 24h')
  expect(screen.getByText('Market capitalization').nextElementSibling?.textContent).toBe('Unavailable')
  expect(screen.queryByText('Circulating supply')).toBeNull()
  expect(screen.getByText('Volume · 24h').nextElementSibling?.textContent).toBe('0 USD')
})
