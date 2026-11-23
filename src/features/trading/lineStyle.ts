import { intervalMs } from './chartMath'

export const visibilityUnits = ['ticks', 'seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'ranges'] as const
export type VisibilityUnit = typeof visibilityUnits[number]
export const visibilityLimits = { ticks: 1, seconds: 59, minutes: 59, hours: 24, days: 366, weeks: 52, months: 12, ranges: 1 }
export const lineWidths = [1, 2, 3, 4]
export const textSizes = [10, 12, 14, 16, 20]
export const maxLineText = 240
export interface VisibilityRange {
  enabled: boolean
  min: number
  max: number
}

export interface LineStyle {
  color: string
  opacity: number
  width: number
  dash: 'solid' | 'dashed' | 'dotted'
  badge: boolean
  text: string
  textColor: string
  textSize: number
  bold: boolean
  italic: boolean
  align: 'left' | 'center' | 'right'
  vertical: 'above' | 'below'
  visibility: Record<VisibilityUnit, VisibilityRange>
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function within(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

function color(value: unknown, fallback: string) {
  return typeof value === 'string' && /^#[a-f\d]{6}$/i.test(value) ? value.toLowerCase() : fallback
}

export function readLineStyle(value: unknown): LineStyle {
  const input = record(value)
  const saved = record(input.visibility)
  const visibility = {} as LineStyle['visibility']
  for (const unit of visibilityUnits) {
    const range = record(saved[unit])
    const limit = visibilityLimits[unit]
    const valid = within(range.min, 1, limit) && within(range.max, range.min, limit)
    visibility[unit] = {
      enabled: typeof range.enabled === 'boolean' ? range.enabled : unit !== 'ticks' && unit !== 'ranges',
      min: valid ? Number(range.min) : 1,
      max: valid ? Number(range.max) : limit,
    }
  }
  return {
    color: color(input.color, '#e4ab34'),
    opacity: within(input.opacity, 0, 100) ? input.opacity : 100,
    width: typeof input.width === 'number' && lineWidths.includes(input.width) ? input.width : 2,
    dash: input.dash === 'dashed' || input.dash === 'dotted' ? input.dash : 'solid',
    badge: typeof input.badge === 'boolean' ? input.badge : true,
    text: typeof input.text === 'string' ? input.text.slice(0, maxLineText) : '',
    textColor: color(input.textColor, '#359cdb'),
    textSize: typeof input.textSize === 'number' && textSizes.includes(input.textSize) ? input.textSize : 12,
    bold: input.bold === true,
    italic: input.italic === true,
    align: input.align === 'left' || input.align === 'right' ? input.align : 'center',
    vertical: input.vertical === 'below' ? 'below' : 'above',
    visibility,
  }
}

export function defaultLineStyle(): LineStyle {
  return readLineStyle(undefined)
}

const timedUnits = [
  ['months', intervalMs['1M']], ['weeks', intervalMs['1w']], ['days', intervalMs['1d']],
  ['hours', intervalMs['1h']], ['minutes', 60_000], ['seconds', 1000],
] as const

export function lineVisible(style: LineStyle | undefined, candleMs: number): boolean {
  if (!style) return true
  const interval = timedUnits.find(([, duration]) => candleMs >= duration && Number.isInteger(candleMs / duration))
  if (!interval) return style.visibility.ticks.enabled
  const [unit, duration] = interval
  const count = candleMs / duration
  const range = style.visibility[unit]
  return range.enabled && count >= range.min && count <= range.max
}

/** Appearance can be reused without copying another line's text, anchors or timeframe filters. */
export function appearance({ text: _text, visibility: _visibility, ...format }: LineStyle) {
  return format
}
