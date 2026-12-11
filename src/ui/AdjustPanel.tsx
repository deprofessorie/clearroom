import { useEffect } from 'react'
import { opDefaults } from '../core/types'
import type { AspectPreset, Op, OpList } from '../core/types'
import type { PresetName } from '../core/presets'
import { strings } from '../strings/en'
import { Slider } from './Slider'
import { pushHistory, undoHistory } from './undo'
import './AdjustPanel.css'

type AdjustPanelProps = {
  ops: OpList
  mode: 'document' | 'photo'
  jobId: string
  onOpsChange: (ops: OpList) => void
  onModeChange: (mode: 'document' | 'photo') => void
  aspect?: AspectPreset
  snapToPaper?: boolean
  onApplyPreset?: (id: PresetName) => void
  onAspectChange?: (aspect: AspectPreset) => void
  onSnapChange?: (snap: boolean) => void
}

function findOp<T extends Op['op']>(ops: OpList, kind: T): Extract<Op, { op: T }> {
  const found = ops.find((o) => o.op === kind)
  if (!found) throw new Error(`missing op: ${kind}`)
  return found as Extract<Op, { op: T }>
}

function defaultsList(): OpList {
  return (Object.keys(opDefaults) as Op['op'][]).map((k) => JSON.parse(JSON.stringify(opDefaults[k])) as Op)
}

export function AdjustPanel({ ops, mode, jobId, onOpsChange, onModeChange, aspect, snapToPaper, onApplyPreset, onAspectChange, onSnapChange }: AdjustPanelProps) {
  function commit(next: OpList): void {
    pushHistory(jobId, ops)
    onOpsChange(next)
  }

  function updateOp(kind: Op['op'], patch: Record<string, unknown>): void {
    const next = ops.map((o) => (o.op === kind ? ({ ...o, ...patch } as Op) : o))
    commit(next)
  }

  function handlePreset(id: PresetName): void {
    if (!onApplyPreset) return
    // Record ops history before preset changes ops (same mechanism as commit); aspect/snap are not ops-undoable.
    pushHistory(jobId, ops)
    onApplyPreset(id)
  }

  function handleMode(m: 'document' | 'photo'): void {
    if (m === mode) return
    const f = findOp(ops, 'flatten')
    const on = m === 'document' ? f.strength > 0 : false
    if (f.on !== on) {
      commit(ops.map((o) => (o.op === 'flatten' ? { ...o, on } : o)))
    }
    onModeChange(m)
  }

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        const prev = undoHistory(jobId)
        if (prev !== null) {
          e.preventDefault()
          onOpsChange(prev)
        }
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [jobId, onOpsChange])

  const rotate = findOp(ops, 'rotate')
  const wb = findOp(ops, 'whiteBalance')
  const tone = findOp(ops, 'tone')
  const clarity = findOp(ops, 'clarity')
  const vibrance = findOp(ops, 'vibrance')
  const vignette = findOp(ops, 'vignetteFix')
  const detail = findOp(ops, 'detail')

  function gated(kind: 'flatten' | 'paper' | 'scan', label: string) {
    const op = findOp(ops, kind)
    return (
      <Slider
        label={label}
        value={op.on ? op.strength : 0}
        min={0}
        max={1}
        step={0.01}
        onChange={(v) => updateOp(kind, { on: v > 0, strength: v })}
      />
    )
  }

  return (
    <div className="adjust-panel">
      <h2>{strings.panel}</h2>
      <div className="adjust-panel__modes" role="group" aria-label={strings.mode}>
        <label>
          <input
            type="radio"
            name="job-mode"
            checked={mode === 'document'}
            onChange={() => handleMode('document')}
          />
          {strings.modeDocument}
        </label>
        <label>
          <input
            type="radio"
            name="job-mode"
            checked={mode === 'photo'}
            onChange={() => handleMode('photo')}
          />
          {strings.modePhoto}
        </label>
      </div>

      {onApplyPreset ? (
        <div className="adjust-panel__presets" role="group" aria-label={strings.presets}>
          <button type="button" onClick={() => handlePreset('receipt')}>{strings.presetReceipt}</button>
          <button type="button" onClick={() => handlePreset('invoice')}>{strings.presetInvoice}</button>
          <button type="button" onClick={() => handlePreset('idCard')}>{strings.presetIdCard}</button>
          <button type="button" onClick={() => handlePreset('product')}>{strings.presetProduct}</button>
        </div>
      ) : null}

      {onAspectChange ? (
        <label className="adjust-panel__field">
          <span>{strings.aspectLabel}</span>
          <select
            aria-label={strings.aspectLabel}
            value={aspect ?? 'auto'}
            onChange={(e) => onAspectChange(e.currentTarget.value as AspectPreset)}
          >
            <option value="auto">{strings.aspectAuto}</option>
            <option value="a4">{strings.aspectA4}</option>
            <option value="a5">{strings.aspectA5}</option>
            <option value="id1">{strings.aspectId1}</option>
            <option value="receipt">{strings.aspectReceipt}</option>
          </select>
        </label>
      ) : null}

      {onSnapChange ? (
        <label className="adjust-panel__check">
          <input
            type="checkbox"
            checked={snapToPaper ?? true}
            onChange={(e) => onSnapChange(e.currentTarget.checked)}
          />
          {strings.snapToPaper}
        </label>
      ) : null}

      <Slider
        label={strings.rotate}
        value={rotate.angle}
        min={-45}
        max={45}
        step={0.1}
        format={(v) => v.toFixed(1)}
        onChange={(v) => updateOp('rotate', { angle: v })}
      />
      {gated('flatten', strings.flatten)}
      <label className="adjust-panel__check">
        <input
          type="checkbox"
          checked={wb.on}
          onChange={(e) => updateOp('whiteBalance', { on: e.currentTarget.checked })}
        />
        {strings.whiteBalance}
      </label>
      <Slider label={strings.toneBlack} value={tone.black} min={0} max={255} step={1} onChange={(v) => updateOp('tone', { black: v })} />
      <Slider label={strings.toneWhite} value={tone.white} min={0} max={255} step={1} onChange={(v) => updateOp('tone', { white: v })} />
      <Slider label={strings.exposure} value={tone.exposure} min={-4} max={4} step={0.1} format={(v) => v.toFixed(1)} onChange={(v) => updateOp('tone', { exposure: v })} />
      <Slider label={strings.highlights} value={tone.highlights} min={0} max={1} step={0.01} onChange={(v) => updateOp('tone', { highlights: v })} />
      <Slider label={strings.shadows} value={tone.shadows} min={-1} max={1} step={0.01} onChange={(v) => updateOp('tone', { shadows: v })} />
      {gated('paper', strings.paper)}
      {gated('scan', strings.scan)}
      <Slider label={strings.clarity} value={clarity.amount} min={0} max={1} step={0.01} onChange={(v) => updateOp('clarity', { amount: v })} />
      <Slider label={strings.vibrance} value={vibrance.amount} min={0} max={1} step={0.01} onChange={(v) => updateOp('vibrance', { amount: v })} />
      <Slider label={strings.vignette} value={vignette.amount} min={0} max={1} step={0.01} onChange={(v) => updateOp('vignetteFix', { amount: v })} />
      <Slider label={strings.denoise} value={detail.denoise} min={0} max={1} step={0.01} onChange={(v) => updateOp('detail', { denoise: v })} />
      <Slider label={strings.sharpen} value={detail.sharpen} min={0} max={1} step={0.01} onChange={(v) => updateOp('detail', { sharpen: v })} />

      <button type="button" onClick={() => commit(defaultsList())}>{strings.reset}</button>
    </div>
  )
}