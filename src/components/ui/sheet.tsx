import type { ReactNode, RefObject } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'

interface SheetProps {
  title: string
  onClose: () => void
  /** Next to the close button */
  aside?: ReactNode
  /** Stays visible below the content */
  footer?: ReactNode
  /** Can't be closed, while something is being saved */
  busy?: boolean
  /** Tapping outside doesn't close it, to avoid losing work */
  keepOpen?: boolean
  /** Hides the title, for screens that explain themselves */
  plain?: boolean
  initialFocus?: RefObject<HTMLElement | null>
  children: ReactNode
}

/** Full screen on a phone, a centered window on a computer. Mount it only while open. */
export function Sheet({ title, onClose, aside, footer, busy = false, keepOpen = false, plain = false, initialFocus, children }: SheetProps) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !busy && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          onPointerDownOutside={(e) => keepOpen && e.preventDefault()}
          onOpenAutoFocus={(e) => {
            if (!initialFocus?.current) return
            e.preventDefault()
            initialFocus.current.focus()
          }}
          className="fixed z-50 inset-0 flex flex-col bg-background outline-none sm:inset-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:w-[28rem] sm:max-h-[92dvh] sm:rounded-3xl sm:border sm:border-border"
        >
          <header className="shrink-0 flex items-center gap-1 pl-2 pr-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
            <Dialog.Close disabled={busy} aria-label="Cerrar" className="w-11 h-11 rounded-xl flex items-center justify-center hover:bg-muted">
              <X className="w-6 h-6" />
            </Dialog.Close>
            <Dialog.Title className={plain ? 'sr-only' : 'text-[22px] font-bold leading-tight'}>{title}</Dialog.Title>
            {aside && <div className="ml-auto">{aside}</div>}
          </header>
          <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-4">{children}</div>
          {footer && <footer className="shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]">{footer}</footer>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
