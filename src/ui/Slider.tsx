import { useId } from 'react'
import './Slider.css'

type SliderProps = {
  label: string
  value: number
  min: number
  max: number
  step: number
  format?: (v: number) => string
  onChange: (v: number) => void
}

export function Slider({ label, value, min, max, step, format, onChange }: SliderProps) {
  const id = useId()
  const fmt = format ?? ((v: number) => (step >= 1 ? String(Math.round(v)) : v.toFixed(2)))
  return (
    <div className="slider">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        aria-valuetext={fmt(value)}
        onChange={(e) => {
          const v = Number(e.currentTarget.value)
          if (Number.isFinite(v)) onChange(Math.min(max, Math.max(min, v)))
        }}
      />
      <output aria-hidden="true">{fmt(value)}</output>
    </div>
  )
}