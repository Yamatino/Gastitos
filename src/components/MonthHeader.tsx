import { addMonths, format } from 'date-fns'
import { es } from 'date-fns/locale'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useMonth } from '../hooks/useMonth'
import { isInMonth } from '../lib/dateBuckets'
import { useUIStore } from '../stores/uiStore'

export function MonthHeader() {
  const month = useMonth()
  const showMonth = useUIStore((s) => s.showMonth)
  const today = new Date()
  const arrow = 'w-11 h-11 rounded-xl flex items-center justify-center hover:bg-muted'

  return (
    <header className="flex items-center justify-between -mx-2.5">
      <button onClick={() => showMonth(addMonths(month, -1))} aria-label="Mes anterior" className={arrow}>
        <ChevronLeft className="w-[22px] h-[22px]" />
      </button>
      <div className="text-center">
        <h1 className="text-lg font-semibold first-letter:uppercase">{format(month, 'MMMM yyyy', { locale: es })}</h1>
        {!isInMonth(today, month) && (
          <button onClick={() => showMonth(today)} className="text-[13px] font-semibold text-brand px-3 py-1.5 -my-1">
            Volver a este mes
          </button>
        )}
      </div>
      <button onClick={() => showMonth(addMonths(month, 1))} aria-label="Mes siguiente" className={arrow}>
        <ChevronRight className="w-[22px] h-[22px]" />
      </button>
    </header>
  )
}
