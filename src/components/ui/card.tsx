import type { ReactNode } from 'react'

export function Card({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="bg-card rounded-[20px] p-4">
      {title && (
        <div className="flex items-center justify-between gap-3 min-h-8 mb-1">
          <h2 className="text-[17px] font-semibold">{title}</h2>
          {aside}
        </div>
      )}
      {children}
    </section>
  )
}

/** Rounded square with a category's emoji. */
export function IconTile({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden="true" className="shrink-0 w-10 h-10 rounded-[13px] bg-muted flex items-center justify-center text-lg">
      {children}
    </span>
  )
}
