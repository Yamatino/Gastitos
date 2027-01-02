import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

/** One of a few options that fit side by side. */
export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  onChange: (value: T) => void
}) {
  return (
    <div role="group" aria-label={label} className="flex gap-1 p-1 rounded-[14px] bg-card border border-border">
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={value === option}
          onClick={() => onChange(option)}
          className={cn(
            'flex-auto min-h-11 px-2 rounded-[11px] text-sm font-semibold transition-colors',
            value === option ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {text}
        </button>
      ))}
    </div>
  )
}

/** A toggle, or one option of a radio group when `radio` is set. */
export function Chip({ selected, onClick, radio = false, children }: {
  selected: boolean
  onClick: () => void
  radio?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      {...(radio ? { role: 'radio', 'aria-checked': selected } : { 'aria-pressed': selected })}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 min-h-11 px-3.5 rounded-xl border-[1.5px] bg-card text-sm font-semibold transition-colors',
        selected ? 'border-brand text-brand' : 'border-border text-foreground hover:bg-muted'
      )}
    >
      {children}
    </button>
  )
}
