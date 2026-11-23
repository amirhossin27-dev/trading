import { useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import type { Language } from '../../types/platform'
import type { Drawing } from './marketPrefs'
import { appearance, lineWidths, maxLineText, readLineStyle, textSizes, visibilityLimits, visibilityUnits } from './lineStyle'
import type { LineStyle, VisibilityRange, VisibilityUnit } from './lineStyle'
import { TradingDialog } from './TradingDialog'
import './LineEditor.css'

const palette = [
  '#ffffff', '#dddde0', '#aaaab0', '#777981', '#53565c', '#33353a', '#181a20', '#000000', '#ffe3c2', '#fff0a1',
  '#ef4458', '#f19330', '#ebb52e', '#70b852', '#35a389', '#31bfc9', '#3d78d8', '#7851b3', '#a94fa9', '#e24585',
  '#ffb0b5', '#ffc982', '#fff08a', '#b1dfa1', '#94d9c8', '#83dbe2', '#9dbdf4', '#bdabe1', '#d4a8da', '#f4abca',
]
const unitNames: Record<VisibilityUnit, [string, string]> = {
  ticks: ['Ticks', 'Ticks'], seconds: ['Sekunden', 'Seconds'], minutes: ['Minuten', 'Minutes'], hours: ['Stunden', 'Hours'],
  days: ['Tage', 'Days'], weeks: ['Wochen', 'Weeks'], months: ['Monate', 'Months'], ranges: ['Ranges', 'Ranges'],
}
const templateKey = 'dwh.market.line-template.v1'
function storedAppearance() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(templateKey) ?? 'null')
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return appearance(readLineStyle(value))
  } catch { /* Private browsing can disable storage. */ }
  return null
}

/** datetime-local uses the same local time zone as the chart's axis. */
function localTime(time: number) {
  const date = new Date(time)
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().replace(/Z$/, '')
}

export function LineEditor({ drawing, language, currency, onSave, onClose }: {
  drawing: Drawing
  language: Language
  currency?: string
  onSave: (drawing: Drawing) => void
  onClose: () => void
}) {
  const tr = (de: string, en: string) => language === 'de' ? de : en
  const title = drawing.kind === 'trend' ? tr('Trendlinie', 'Trend line') : tr('Horizontale Linie', 'Horizontal line')
  const tabs = [tr('Stil', 'Style'), 'Text', tr('Koordinaten', 'Coordinates'), tr('Sichtbarkeit', 'Visibility')]
  const id = useId()
  const form = useRef<HTMLFormElement>(null)
  const [tab, setTab] = useState(0)
  const [style, setStyle] = useState(() => readLineStyle(drawing.style))
  const [coords, setCoords] = useState(() => ({
    p1: String(drawing.p1), p2: String(drawing.p2), t1: localTime(drawing.t1), t2: localTime(drawing.t2),
  }))
  const [template, setTemplate] = useState(storedAppearance)
  const [notice, setNotice] = useState('')
  const update = (patch: Partial<LineStyle>) => setStyle((current) => ({ ...current, ...patch }))
  function setRange(unit: VisibilityUnit, patch: Partial<VisibilityRange>) {
    setStyle((current) => ({ ...current, visibility: {
      ...current.visibility, [unit]: { ...current.visibility[unit], ...patch },
    } }))
  }
  function switchTab(index: number, focus = false) {
    if (!form.current?.reportValidity()) return
    setTab(index)
    if (focus) document.getElementById(id + '-tab-' + index)?.focus()
  }
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = { ArrowLeft: (index + 3) % 4, ArrowRight: (index + 1) % 4, Home: 0, End: 3 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    switchTab(next, true)
  }
  function save(event: FormEvent) {
    event.preventDefault()
    if (!form.current?.reportValidity()) return
    const time = (key: 't1' | 't2') => coords[key] === localTime(drawing[key]) ? drawing[key] : new Date(coords[key]).getTime()
    const p1 = Number(coords.p1)
    onSave({ ...drawing, p1, p2: drawing.kind === 'trend' ? Number(coords.p2) : p1, t1: time('t1'), t2: time('t2'), style: readLineStyle(style) })
  }
  function saveTemplate() {
    const format = appearance(style)
    setTemplate(format)
    try {
      localStorage.setItem(templateKey, JSON.stringify(format))
      setNotice(tr('Vorlage gespeichert.', 'Template saved.'))
    } catch {
      setNotice(tr('Vorlage für diesen Dialog gespeichert.', 'Template saved for this dialog.'))
    }
  }
  const priceUnit = currency ? ' · ' + currency : ''
  const trend = drawing.kind === 'trend'
  function coordinate(key: keyof typeof coords, label: string, type: 'number' | 'datetime-local') {
    return <label>{label}<input type={type} step="any" required value={coords[key]}
      onChange={(event) => setCoords({ ...coords, [key]: event.target.value })} /></label>
  }

  return <TradingDialog open onClose={onClose} label={title} closeLabel={tr('Schließen', 'Close')} className="mk-line-editor">
    <h2>{title}</h2>
    <div className="le-tabs" role="tablist" aria-label={tr('Linieneinstellungen', 'Line settings')}>
      {tabs.map((name, index) => <button key={index} type="button" role="tab" aria-selected={tab === index}
        aria-controls={id + '-panel-' + index} id={id + '-tab-' + index} tabIndex={tab === index ? 0 : -1}
        onClick={() => switchTab(index)} onKeyDown={(event) => tabKey(event, index)}>{name}</button>)}
    </div>
    <form ref={form} onSubmit={save}>
      {tabs.map((_, index) => <div key={index} role="tabpanel" hidden={tab !== index}
        id={id + '-panel-' + index} aria-labelledby={id + '-tab-' + index}>
        {tab === index && index === 0 && <>
          <fieldset className="le-palette"><legend>{tr('Linienfarbe', 'Line color')}</legend>
            {palette.map((value) => <label key={value} title={value}>
              <input type="radio" name={id + '-color'} aria-label={tr('Farbe ', 'Color ') + value}
                checked={style.color === value} onChange={() => update({ color: value })} />
              <span style={{ backgroundColor: value }} />
            </label>)}
          </fieldset>
          <label>{tr('Eigene Farbe', 'Custom color')}<input type="color" value={style.color} onChange={(e) => update({ color: e.target.value })} /></label>
          <label>{tr('Deckkraft', 'Opacity')}<span className="le-opacity"><output>{style.opacity} %</output>
            <input type="range" min="0" max="100" aria-label={tr('Deckkraft', 'Opacity')} value={style.opacity} onChange={(e) => update({ opacity: Number(e.target.value) })} />
          </span></label>
          <label>{tr('Stärke', 'Line width')}<select value={style.width} onChange={(e) => update({ width: Number(e.target.value) })}>
            {lineWidths.map((width) => <option key={width} value={width}>{width} px</option>)}</select></label>
          <label>{tr('Linienstil', 'Line style')}<select value={style.dash} onChange={(e) => update({ dash: e.target.value as LineStyle['dash'] })}>
            <option value="solid">{tr('Durchgezogen', 'Solid')}</option><option value="dashed">{tr('Gestrichelt', 'Dashed')}</option>
            <option value="dotted">{tr('Gepunktet', 'Dotted')}</option></select></label>
          <label>{tr('Preis-Label', 'Price label')}<input type="checkbox" checked={style.badge} onChange={(e) => update({ badge: e.target.checked })} /></label>
        </>}
        {tab === index && index === 1 && <>
          <label>{tr('Beschriftung', 'Label text')}<textarea rows={2} maxLength={maxLineText} value={style.text} onChange={(e) => update({ text: e.target.value })} /></label>
          <label>{tr('Textfarbe', 'Text color')}<input type="color" value={style.textColor} onChange={(e) => update({ textColor: e.target.value })} /></label>
          <label>{tr('Schriftgröße', 'Font size')}<select value={style.textSize} onChange={(e) => update({ textSize: Number(e.target.value) })}>
            {textSizes.map((size) => <option key={size} value={size}>{size} px</option>)}</select></label>
          <label>{tr('Fett', 'Bold')}<input type="checkbox" checked={style.bold} onChange={(e) => update({ bold: e.target.checked })} /></label>
          <label>{tr('Kursiv', 'Italic')}<input type="checkbox" checked={style.italic} onChange={(e) => update({ italic: e.target.checked })} /></label>
          <label>{tr('Horizontale Ausrichtung', 'Horizontal alignment')}<select value={style.align} onChange={(e) => update({ align: e.target.value as LineStyle['align'] })}>
            <option value="left">{tr('Links', 'Left')}</option><option value="center">{tr('Mitte', 'Center')}</option>
            <option value="right">{tr('Rechts', 'Right')}</option></select></label>
          <label>{tr('Vertikale Ausrichtung', 'Vertical alignment')}<select value={style.vertical} onChange={(e) => update({ vertical: e.target.value as LineStyle['vertical'] })}>
            <option value="above">{tr('Oben', 'Above')}</option><option value="below">{tr('Unten', 'Below')}</option></select></label>
        </>}
        {tab === index && index === 2 && <>
          {coordinate('p1', (trend ? tr('Startpreis', 'Start price') : tr('Preis', 'Price')) + priceUnit, 'number')}
          {trend && <>
            {coordinate('t1', tr('Startzeit', 'Start time'), 'datetime-local')}
            {coordinate('p2', tr('Endpreis', 'End price') + priceUnit, 'number')}
            {coordinate('t2', tr('Endzeit', 'End time'), 'datetime-local')}
          </>}
        </>}
        {tab === index && index === 3 && visibilityUnits.map((unit) => {
          const name = tr(...unitNames[unit])
          const { enabled, min, max } = style.visibility[unit]
          return <div className="le-bounds" key={unit}>
            <label><input type="checkbox" checked={enabled} onChange={(e) => setRange(unit, { enabled: e.target.checked })} />{name}</label>
            {visibilityLimits[unit] > 1 && <>
              <input aria-label={name + tr(' von', ' from')} type="number" required disabled={!enabled} min={1}
                max={Number.isFinite(max) ? max : visibilityLimits[unit]} value={Number.isFinite(min) ? min : ''} onChange={(e) => setRange(unit, { min: e.target.valueAsNumber })} />
              <span aria-hidden="true">–</span>
              <input aria-label={name + tr(' bis', ' to')} type="number" required disabled={!enabled} min={Number.isFinite(min) ? min : 1}
                max={visibilityLimits[unit]} value={Number.isFinite(max) ? max : ''} onChange={(e) => setRange(unit, { max: e.target.valueAsNumber })} />
            </>}
          </div>
        })}
      </div>)}
      <div className="le-footer">
        <div><button type="button" onClick={saveTemplate}>{tr('Vorlage speichern', 'Save template')}</button>
          {template && <button type="button" onClick={() => { update(template); setNotice(tr('Vorlage angewendet.', 'Template applied.')) }}>
            {tr('Vorlage anwenden', 'Apply template')}</button>}</div>
        <div><button type="button" onClick={onClose}>{tr('Abbrechen', 'Cancel')}</button><button className="le-ok" type="submit">OK</button></div>
      </div>
      <p role="status" className="le-status">{notice}</p>
    </form>
  </TradingDialog>
}
