import { ChartColumn, House, List, Plus, Settings, type LucideIcon } from 'lucide-react'
import { useUIStore, type Screen } from '../stores/uiStore'

export function BottomNav() {
  const { screen, setScreen, showMovements, setEntry } = useUIStore()

  const item = (target: Screen, label: string, Icon: LucideIcon) => (
    <button
      // Opening Movimientos from here starts without leftover filters
      onClick={() => (target === 'movimientos' ? showMovements() : setScreen(target))}
      aria-current={screen === target ? 'page' : undefined}
      className={`flex-1 min-w-0 min-h-[52px] flex flex-col items-center justify-center gap-[3px] text-xs rounded-xl ${
        screen === target ? 'text-brand font-semibold' : 'text-muted-foreground font-medium'
      }`}
    >
      <Icon className="w-[22px] h-[22px]" />
      {label}
    </button>
  )

  return (
    <nav aria-label="Principal" className="fixed bottom-0 inset-x-0 z-30 bg-card border-t border-border">
      <div className="max-w-xl mx-auto flex items-center px-2 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        {item('inicio', 'Inicio', House)}
        {item('movimientos', 'Movimientos', List)}
        <button
          onClick={() => setEntry('new')}
          aria-label="Cargar un gasto o importar"
          className="shrink-0 w-14 h-14 mx-1.5 rounded-[18px] bg-primary text-primary-foreground flex items-center justify-center hover:bg-primary/90"
        >
          <Plus className="w-7 h-7" />
        </button>
        {item('analisis', 'Análisis', ChartColumn)}
        {item('ajustes', 'Ajustes', Settings)}
      </div>
    </nav>
  )
}
