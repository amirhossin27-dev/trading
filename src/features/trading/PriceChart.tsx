import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent, ReactNode } from 'react'
import { bollinger, distanceToSegment, ema, fibonacciLevels, fibonacciPrice, indexToTime, niceTicks, priceFormatter, rsi, sma, timeToIndex, timeTicks } from './chartMath'
import type { Candle, Series } from './chartMath'
import { lineVisible } from './lineStyle'
import type { LineStyle } from './lineStyle'
import { indicatorColors } from './indicatorColors'
import type { ChartKind } from './marketData'
import type { Drawing, IndicatorId } from './marketPrefs'

export type Tool = 'cursor' | 'trend' | 'hline' | 'fib' | 'measure'

export interface ChartLabels {
  open: string
  high: string
  low: string
  close: string
  volume: string
  indicators: Record<IndicatorId, string>
  bars: string
  zoomIn: string
  zoomOut: string
  zoomReset: string
  removeDrawing: string
  noVolume: string
  units: { day: string; hour: string; minute: string }
}

const AXIS_W = 62
const AXIS_H = 22
const PAD_L = 4
const PAD_T = 8
const GAP = 8
const SUB_HEIGHT = { volume: 46, rsi: 62 }
/** Empty candle slots right of the last candle. */
const MARGIN = 2
const MIN_COUNT = 8
const HIT_DISTANCE = 7
/** A finger that rests this long (ms) without moving shows the crosshair instead of panning. */
const HOLD_MS = 280
/** Movement (px) that turns a touch into a pan before the hold time is up. */
const SLOP = 8
const DOUBLE_TAP_MS = 320
/** Smallest gap (px) between two time labels. */
const LABEL_GAP = 6
/** A finger is wider than a mouse pointer: lines and their end points are easier to catch by touch. */
const TOUCH_HIT_DISTANCE = 14
const HANDLE_HIT = { mouse: 9, touch: 22 }
/** Dragging an axis by this many pixels stretches or compresses it by the factor e. */
const AXIS_DRAG = 220
const MIN_PRICE_SCALE = 0.05
const MAX_PRICE_SCALE = 20

interface View {
  count: number
  /** Candles the chart is scrolled back from the newest one. */
  shift: number
}

/**
 * The price axis as the user stretched or moved it, relative to the automatic range of the visible candles:
 * `scale` multiplies its height and `offset` moves its centre (in automatic heights). 1 and 0 mean automatic.
 */
interface PriceView {
  scale: number
  offset: number
}

const autoPrice: PriceView = { scale: 1, offset: 0 }

type Part = 'p1' | 'p2' | 'body'

/** A drawing being dragged: by an end point or as a whole. */
interface Edit {
  id: string
  part: Part
  start: { x: number; y: number }
  original: Drawing
  moved: boolean
  draft: Drawing | null
}

/** A finger or the mouse dragging the time axis (x) or the price axis (y). */
interface AxisDrag {
  axis: 'x' | 'y'
  pointerId: number
  touch: boolean
  start: { x: number; y: number }
  count: number
  shift: number
  scale: number
  moved: boolean
}

interface Anchor {
  t: number
  p: number
}

interface Pending {
  tool: Tool
  a: Anchor
}

interface Hold {
  start: { x: number; y: number }
  last: { x: number; y: number }
  mode: 'wait' | 'pan' | 'cross'
  sticky: boolean
  timer: number
}

interface Layout {
  from: number
  to: number
  step: number
  plotW: number
  mainTop: number
  mainH: number
  lo: number
  hi: number
}

interface PriceChartProps {
  candles: Candle[]
  kind: ChartKind
  /** Candles shown at first. */
  visible: number
  intervalMs: number
  indicators: IndicatorId[]
  hasVolume: boolean
  drawings: Drawing[]
  onDrawingsChange: (next: Drawing[]) => void
  /** Desktop standalone supports line configuration. */
  onEditDrawing?: (drawing: Drawing) => void
  tool: Tool
  onToolChange: (tool: Tool) => void
  locale: string
  labels: ChartLabels
  /** Fixed number of price decimals (currency pairs); otherwise the price decides. */
  digits?: number
  alarmTarget?: { price: number; label: string }
}

const day = 86_400_000

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function Badge({ x, y, text, anchor = 'middle', tone }: { x: number; y: number; text: string; anchor?: 'start' | 'middle' | 'end'; tone?: string }) {
  const width = text.length * 6.4 + 12
  const left = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2
  return (
    <g className="mk-badge" pointerEvents="none">
      <rect x={left} y={y - 9} width={width} height={18} rx={4} style={tone ? { fill: tone } : undefined} />
      <text x={left + width / 2} y={y + 4} textAnchor="middle">{text}</text>
    </g>
  )
}

function LineCaption({ style, x1, y1, x2, y2 }: { style: LineStyle; x1: number; y1: number; x2: number; y2: number }) {
  // Left and right follow the screen, including lines drawn backwards in time.
  const leftFirst = x1 <= x2
  const positions = { left: leftFirst ? 0 : 1, right: leftFirst ? 1 : 0, center: 0.5 }
  const fraction = positions[style.align]
  const x = x1 + (x2 - x1) * fraction + (style.align === 'left' ? 3 : style.align === 'right' ? -3 : 0)
  const y = y1 + (y2 - y1) * fraction
  const rows = style.text.split(/\r?\n/)
  const spacing = style.textSize * 1.2
  const firstY = style.vertical === 'below' ? y + style.textSize + 3 : y - 5 - (rows.length - 1) * spacing
  return (
    <text x={x} y={firstY} textAnchor={style.align === 'left' ? 'start' : style.align === 'right' ? 'end' : 'middle'}
      style={{ fill: style.textColor, fontSize: style.textSize, fontWeight: style.bold ? 'bold' : 'normal', fontStyle: style.italic ? 'italic' : 'normal' }}>
      {rows.length === 1 ? rows[0] : rows.map((row, index) => <tspan key={index} x={x} y={firstY + spacing * index}>{row}</tspan>)}
    </text>
  )
}

interface IndicatorData {
  sma20: Series | null
  sma50: Series | null
  ema21: Series | null
  bands: { middle: Series; upper: Series; lower: Series } | null
  rsi: Series | null
}

function linePath(values: Series, from: number, to: number, x: (index: number) => number, y: (value: number) => number) {
  let path = ''
  let open = false
  const start = Math.max(0, Math.floor(from) - 1)
  const end = Math.min(values.length - 1, Math.ceil(to) + 1)
  for (let i = start; i <= end; i += 1) {
    const value = values[i]
    if (value === null) {
      open = false
      continue
    }
    path += `${open ? 'L' : 'M'}${x(i).toFixed(1)} ${y(value).toFixed(1)}`
    open = true
  }
  return path
}

interface SeriesLayerProps extends Layout {
  candles: Candle[]
  kind: ChartKind
  data: IndicatorData
  showBands: boolean
  clipId: string
  gradientId: string
}

/** Candles or line plus the moving averages. Kept apart so that moving the crosshair does not redraw it. */
const SeriesLayer = memo(function SeriesLayer({ candles, kind, from, to, step, mainTop, mainH, lo, hi, data, showBands, clipId, gradientId }: SeriesLayerProps) {
  const x = (index: number) => PAD_L + (index - from + 0.5) * step
  const y = (value: number) => mainTop + ((hi - value) / (hi - lo)) * mainH
  const start = Math.max(0, Math.floor(from))
  const end = Math.min(candles.length - 1, Math.ceil(to))
  const bodyWidth = Math.max(1, Math.min(18, step * 0.68))

  let drawing: ReactNode
  if (kind === 'candles') {
    const items = []
    for (let i = start; i <= end; i += 1) {
      const candle = candles[i]
      const rising = candle.c >= candle.o
      const top = y(Math.max(candle.o, candle.c))
      const bottom = y(Math.min(candle.o, candle.c))
      items.push(
        <g key={candle.t} className={rising ? 'mk-candle is-up' : 'mk-candle is-down'}>
          <line x1={x(i)} x2={x(i)} y1={y(candle.h)} y2={y(candle.l)} />
          <rect x={x(i) - bodyWidth / 2} y={top} width={bodyWidth} height={Math.max(1, bottom - top)} />
        </g>,
      )
    }
    drawing = items
  } else {
    const closes: Series = candles.map((candle) => candle.c)
    const line = linePath(closes, from, to, x, y)
    const first = Math.max(0, Math.floor(from) - 1)
    const last = Math.min(candles.length - 1, Math.ceil(to) + 1)
    drawing = (
      <>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.26" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {line && <path d={`${line}L${x(last).toFixed(1)} ${mainTop + mainH}L${x(first).toFixed(1)} ${mainTop + mainH}Z`} fill={`url(#${gradientId})`} />}
        <path d={line} className="mk-line" />
      </>
    )
  }

  const overlay = (id: 'sma20' | 'sma50' | 'ema21', values: Series | null) => values && <path key={id} d={linePath(values, from, to, x, y)} className="mk-overlay" style={{ stroke: indicatorColors[id] }} />

  let bandArea = ''
  if (showBands && data.bands) {
    const upper = linePath(data.bands.upper, from, to, x, y)
    const lower: string[] = []
    for (let i = Math.min(candles.length - 1, Math.ceil(to) + 1); i >= Math.max(0, Math.floor(from) - 1); i -= 1) {
      const value = data.bands.lower[i]
      if (value !== null) lower.push(`L${x(i).toFixed(1)} ${y(value).toFixed(1)}`)
    }
    if (upper && lower.length > 0) bandArea = `${upper}${lower.join('')}Z`
  }

  return (
    <g clipPath={`url(#${clipId})`} className="mk-layer">
      {bandArea && <path d={bandArea} className="mk-band-fill" />}
      {showBands && data.bands && (
        <>
          <path d={linePath(data.bands.upper, from, to, x, y)} className="mk-band" />
          <path d={linePath(data.bands.lower, from, to, x, y)} className="mk-band" />
        </>
      )}
      {drawing}
      {overlay('sma20', data.sma20)}
      {overlay('sma50', data.sma50)}
      {overlay('ema21', data.ema21)}
    </g>
  )
})

interface SubPanelProps extends Layout {
  id: 'volume' | 'rsi'
  top: number
  height: number
  candles: Candle[]
  data: IndicatorData
  plotClipId: string
}

/** Volume bars or the RSI line. Its value label is drawn by the chart, so a moving crosshair leaves this layer alone. */
const SubPanel = memo(function SubPanel({ id, top, height, candles, from, to, step, plotW, data, plotClipId }: SubPanelProps) {
  const x = (position: number) => PAD_L + (position - from + 0.5) * step
  const start = Math.max(0, Math.floor(from))
  const end = Math.min(candles.length - 1, Math.ceil(to))
  const inner = { top: top + 14, height: height - 16 }
  const bodyWidth = Math.max(1, Math.min(18, step * 0.68))
  let content: ReactNode

  if (id === 'volume') {
    let max = 0
    for (let i = start; i <= end; i += 1) max = Math.max(max, candles[i].v)
    const bars = []
    for (let i = start; i <= end; i += 1) {
      const candle = candles[i]
      const barHeight = max > 0 ? (candle.v / max) * inner.height : 0
      bars.push(<rect key={candle.t} x={x(i) - bodyWidth / 2} y={inner.top + inner.height - barHeight} width={bodyWidth} height={Math.max(0, barHeight)} className={candle.c >= candle.o ? 'mk-vol is-up' : 'mk-vol is-down'} />)
    }
    content = bars
  } else {
    const series = data.rsi ?? []
    const y = (v: number) => inner.top + ((100 - v) / 100) * inner.height
    const path = linePath(series, from, to, x, y)
    content = (
      <>
        {[30, 70].map((level) => <line key={level} x1={PAD_L} x2={PAD_L + plotW} y1={y(level)} y2={y(level)} className="mk-rsi-level" />)}
        <path d={path} className="mk-overlay" style={{ stroke: indicatorColors.rsi }} />
        <text x={PAD_L + plotW + 8} y={y(70) + 4} className="mk-axis-text">70</text>
        <text x={PAD_L + plotW + 8} y={y(30) + 4} className="mk-axis-text">30</text>
      </>
    )
  }

  return (
    <g>
      <line x1={PAD_L} x2={PAD_L + plotW + AXIS_W} y1={top - GAP / 2} y2={top - GAP / 2} className="mk-panel-line" />
      <g clipPath={`url(#${plotClipId})`}>{content}</g>
    </g>
  )
})

export function PriceChart({ candles, kind, visible, intervalMs: candleMs, indicators, hasVolume, drawings, onDrawingsChange, onEditDrawing, tool, onToolChange, locale, labels, digits, alarmTarget }: PriceChartProps) {
  const gradientId = useId()
  const clipId = useId()
  const plotClipId = useId()
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 720, h: 340 })
  const [view, setView] = useState<View>(() => ({ count: Math.min(visible, candles.length) + MARGIN, shift: 0 }))
  const [hover, setHover] = useState<number | null>(null)
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [measure, setMeasure] = useState<{ a: Anchor; b: Anchor } | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [panning, setPanning] = useState(false)
  const [lastTool, setLastTool] = useState(tool)
  const [priceView, setPriceView] = useState<PriceView>(autoPrice)
  /** The dragged drawing as it looks right now; it replaces the stored one until the finger or mouse lets go. */
  const [draft, setDraft] = useState<Drawing | null>(null)
  /** What the mouse is over in the cursor tool, for the pointer shape. */
  const [grab, setGrab] = useState<Part | null>(null)
  const [scaling, setScaling] = useState<'x' | 'y' | null>(null)
  const editRef = useRef<Edit | null>(null)
  const axisRef = useRef<AxisDrag | null>(null)
  const axisTapRef = useRef<{ axis: 'x' | 'y'; time: number } | null>(null)
  const panRef = useRef<{ x: number; y: number; shift: number; offset: number } | null>(null)
  const lastPointerType = useRef('mouse')
  const downRef = useRef<{ x: number; y: number } | null>(null)
  const touchesRef = useRef(new Map<number, { x: number; y: number }>())
  const multiTouchRef = useRef(false)
  const touchPendingRef = useRef<Pending | null>(null)
  const touchBoxRef = useRef<DOMRect | null>(null)
  const pinchRef = useRef<{ distance: number; x: number; count: number; shift: number; plotW: number } | null>(null)
  /**
   * One finger in the cursor tool: it waits until it either moves (pan) or rests (crosshair). `sticky` is set when the crosshair
   * from an earlier hold is still shown: then moving the finger moves the crosshair and a tap hides it.
   */
  const holdRef = useRef<Hold | null>(null)
  const stickyRef = useRef(false)
  const tapRef = useRef<{ x: number; y: number; time: number } | null>(null)
  const hoverAtRef = useRef<(x: number) => number>(() => 0)

  // A half-finished drawing and the ruler disappear when another tool is chosen.
  if (lastTool !== tool) {
    setLastTool(tool)
    setPending(null)
    setMeasure(null)
    touchesRef.current.clear()
    pinchRef.current = null
    multiTouchRef.current = false
    touchPendingRef.current = null
    touchBoxRef.current = null
    panRef.current = null
    downRef.current = null
    stopHold()
    stickyRef.current = false
    editRef.current = null
    setDraft(null)
    setPanning(false)
  }

  const count = candles.length
  const times = useMemo(() => candles.map((candle) => candle.t), [candles])
  const showVolume = indicators.includes('volume') && hasVolume
  const showRsi = indicators.includes('rsi')
  const showBands = indicators.includes('bollinger')

  const data = useMemo<IndicatorData>(() => {
    const closes = candles.map((candle) => candle.c)
    return {
      sma20: indicators.includes('sma20') ? sma(closes, 20) : null,
      sma50: indicators.includes('sma50') ? sma(closes, 50) : null,
      ema21: indicators.includes('ema21') ? ema(closes, 21) : null,
      bands: indicators.includes('bollinger') ? bollinger(closes, 20, 2) : null,
      rsi: indicators.includes('rsi') ? rsi(closes, 14) : null,
    }
  }, [candles, indicators])

  // The chart fills its box; the box is measured so that candles, text and drawings keep their pixel size.
  useEffect(() => {
    const element = wrapRef.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      if (width > 0 && height > 0) setSize((current) => (Math.abs(current.w - width) < 0.5 && Math.abs(current.h - height) < 0.5 ? current : { w: width, h: height }))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (touchesRef.current.size || panRef.current || editRef.current || axisRef.current) cancelInteraction()
  }, [size.w, size.h])

  useEffect(() => () => stopHold(), [])

  // ---- geometry ----
  const panels: Array<{ id: 'volume' | 'rsi'; top: number; height: number }> = []
  const wanted = (showVolume ? SUB_HEIGHT.volume + GAP : 0) + (showRsi ? SUB_HEIGHT.rsi + GAP : 0)
  const fit = Math.min(1, (0.45 * (size.h - PAD_T - AXIS_H)) / (wanted || 1))
  const subTotal = Math.round(wanted * fit)
  const mainH = Math.max(90, size.h - PAD_T - AXIS_H - subTotal)
  let cursorTop = PAD_T + mainH + GAP
  for (const id of ['volume', 'rsi'] as const) {
    if ((id === 'volume' && !showVolume) || (id === 'rsi' && !showRsi)) continue
    const height = Math.round((SUB_HEIGHT[id] + GAP) * fit) - GAP
    panels.push({ id, top: cursorTop, height })
    cursorTop += height + GAP
  }
  const plotBottom = PAD_T + mainH + subTotal
  const plotW = Math.max(60, size.w - AXIS_W - PAD_L)
  const viewCount = clamp(view.count, MIN_COUNT, count + 10)
  const maxShift = Math.max(0, count + MARGIN - 6)
  const shift = clamp(view.shift, 0, maxShift)
  const to = count + MARGIN - shift
  const from = to - viewCount
  const step = plotW / viewCount
  const xOf = (index: number) => PAD_L + (index - from + 0.5) * step
  const indexAtX = (x: number) => (x - PAD_L) / step + from - 0.5

  let lo = Infinity
  let hi = -Infinity
  for (let i = Math.max(0, Math.floor(from)); i <= Math.min(count - 1, Math.ceil(to)); i += 1) {
    const candle = candles[i]
    lo = Math.min(lo, kind === 'candles' ? candle.l : candle.c)
    hi = Math.max(hi, kind === 'candles' ? candle.h : candle.c)
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0
    hi = 1
  }
  const padding = (hi - lo || Math.abs(hi) * 0.02 || 1) * 0.08
  lo -= padding
  hi += padding
  // A stretched or moved price axis keeps following the candles in time, so panning never loses them for good.
  const autoSpan = hi - lo
  const manualPrice = priceView.scale !== 1 || priceView.offset !== 0
  if (manualPrice) {
    const center = (lo + hi) / 2 + priceView.offset * autoSpan
    const span = autoSpan * priceView.scale
    lo = center - span / 2
    hi = center + span / 2
  }
  const layout: Layout = { from, to, step, plotW, mainTop: PAD_T, mainH, lo, hi }
  const yOf = (price: number) => PAD_T + ((hi - price) / (hi - lo)) * mainH
  const priceAtY = (y: number) => hi - ((y - PAD_T) / mainH) * (hi - lo)

  const last = candles[count - 1]
  const reference = last?.c ?? 1
  const fmt = useMemo(() => priceFormatter(locale, reference, {}, digits), [locale, reference, digits])
  const formatCompact = useMemo(() => {
    const formatter = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 2 })
    return (value: number) => formatter.format(value)
  }, [locale])
  const percent = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', signDisplay: 'always', minimumFractionDigits: 2, maximumFractionDigits: 2 }), [locale])

  const axisFormats = useMemo(() => ({
    time: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }),
    date: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }),
    day: new Intl.DateTimeFormat(locale, { day: 'numeric' }),
    month: new Intl.DateTimeFormat(locale, { month: 'short' }),
    year: new Intl.DateTimeFormat(locale, { year: 'numeric' }),
  }), [locale])
  const fullTime = useMemo(() => {
    if (candleMs < day) return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    if (candleMs > 20 * day) return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' })
    return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })
  }, [candleMs, locale])

  // ---- drawings in screen space ----
  const visibleDrawings = useMemo(() => onEditDrawing
    ? drawings.filter((drawing) => drawing.kind === 'fib' || lineVisible(drawing.style, candleMs))
    : drawings, [drawings, onEditDrawing, candleMs])

  function locate(drawing: Drawing) {
    return { x1: xOf(timeToIndex(times, drawing.t1)), y1: yOf(drawing.p1), x2: xOf(timeToIndex(times, drawing.t2)), y2: yOf(drawing.p2) }
  }

  function hits(drawing: Drawing, x: number, y: number, tolerance = HIT_DISTANCE) {
    const { x1, y1, x2, y2 } = locate(drawing)
    if (drawing.kind === 'hline') return Math.abs(y - y1) <= tolerance
    if (drawing.kind === 'trend') return distanceToSegment(x, y, x1, y1, x2, y2) <= tolerance
    if (x < Math.min(x1, x2) - tolerance) return false
    return fibonacciLevels.some((level) => Math.abs(y - yOf(fibonacciPrice(drawing.p1, drawing.p2, level))) <= tolerance)
      || distanceToSegment(x, y, x1, y1, x2, y2) <= tolerance
  }

  /** The drawing part under a point: an end point first (the selected drawing wins), otherwise the line itself. */
  function grabAt(x: number, y: number, touch: boolean): { drawing: Drawing; part: Part } | null {
    const ordered = [...visibleDrawings].reverse().sort((a, b) => Number(b.id === selectedId) - Number(a.id === selectedId))
    const reach = touch ? HANDLE_HIT.touch : HANDLE_HIT.mouse
    let best: { drawing: Drawing; part: Part; distance: number } | null = null
    for (const drawing of ordered) {
      if (drawing.kind === 'hline') continue
      const { x1, y1, x2, y2 } = locate(drawing)
      for (const [part, px, py] of [['p1', x1, y1], ['p2', x2, y2]] as const) {
        const distance = Math.hypot(x - px, y - py)
        if (distance <= reach && (!best || distance < best.distance - 0.5)) best = { drawing, part, distance }
      }
    }
    if (best) return { drawing: best.drawing, part: best.part }
    const tolerance = touch ? TOUCH_HIT_DISTANCE : HIT_DISTANCE
    const body = ordered.find((drawing) => hits(drawing, x, y, tolerance))
    return body ? { drawing: body, part: 'body' } : null
  }

  /** The drawing after its end point or the whole of it moved by (dx, dy) pixels on screen. */
  function movedDrawing(original: Drawing, part: Part, dx: number, dy: number): Drawing {
    const slide = (t: number, p: number) => ({ t: indexToTime(times, timeToIndex(times, t) + dx / step), p: priceAtY(yOf(p) + dy) })
    if (original.kind === 'hline') {
      const p = priceAtY(yOf(original.p1) + dy)
      return { ...original, p1: p, p2: p }
    }
    const first = part === 'p2' ? { t: original.t1, p: original.p1 } : slide(original.t1, original.p1)
    const second = part === 'p1' ? { t: original.t2, p: original.p2 } : slide(original.t2, original.p2)
    return { ...original, t1: first.t, p1: first.p, t2: second.t, p2: second.p }
  }

  const shownDrawings = draft ? visibleDrawings.map((item) => (item.id === draft.id ? draft : item)) : visibleDrawings
  const selected = shownDrawings.find((item) => item.id === selectedId) ?? null
  const activePending = pending && pending.tool === tool ? pending : null

  // ---- interaction ----
  function localPoint(event: MouseEvent<Element>) {
    const rect = svgRef.current?.getBoundingClientRect()
    return { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }
  }

  function anchorAt(point: { x: number; y: number }): Anchor {
    return { t: indexToTime(times, indexAtX(point.x)), p: priceAtY(point.y) }
  }

  function hoverIndexAt(x: number) {
    return clamp(Math.round(indexAtX(x)), 0, count - 1)
  }

  function setViewClamped(next: View) {
    setView({ count: clamp(next.count, MIN_COUNT, count + 10), shift: clamp(next.shift, 0, Math.max(0, count + MARGIN - 6)) })
  }

  function zoom(factor: number, atX: number) {
    const nextCount = clamp(viewCount * factor, MIN_COUNT, count + 10)
    const focus = indexAtX(atX)
    const nextFrom = focus + 0.5 - (atX - PAD_L) / (plotW / nextCount)
    setViewClamped({ count: nextCount, shift: count + MARGIN - (nextFrom + nextCount) })
  }

  function resetTime() {
    setView({ count: Math.min(visible, count) + MARGIN, shift: 0 })
  }

  function resetView() {
    resetTime()
    setPriceView(autoPrice)
  }

  /** Follows a dragging finger or mouse: always in time, and up and down too once the price axis was changed by hand. */
  function panTo(point: { x: number; y: number }) {
    const pan = panRef.current
    if (!pan) return
    setViewClamped({ count: viewCount, shift: pan.shift + (point.x - pan.x) / step })
    if (manualPrice) setPriceView((current) => ({ ...current, offset: pan.offset + ((point.y - pan.y) * current.scale) / mainH }))
  }

  function startPan(point: { x: number; y: number }) {
    panRef.current = { x: point.x, y: point.y, shift, offset: priceView.offset }
    setPanning(true)
  }

  function startEdit(grabbed: { drawing: Drawing; part: Part }, point: { x: number; y: number }) {
    editRef.current = { id: grabbed.drawing.id, part: grabbed.part, start: point, original: grabbed.drawing, moved: false, draft: null }
  }

  function dragEdit(point: { x: number; y: number }, slop: number) {
    const edit = editRef.current
    if (!edit) return
    const dx = point.x - edit.start.x
    const dy = point.y - edit.start.y
    if (!edit.moved && Math.hypot(dx, dy) <= slop) return
    edit.moved = true
    edit.draft = movedDrawing(edit.original, edit.part, dx, dy)
    setDraft(edit.draft)
  }

  function finishEdit() {
    const edit = editRef.current
    editRef.current = null
    setDraft(null)
    if (edit?.moved && edit.draft) {
      const next = edit.draft
      onDrawingsChange(drawings.map((item) => (item.id === next.id ? next : item)))
    }
  }

  function handleAxisDown(axis: 'x' | 'y', event: PointerEvent<SVGRectElement>) {
    if ((event.pointerType !== 'touch' && event.button !== 0) || count < 2 || axisRef.current || touchesRef.current.size || panRef.current || editRef.current) return
    capture(event)
    stopHold()
    hideCross()
    axisRef.current = { axis, pointerId: event.pointerId, touch: event.pointerType === 'touch', start: localPoint(event), count: viewCount, shift, scale: priceView.scale, moved: false }
  }

  function handleAxisMove(event: PointerEvent<SVGRectElement>) {
    const drag = axisRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const point = localPoint(event)
    const dx = point.x - drag.start.x
    const dy = point.y - drag.start.y
    if (!drag.moved && Math.hypot(dx, dy) <= (drag.touch ? 4 : 2)) return
    if (!drag.moved) setScaling(drag.axis)
    drag.moved = true
    // Time axis: drag right for wider candles, left for more of them; the newest candle keeps its place.
    if (drag.axis === 'x') setViewClamped({ count: drag.count * Math.exp(-dx / AXIS_DRAG), shift: drag.shift })
    // Price axis: drag down to compress, up to stretch, around the middle of the chart.
    else setPriceView((current) => ({ ...current, scale: clamp(drag.scale * Math.exp(dy / AXIS_DRAG), MIN_PRICE_SCALE, MAX_PRICE_SCALE) }))
  }

  function handleAxisUp(event: PointerEvent<SVGRectElement>) {
    const drag = axisRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    axisRef.current = null
    setScaling(null)
    capture(event, true)
    if (drag.moved) return
    // A double tap on an axis puts just that axis back to automatic.
    const now = Date.now()
    const tap = axisTapRef.current
    if (tap && tap.axis === drag.axis && now - tap.time < DOUBLE_TAP_MS) {
      axisTapRef.current = null
      if (drag.axis === 'x') resetTime()
      else setPriceView(autoPrice)
    } else axisTapRef.current = { axis: drag.axis, time: now }
  }

  function handleAxisCancel(event: PointerEvent<SVGRectElement>) {
    if (axisRef.current?.pointerId !== event.pointerId) return
    axisRef.current = null
    setScaling(null)
  }

  /** The ruler is always exactly vertical: it measures price from its first point, at that point's time. */
  function ruler(a: Anchor, b: Anchor) {
    return { a, b: { t: a.t, p: b.p } }
  }

  function finishDrawing(kindOfDrawing: 'trend' | 'fib', a: Anchor, b: Anchor) {
    const first = { x: xOf(timeToIndex(times, a.t)), y: yOf(a.p) }
    const second = { x: xOf(timeToIndex(times, b.t)), y: yOf(b.p) }
    setPending(null)
    onToolChange('cursor')
    if (Math.hypot(first.x - second.x, first.y - second.y) < 4) return
    const created: Drawing = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: kindOfDrawing, t1: a.t, p1: a.p, t2: b.t, p2: b.p }
    onDrawingsChange([...drawings, created])
    setSelectedId(created.id)
  }

  function capture(event: PointerEvent<SVGRectElement>, release = false) {
    try {
      if (release) event.currentTarget.releasePointerCapture(event.pointerId)
      else event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // Capture is unavailable in some hosts; interaction still works inside the chart.
    }
  }

  function beginPinch() {
    const [a, b] = [...touchesRef.current.values()]
    if (!a || !b) return
    pinchRef.current = { distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), x: (a.x + b.x) / 2, count: viewCount, shift, plotW }
  }

  function handleCancel(event: PointerEvent<SVGRectElement>) {
    // A normal release also dispatches lostpointercapture, after this pointer was removed.
    if (event.pointerType === 'touch' && !touchesRef.current.has(event.pointerId)) return
    cancelInteraction()
  }

  function stopHold() {
    const hold = holdRef.current
    if (hold) window.clearTimeout(hold.timer)
    holdRef.current = null
  }

  /** Shows the crosshair at a finger, without moving the chart. */
  function showCross(point: { x: number; y: number }) {
    setPointer(point)
    setHover(hoverAtRef.current(point.x))
  }

  function hideCross() {
    stickyRef.current = false
    setPointer(null)
    setHover(null)
  }

  function cancelInteraction() {
    stopHold()
    stickyRef.current = false
    touchesRef.current.clear()
    pinchRef.current = null
    multiTouchRef.current = false
    touchPendingRef.current = null
    touchBoxRef.current = null
    panRef.current = null
    downRef.current = null
    editRef.current = null
    axisRef.current = null
    setDraft(null)
    setScaling(null)
    setPending(null)
    setPanning(false)
    setPointer(null)
    setHover(null)
  }

  function handleDoubleClick(event: MouseEvent<SVGRectElement>) {
    if (tool !== 'cursor' || lastPointerType.current === 'touch') return
    if (!onEditDrawing) {
      if (!selected) resetView()
      return
    }
    const { x, y } = localPoint(event)
    const hit = y >= PAD_T && y <= PAD_T + mainH ? grabAt(x, y, false) : null
    if (hit) {
      if (hit.drawing.kind !== 'fib') {
        setSelectedId(hit.drawing.id)
        onEditDrawing(hit.drawing)
      }
    } else resetView()
  }

  function handleDown(event: PointerEvent<SVGRectElement>) {
    lastPointerType.current = event.pointerType
    if ((event.pointerType !== 'touch' && event.button !== 0) || count < 2 || axisRef.current) return
    const point = localPoint(event)
    if (event.pointerType === 'touch') {
      capture(event)
      if (!touchesRef.current.size) touchBoxRef.current = svgRef.current?.getBoundingClientRect() ?? null
      touchesRef.current.set(event.pointerId, point)
      if (touchesRef.current.size >= 2) {
        if (touchesRef.current.size === 2) beginPinch()
        stopHold()
        stickyRef.current = false
        multiTouchRef.current = true
        touchPendingRef.current = null
        panRef.current = null
        downRef.current = null
        // A second finger zooms instead: a line that was being dragged goes back to where it was.
        editRef.current = null
        setDraft(null)
        setPending(null)
        setMeasure(null)
        setSelectedId(null)
        setPointer(null)
        setHover(null)
        setPanning(true)
        return
      }
      // Touch drawings commit on release, so a second finger can safely start zooming.
      if (tool !== 'cursor') {
        downRef.current = point
        touchPendingRef.current = activePending
        if (tool !== 'hline' && !activePending && point.y >= PAD_T && point.y <= PAD_T + mainH) {
          setMeasure(null)
          setPending({ tool, a: anchorAt(point) })
        }
        return
      }
      const inMainArea = point.y >= PAD_T && point.y <= PAD_T + mainH
      const grabbed = inMainArea && !stickyRef.current ? grabAt(point.x, point.y, true) : null
      setSelectedId(grabbed?.drawing.id ?? null)
      stopHold()
      // A finger on a line selects it and, once it moves, drags the line or the end point it holds.
      if (grabbed) {
        startEdit(grabbed, point)
        return
      }
      const sticky = stickyRef.current
      const hold: Hold = { start: point, last: point, mode: 'wait', sticky, timer: 0 }
      hold.timer = sticky ? 0 : window.setTimeout(() => {
        const current = holdRef.current
        if (current !== hold || current.mode !== 'wait') return
        current.mode = 'cross'
        showCross(current.last)
      }, HOLD_MS)
      holdRef.current = hold
      return
    }
    downRef.current = point
    const inMain = point.y >= PAD_T && point.y <= PAD_T + mainH

    if (tool === 'cursor') {
      const grabbed = inMain ? grabAt(point.x, point.y, false) : null
      setSelectedId(grabbed?.drawing.id ?? null)
      if (grabbed) startEdit(grabbed, point)
      else startPan(point)
      capture(event)
      return
    }
    if (!inMain) return
    const anchor = anchorAt(point)
    if (tool === 'hline') {
      const created: Drawing = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: 'hline', t1: anchor.t, p1: anchor.p, t2: anchor.t, p2: anchor.p }
      onDrawingsChange([...drawings, created])
      setSelectedId(created.id)
      onToolChange('cursor')
      return
    }
    if (tool === 'measure') {
      if (activePending) {
        setMeasure(ruler(activePending.a, anchor))
        setPending(null)
      } else {
        setMeasure(null)
        setPending({ tool, a: anchor })
      }
      return
    }
    if (activePending) finishDrawing(tool, activePending.a, anchor)
    else setPending({ tool, a: anchor })
  }

  function handleMove(event: PointerEvent<SVGRectElement>) {
    if (count < 2) return
    const point = localPoint(event)
    if (event.pointerType === 'touch') {
      if (!touchesRef.current.has(event.pointerId)) return
      const box = svgRef.current?.getBoundingClientRect()
      const startBox = touchBoxRef.current
      if (box && startBox && (box.left !== startBox.left || box.top !== startBox.top || box.width !== startBox.width || box.height !== startBox.height)) {
        cancelInteraction()
        return
      }
      touchesRef.current.set(event.pointerId, point)
      const pinch = pinchRef.current
      if (pinch) {
        const [a, b] = [...touchesRef.current.values()]
        if (!a || !b) return
        if (pinch.plotW !== plotW) { cancelInteraction(); return }
        const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y))
        const nextCount = clamp(pinch.count * pinch.distance / distance, MIN_COUNT, count + 10)
        const focus = count + MARGIN - pinch.shift - pinch.count + (pinch.x - PAD_L) / plotW * pinch.count
        const nextFrom = focus - ((a.x + b.x) / 2 - PAD_L) / plotW * nextCount
        setViewClamped({ count: nextCount, shift: count + MARGIN - nextFrom - nextCount })
        return
      }
      if (editRef.current) {
        dragEdit(point, SLOP)
        return
      }
      const hold = holdRef.current
      if (hold) {
        hold.last = point
        if (hold.mode === 'wait' && Math.hypot(point.x - hold.start.x, point.y - hold.start.y) > SLOP) {
          window.clearTimeout(hold.timer)
          if (hold.sticky) hold.mode = 'cross'
          // The chart follows the finger from where it first touched.
          else {
            hold.mode = 'pan'
            startPan(hold.start)
          }
        }
        if (hold.mode === 'cross') {
          showCross(point)
          return
        }
      }
      // No crosshair while a finger pans: it would jump around under the finger.
      if (panRef.current) panTo(point)
      else if (tool !== 'cursor') {
        setPointer(point)
        setHover(hoverIndexAt(point.x))
      }
      return
    }
    setPointer(point)
    setHover(hoverIndexAt(point.x))
    if (editRef.current) {
      dragEdit(point, 2)
      return
    }
    if (panRef.current) panTo(point)
    else if (tool === 'cursor' && event.buttons === 0) {
      const over = point.y >= PAD_T && point.y <= PAD_T + mainH ? grabAt(point.x, point.y, false) : null
      setGrab(over?.part ?? null)
    }
  }

  function handleUp(event: PointerEvent<SVGRectElement>) {
    const point = localPoint(event)
    if (event.pointerType === 'touch') {
      if (!touchesRef.current.delete(event.pointerId)) return
      if (multiTouchRef.current) {
        downRef.current = null
        pinchRef.current = null
        panRef.current = null
        if (touchesRef.current.size >= 2) beginPinch()
        else {
          const [remaining] = touchesRef.current.values()
          if (remaining && tool === 'cursor') panRef.current = { x: remaining.x, y: remaining.y, shift, offset: priceView.offset }
          setPanning(Boolean(remaining && tool === 'cursor'))
          if (!remaining) multiTouchRef.current = false
        }
        capture(event, true)
        return
      }
      const hold = holdRef.current
      stopHold()
      if (tool === 'cursor') {
        touchBoxRef.current = null
        downRef.current = null
        panRef.current = null
        setPanning(false)
        capture(event, true)
        if (editRef.current) {
          finishEdit()
          return
        }
        if (hold?.mode === 'cross') {
          // The crosshair stays where the finger left it; a tap hides it again.
          stickyRef.current = true
          return
        }
        hideCross()
        if (hold?.mode === 'wait' && !hold.sticky) {
          const now = Date.now()
          const tap = tapRef.current
          if (tap && now - tap.time < DOUBLE_TAP_MS && Math.hypot(point.x - tap.x, point.y - tap.y) < 30) {
            tapRef.current = null
            resetView()
          } else tapRef.current = { x: point.x, y: point.y, time: now }
        }
        return
      }
      const down = downRef.current
      const previousPending = touchPendingRef.current
      touchPendingRef.current = null
      touchBoxRef.current = null
      downRef.current = null
      panRef.current = null
      setPanning(false)
      setPointer(null)
      setHover(null)
      capture(event, true)
      if (!down || count < 2) return
      if (down.y < PAD_T || down.y > PAD_T + mainH || point.y < PAD_T || point.y > PAD_T + mainH) return
      const anchor = anchorAt(point)
      if (tool === 'hline') {
        const created: Drawing = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, kind: 'hline', t1: anchor.t, p1: anchor.p, t2: anchor.t, p2: anchor.p }
        onDrawingsChange([...drawings, created])
        setSelectedId(created.id)
        onToolChange('cursor')
      } else if (previousPending || Math.hypot(point.x - down.x, point.y - down.y) > 8) {
        const a = previousPending?.a ?? anchorAt(down)
        if (tool === 'measure') {
          setMeasure(ruler(a, anchor))
          setPending(null)
        } else finishDrawing(tool, a, anchor)
      } else {
        setMeasure(null)
        setPending({ tool, a: anchor })
      }
      return
    }
    if (editRef.current) {
      finishEdit()
      downRef.current = null
      capture(event, true)
      return
    }
    if (panRef.current) {
      panRef.current = null
      setPanning(false)
      capture(event, true)
    }
    // Press, drag and release also draws a line (besides two separate clicks).
    const down = downRef.current
    downRef.current = null
    if (down && activePending && (tool === 'trend' || tool === 'fib' || tool === 'measure') && Math.hypot(point.x - down.x, point.y - down.y) > 8) {
      const anchor = anchorAt(point)
      if (tool === 'measure') {
        setMeasure(ruler(activePending.a, anchor))
        setPending(null)
      } else {
        finishDrawing(tool, activePending.a, anchor)
      }
    }
  }

  function handleLeave(event: PointerEvent<SVGRectElement>) {
    // A lifted finger also "leaves"; the touch crosshair is ended by a tap instead.
    if (event.pointerType === 'touch' || panRef.current || editRef.current) return
    setPointer(null)
    setHover(null)
    setGrab(null)
  }

  function removeDrawing(id: string) {
    onDrawingsChange(drawings.filter((item) => item.id !== id))
    setSelectedId(null)
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      setPending(null)
      setMeasure(null)
      setSelectedId(null)
      if (tool !== 'cursor') onToolChange('cursor')
      return
    }
    if (event.key === 'Enter' && tool === 'cursor' && selected && selected.kind !== 'fib' && onEditDrawing) {
      event.preventDefault()
      onEditDrawing(selected)
      return
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && selected) {
      event.preventDefault()
      removeDrawing(selected.id)
      return
    }
    // The selected line also moves with the arrow keys up and down.
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && selected) {
      event.preventDefault()
      const next = movedDrawing(selected, 'body', 0, event.key === 'ArrowUp' ? -4 : 4)
      onDrawingsChange(drawings.map((item) => (item.id === next.id ? next : item)))
      return
    }
    if (count < 2) return
    const lastIndex = count - 1
    const stepSize = Math.max(1, Math.round(viewCount / 40))
    const keys: Record<string, number> = { ArrowLeft: (hover ?? lastIndex) - stepSize, ArrowRight: (hover ?? lastIndex) + stepSize, Home: 0, End: lastIndex }
    if (!(event.key in keys)) return
    event.preventDefault()
    setHover(clamp(keys[event.key], 0, lastIndex))
    setPointer(null)
  }

  // Mouse wheel zooms around the pointer. React attaches wheel listeners as passive, so this one is added by hand.
  const wheelRef = useRef<(event: WheelEvent) => void>(() => undefined)
  useEffect(() => {
    hoverAtRef.current = hoverIndexAt
    wheelRef.current = (event: WheelEvent) => {
      const rect = svgRef.current?.getBoundingClientRect()
      if (!rect || count < 2) return
      event.preventDefault()
      zoom(event.deltaY > 0 ? 1.18 : 1 / 1.18, event.clientX - rect.left)
    }
  })
  useEffect(() => {
    const element = wrapRef.current
    if (!element) return undefined
    const listener = (event: WheelEvent) => wheelRef.current(event)
    element.addEventListener('wheel', listener, { passive: false })
    return () => element.removeEventListener('wheel', listener)
  }, [])

  // ---- render pieces ----
  // ---- zoom buttons: a slim column over the price axis, at the bottom of the price pane ----
  const zoomButton = clamp(Math.floor((mainH - 16) / 3), 24, 34)
  const zoomH = zoomButton * 3 + 6
  const lastY = last ? clamp(yOf(last.c), PAD_T + 9, PAD_T + mainH - 9) : null
  const zoomLow = PAD_T + mainH - zoomH - 4
  // The current price stays readable: when its badge sits where the buttons are, they move to the top.
  const zoomTop = lastY !== null && lastY > zoomLow - 12 && lastY < zoomLow + zoomH + 12 ? PAD_T + 4 : zoomLow
  const underZoom = (y: number) => y > zoomTop - 9 && y < zoomTop + zoomH + 9
  const viewChanged = Math.abs(viewCount - (Math.min(visible, count) + MARGIN)) > 0.01 || shift > 0.01 || manualPrice

  const priceTicks = niceTicks(lo, hi, Math.max(2, Math.floor(mainH / 48)))
  const axis = timeTicks(indexToTime(times, from), indexToTime(times, to), Math.max(2, Math.floor(plotW / 42)))
  const timeLabels = (() => {
    const candidates = axis.ticks
      .map((t) => {
        const date = new Date(t)
        const newDay = date.getHours() === 0 && date.getMinutes() === 0
        const newMonth = newDay && date.getDate() === 1
        const newYear = newMonth && date.getMonth() === 0
        let label: string
        let rank: number
        if (newYear && axis.unit !== 'minutes') {
          label = axisFormats.year.format(date)
          rank = 3
        } else if (axis.unit === 'months' || (axis.unit === 'days' && newMonth)) {
          label = axisFormats.month.format(date)
          rank = 2
        } else if (axis.unit === 'days') {
          label = axisFormats.day.format(date)
          rank = 0
        } else if (newDay) {
          label = axisFormats.date.format(date)
          rank = 1
        } else {
          label = axisFormats.time.format(date)
          rank = 0
        }
        return { t, x: xOf(timeToIndex(times, t)), label, rank, half: label.length * 2.9 + 1 }
      })
      // labels close to the edges would be cut off
      .filter((tick) => tick.x - tick.half > PAD_L + 2 && tick.x + tick.half < PAD_L + plotW - 2)
    // Month and year labels win when two labels would touch.
    const kept: typeof candidates = []
    for (const tick of [...candidates].sort((a, b) => b.rank - a.rank || a.t - b.t)) {
      if (kept.every((other) => Math.abs(other.x - tick.x) >= other.half + tick.half + LABEL_GAP)) kept.push(tick)
    }
    return kept.sort((a, b) => a.t - b.t)
  })()

  const active = hover !== null ? Math.min(hover, count - 1) : count - 1
  const shown = candles[active]
  const previousClose = active > 0 ? candles[active - 1].c : shown?.o
  const shownChange = shown && previousClose ? (shown.c - previousClose) / previousClose : 0
  const lastRising = last ? last.c >= last.o : true

  function renderDrawing(drawing: Drawing, preview = false) {
    const { x1, y1, x2, y2 } = locate(drawing)
    const isSelected = drawing.id === selectedId
    const isDragged = drawing.id === draft?.id
    const className = `mk-drawing is-${drawing.kind}${isSelected ? ' is-selected' : ''}${preview ? ' is-preview' : ''}${isDragged ? ' is-dragged' : ''}`
    const style = onEditDrawing && drawing.kind !== 'fib' ? drawing.style : undefined
    // A selected line shows larger end points: they can be dragged.
    const handle = (cx: number, cy: number) => <circle cx={cx} cy={cy} r={isSelected ? 5.5 : 3} className={isSelected ? 'mk-handle' : undefined} style={style ? { stroke: style.color } : undefined} />
    if (drawing.kind !== 'fib') {
      const horizontal = drawing.kind === 'hline'
      const startX = horizontal ? PAD_L : x1
      const endX = horizontal ? PAD_L + plotW : x2
      const endY = horizontal ? y1 : y2
      return (
        <g key={drawing.id} className={className}>
          <line x1={startX} x2={endX} y1={y1} y2={endY} style={style && {
            stroke: style.color, strokeWidth: style.width, opacity: style.opacity / 100,
            strokeDasharray: style.dash === 'dashed' ? '8 5' : style.dash === 'dotted' ? '2 4' : undefined,
          }} />
          {style?.text && <LineCaption style={style} x1={startX} y1={y1} x2={endX} y2={endY} />}
          {horizontal ? isSelected && handle(PAD_L + plotW / 2, y1) : <>{handle(x1, y1)}{handle(x2, y2)}</>}
          {horizontal && !onEditDrawing && <Badge x={PAD_L + plotW + 4} y={y1} text={fmt.format(drawing.p1)} anchor="start" tone="var(--accent)" />}
        </g>
      )
    }
    const left = Math.min(x1, x2)
    return (
      <g key={drawing.id} className={className}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} className="mk-fib-guide" />
        {fibonacciLevels.map((level) => {
          const price = fibonacciPrice(drawing.p1, drawing.p2, level)
          const levelY = yOf(price)
          return (
            <g key={level}>
              <line x1={left} x2={PAD_L + plotW} y1={levelY} y2={levelY} />
              <text x={Math.max(left, PAD_L) + 4} y={levelY - 4} className="mk-fib-label">{(level * 100).toFixed(level === 0 || level === 1 || level === 0.5 ? 0 : 1)}% · {fmt.format(price)}</text>
            </g>
          )
        })}
        {handle(x1, y1)}
        {handle(x2, y2)}
      </g>
    )
  }

  function removeHandlePosition(drawing: Drawing) {
    const { x1, y1, x2, y2 } = locate(drawing)
    const x = drawing.kind === 'hline' ? PAD_L + 28 : (x1 + x2) / 2
    const y = drawing.kind === 'hline' ? y1 : drawing.kind === 'trend' ? (y1 + y2) / 2 : Math.min(y1, y2)
    // Beside the line, at a right angle to it, so that a finger grabbing the line to move it never lands on the delete button.
    const length = Math.hypot(x2 - x1, y2 - y1)
    let nx = drawing.kind === 'trend' && length > 0 ? (y2 - y1) / length : 0
    let ny = drawing.kind === 'trend' && length > 0 ? -(x2 - x1) / length : -1
    if (ny > 0) {
      nx = -nx
      ny = -ny
    }
    const away = 30
    // Below the line when there is no room above it.
    if (y + ny * away - 12 < PAD_T) {
      nx = -nx
      ny = -ny
    }
    return { left: clamp(x + nx * away, PAD_L + 14, PAD_L + plotW - 14), top: clamp(y + ny * away - 12, PAD_T, PAD_T + mainH - 24) }
  }

  const measureLine = measure ?? (activePending && tool === 'measure' && pointer ? ruler(activePending.a, anchorAt(pointer)) : null)
  const measureLayer = measureLine && (() => {
    // Exactly vertical: one time, two prices.
    const x = xOf(timeToIndex(times, measureLine.a.t))
    const ay = yOf(measureLine.a.p)
    const by = yOf(measureLine.b.p)
    const delta = measureLine.b.p - measureLine.a.p
    const ratio = measureLine.a.p !== 0 ? delta / measureLine.a.p : 0
    const text = `${percent.format(ratio).replace('-', '−')} · ${delta >= 0 ? '+' : '−'}${fmt.format(Math.abs(delta))}`
    const width = text.length * 6.2 + 14
    const right = x + 10 + width <= PAD_L + plotW - 2
    const boxX = right ? x + 10 : clamp(x - 10 - width, PAD_L + 2, PAD_L + plotW - width - 2)
    const boxY = clamp(by - 10, PAD_T + 2, PAD_T + mainH - 22)
    const arrow = by < ay ? 1 : -1
    return (
      <g className={`mk-measure ${delta >= 0 ? 'is-up' : 'is-down'}`} pointerEvents="none">
        <rect x={x - 7} y={Math.min(ay, by)} width={14} height={Math.abs(by - ay)} className="mk-measure-area" />
        <line x1={x} y1={ay} x2={x} y2={by} />
        <line x1={x - 7} y1={ay} x2={x + 7} y2={ay} />
        <line x1={x - 7} y1={by} x2={x + 7} y2={by} />
        {Math.abs(by - ay) > 10 && <path d={`M${x - 4} ${by + arrow * 6}L${x} ${by}L${x + 4} ${by + arrow * 6}`} className="mk-measure-arrow" />}
        <rect x={boxX} y={boxY} width={width} height={20} rx={5} className="mk-measure-box" />
        <text x={boxX + width / 2} y={boxY + 14} textAnchor="middle">{text}</text>
      </g>
    )
  })()

  const previewDrawing: Drawing | null = activePending && pointer && (tool === 'trend' || tool === 'fib')
    ? { id: 'preview', kind: tool, t1: activePending.a.t, p1: activePending.a.p, t2: anchorAt(pointer).t, p2: anchorAt(pointer).p }
    : null

  const crossX = hover !== null ? xOf(hover) : pointer ? xOf(hoverIndexAt(pointer.x)) : null
  const inMain = pointer !== null && pointer.y >= PAD_T && pointer.y <= PAD_T + mainH
  const crossPrice = pointer && inMain ? priceAtY(pointer.y) : null
  const indicatorList = (['sma20', 'sma50', 'ema21'] as const).filter((id) => indicators.includes(id))
  const valueOf = (series: Series | null | undefined) => {
    const value = series?.[active]
    return value === null || value === undefined ? '–' : fmt.format(value)
  }
  const seriesById: Record<'sma20' | 'sma50' | 'ema21', Series | null> = { sma20: data.sma20, sma50: data.sma50, ema21: data.ema21 }
  const panelValue = (id: 'volume' | 'rsi') => {
    if (id === 'volume') return formatCompact(shown?.v ?? 0)
    const value = data.rsi?.[active]
    return value === null || value === undefined ? '–' : value.toFixed(1)
  }
  const crossCoversZoom = crossPrice !== null && pointer !== null && underZoom(pointer.y)

  return (
    <div className={`mk-chart${tool !== 'cursor' ? ' is-drawing' : ''}${panning ? ' is-panning' : ''}${draft || (grab && tool === 'cursor') ? ' is-over-drawing' : ''}${scaling ? ` is-scaling-${scaling}` : ''}`} ref={wrapRef}>
      <div className="mk-chart-focus" role="img" aria-label={`${labels.close}: ${last ? fmt.format(last.c) : '–'}`} tabIndex={0} aria-keyshortcuts={onEditDrawing && selected && selected.kind !== 'fib' ? 'Enter' : undefined} onKeyDown={handleKey} onBlur={() => { setHover(null); setPointer(null) }}>
        <svg ref={svgRef} width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden="true">
          <defs>
            <clipPath id={clipId}><rect x={PAD_L} y={PAD_T} width={plotW} height={mainH} /></clipPath>
            <clipPath id={plotClipId}><rect x={PAD_L} y={0} width={plotW} height={size.h} /></clipPath>
          </defs>

          {priceTicks.map((tick) => (
            <g key={tick} pointerEvents="none">
              <line x1={PAD_L} x2={PAD_L + plotW} y1={yOf(tick)} y2={yOf(tick)} className="mk-grid" />
              {!underZoom(yOf(tick)) && <text x={PAD_L + plotW + 8} y={yOf(tick) + 4} className="mk-axis-text">{fmt.format(tick)}</text>}
            </g>
          ))}
          {timeLabels.map((tick) => (
            <g key={tick.t} pointerEvents="none">
              <line x1={tick.x} x2={tick.x} y1={PAD_T} y2={plotBottom} className="mk-grid is-vertical" />
              <text x={tick.x} y={size.h - 6} textAnchor="middle" className={`mk-axis-text${tick.rank > 0 ? ' is-major' : ''}`}>{tick.label}</text>
            </g>
          ))}

          {count >= 2 && <SeriesLayer {...layout} candles={candles} kind={kind} data={data} showBands={showBands} clipId={clipId} gradientId={gradientId} />}
          {panels.map((panel) => (
            <g key={panel.id}>
              <SubPanel {...layout} id={panel.id} top={panel.top} height={panel.height} candles={candles} data={data} plotClipId={plotClipId} />
              <text x={PAD_L + 6} y={panel.top + 9} className="mk-panel-label">{panel.id === 'volume' ? labels.volume : labels.indicators.rsi} <tspan className="mk-panel-value">{panelValue(panel.id)}</tspan></text>
            </g>
          ))}

          {last && (
            <g pointerEvents="none" className={`mk-last ${kind === 'candles' ? (lastRising ? 'is-up' : 'is-down') : ''}`}>
              <line x1={PAD_L} x2={PAD_L + plotW} y1={clamp(yOf(last.c), PAD_T, PAD_T + mainH)} y2={clamp(yOf(last.c), PAD_T, PAD_T + mainH)} />
              <Badge x={PAD_L + plotW + 4} y={clamp(yOf(last.c), PAD_T + 9, PAD_T + mainH - 9)} text={fmt.format(last.c)} anchor="start" tone="currentColor" />
            </g>
          )}

          {alarmTarget && Number.isFinite(alarmTarget.price) && <g className="mk-alarm-target" pointerEvents="none" style={{ color: '#d43248' }}>
            <line x1={PAD_L} x2={PAD_L + plotW} y1={clamp(yOf(alarmTarget.price), PAD_T + 10, PAD_T + mainH - 10)} y2={clamp(yOf(alarmTarget.price), PAD_T + 10, PAD_T + mainH - 10)} stroke="currentColor" strokeWidth={1.5} strokeDasharray="5 4" />
            <Badge x={PAD_L + 8} y={clamp(yOf(alarmTarget.price), PAD_T + 10, PAD_T + mainH - 10)} text={`${alarmTarget.price > hi ? '↑ ' : alarmTarget.price < lo ? '↓ ' : ''}${alarmTarget.label}`} anchor="start" tone="#b9233a" />
          </g>}

          <g clipPath={`url(#${clipId})`} pointerEvents="none">
            {shownDrawings.map((drawing) => renderDrawing(drawing))}
            {previewDrawing && renderDrawing(previewDrawing, true)}
            {measureLayer}
          </g>

          {onEditDrawing && shownDrawings.map((drawing) => {
            if (drawing.kind === 'fib' || !(drawing.style?.badge ?? (drawing.kind === 'hline'))) return null
            const price = drawing.kind === 'hline' ? drawing.p1 : drawing.p2
            const y = yOf(price)
            if (y < PAD_T || y > PAD_T + mainH) return null
            return <Badge key={drawing.id} x={PAD_L + plotW + 4} y={y} text={fmt.format(price)} anchor="start" tone={drawing.style?.color ?? 'var(--accent)'} />
          })}

          <rect className="mk-hit" x={PAD_L} y={0} width={plotW} height={plotBottom} onPointerDown={handleDown} onPointerMove={handleMove} onPointerUp={handleUp} onPointerCancel={handleCancel} onLostPointerCapture={handleCancel} onPointerLeave={handleLeave} onDoubleClick={handleDoubleClick} />
          {/* Swiping along an axis stretches or compresses it, as in the big trading apps. */}
          <rect className="mk-hit-axis is-y" x={PAD_L + plotW} y={0} width={Math.max(0, size.w - PAD_L - plotW)} height={PAD_T + mainH} onPointerDown={(event) => handleAxisDown('y', event)} onPointerMove={handleAxisMove} onPointerUp={handleAxisUp} onPointerCancel={handleAxisCancel} onLostPointerCapture={handleAxisCancel} />
          <rect className="mk-hit-axis is-x" x={PAD_L} y={plotBottom} width={plotW} height={Math.max(0, size.h - plotBottom)} onPointerDown={(event) => handleAxisDown('x', event)} onPointerMove={handleAxisMove} onPointerUp={handleAxisUp} onPointerCancel={handleAxisCancel} onLostPointerCapture={handleAxisCancel} />

          {crossX !== null && count >= 2 && (
            <g pointerEvents="none" className="mk-cross">
              <line x1={crossX} x2={crossX} y1={PAD_T} y2={plotBottom} />
              {crossPrice !== null && pointer && (
                <>
                  <line x1={PAD_L} x2={PAD_L + plotW} y1={pointer.y} y2={pointer.y} />
                  <Badge x={PAD_L + plotW + 4} y={pointer.y} text={fmt.format(crossPrice)} anchor="start" />
                </>
              )}
              <Badge x={clamp(crossX, 48, PAD_L + plotW - 48)} y={size.h - 11} text={fullTime.format(candles[hover ?? hoverIndexAt(pointer?.x ?? 0)].t)} />
            </g>
          )}

        </svg>

        {shown && (
          <div className="mk-legend" aria-hidden="true">
            <div className="mk-legend-main">
              <b>{fullTime.format(shown.t)}</b>
              {kind === 'candles' ? (
                <>
                  <span className="mk-ohl">{labels.open} <i>{fmt.format(shown.o)}</i></span>
                  <span className="mk-ohl">{labels.high} <i>{fmt.format(shown.h)}</i></span>
                  <span className="mk-ohl">{labels.low} <i>{fmt.format(shown.l)}</i></span>
                  <span>{labels.close} <i>{fmt.format(shown.c)}</i></span>
                </>
              ) : (
                <span>{labels.close} <i>{fmt.format(shown.c)}</i></span>
              )}
              <span className={shownChange >= 0 ? 'is-up' : 'is-down'}>{percent.format(shownChange)}</span>
            </div>
            {(indicatorList.length > 0 || showBands) && (
              <div className="mk-legend-indicators">
                {indicatorList.map((id) => <span key={id} style={{ color: indicatorColors[id] }}>{labels.indicators[id]} <i>{valueOf(seriesById[id])}</i></span>)}
                {showBands && <span style={{ color: indicatorColors.bollinger }}>{labels.indicators.bollinger} <i>{valueOf(data.bands?.upper)} / {valueOf(data.bands?.lower)}</i></span>}
              </div>
            )}
            {indicators.includes('volume') && !hasVolume && <div className="mk-legend-indicators"><span>{labels.noVolume}</span></div>}
          </div>
        )}
      </div>

      {selected && tool === 'cursor' && !draft && (
        <button type="button" className="mk-remove" style={removeHandlePosition(selected)} aria-label={labels.removeDrawing} title={labels.removeDrawing} onClick={() => removeDrawing(selected.id)}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7L7 17" /></svg>
        </button>
      )}

      <div className={`mk-zoom${crossCoversZoom ? ' is-covered' : ''}`} role="group" style={{ top: zoomTop, height: zoomH, ['--zoom-button' as string]: `${zoomButton}px` }}>
        <button type="button" onClick={() => zoom(1 / 1.4, PAD_L + plotW / 2)} aria-label={labels.zoomIn} title={labels.zoomIn}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 6v12M6 12h12" /></svg>
        </button>
        <button type="button" onClick={() => zoom(1.4, PAD_L + plotW / 2)} aria-label={labels.zoomOut} title={labels.zoomOut}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 12h12" /></svg>
        </button>
        <button type="button" className={viewChanged ? 'is-changed' : undefined} onClick={resetView} aria-label={labels.zoomReset} title={labels.zoomReset}>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 12a8 8 0 1 0 2.4-5.7" /><path d="M4 4v4.5h4.5" /></svg>
        </button>
      </div>
    </div>
  )
}
