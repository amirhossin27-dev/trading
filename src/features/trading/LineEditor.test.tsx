import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LineEditor } from './LineEditor'
import type { Drawing } from './marketPrefs'
import { defaultLineStyle, lineVisible } from './lineStyle'
import { intervalMs } from './chartMath'

const trend: Drawing = { id: 'a', kind: 'trend', p1: 1.23456, p2: 4.321, t1: 1710000000013, t2: 1710000300271 }
afterEach(() => { cleanup(); localStorage.clear() })

it('commits text, visibility and both fine-grained trend anchors together', () => {
  const onSave = vi.fn()
  render(<LineEditor drawing={trend} language="en" onSave={onSave} onClose={vi.fn()} currency="EUR" />)
  fireEvent.click(screen.getByRole('tab', { name: 'Text' }))
  fireEvent.change(screen.getByLabelText('Label text'), { target: { value: 'Breakout' } })
  fireEvent.click(screen.getByLabelText('Bold'))
  fireEvent.click(screen.getByRole('tab', { name: 'Coordinates' }))
  fireEvent.change(screen.getByLabelText('Start price · EUR'), { target: { value: '0.000251' } })
  fireEvent.change(screen.getByLabelText('End time'), { target: { value: '2025-05-01T14:30' } })
  fireEvent.click(screen.getByRole('tab', { name: 'Visibility' }))
  fireEvent.change(screen.getByLabelText('Minutes from'), { target: { value: '5' } })
  fireEvent.change(screen.getByLabelText('Minutes to'), { target: { value: '30' } })
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
    p1: 0.000251, p2: 4.321, t1: trend.t1, t2: new Date('2025-05-01T14:30').getTime(),
    style: expect.objectContaining({ text: 'Breakout', bold: true, visibility: expect.objectContaining({ minutes: { enabled: true, min: 5, max: 30 } }) }),
  }))
})

it('applies a saved appearance without carrying over text, visibility or coordinates', () => {
  const onSave = vi.fn()
  const onClose = vi.fn()
  const editor = render(<LineEditor drawing={trend} language="de" onSave={onSave} onClose={onClose} />)
  fireEvent.change(screen.getByLabelText('Eigene Farbe'), { target: { value: '#aa11cc' } })
  fireEvent.click(screen.getByRole('button', { name: 'Vorlage speichern' }))
  fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }))
  expect(onClose).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
  editor.unmount()
  const style = { ...defaultLineStyle(), text: 'Second' }
  render(<LineEditor drawing={{ ...trend, kind: 'hline', style }} language="en" onSave={onSave} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: 'Apply template' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Coordinates' }))
  fireEvent.change(screen.getByLabelText('Price'), { target: { value: '0.005' } })
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ p1: 0.005, p2: 0.005, style: expect.objectContaining({ color: '#aa11cc', text: 'Second' }) }))
})

it('blocks invalid bounds from being committed or hidden by switching tabs', () => {
  const onSave = vi.fn()
  render(<LineEditor drawing={trend} language="en" onSave={onSave} onClose={vi.fn()} />)
  fireEvent.click(screen.getByRole('tab', { name: 'Visibility' }))
  fireEvent.change(screen.getByLabelText('Minutes from'), { target: { value: '60' } })
  fireEvent.click(screen.getByRole('button', { name: 'OK' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Text' }))
  expect(onSave).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Minutes from')).toBeTruthy()
})

it('uses the active candle unit and inclusive bounds, regardless of displayed look-back', () => {
  const style = defaultLineStyle()
  style.visibility.minutes = { enabled: true, min: 15, max: 30 }
  style.visibility.months.enabled = false
  expect(lineVisible(style, intervalMs['5m'])).toBe(false)
  expect(lineVisible(style, intervalMs['15m'])).toBe(true)
  expect(lineVisible(style, intervalMs['30m'])).toBe(true)
  expect(lineVisible(style, intervalMs['45m'])).toBe(false)
  expect(lineVisible(style, intervalMs['1w'])).toBe(true)
  expect(lineVisible(style, intervalMs['1M'])).toBe(false)
})
