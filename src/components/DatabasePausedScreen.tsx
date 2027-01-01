import { useState } from 'react'
import { DatabaseZap } from 'lucide-react'
import { checkBackend, supabaseDashboardUrl } from '../lib/backendStatus'
import { Button } from './ui/button'

interface DatabasePausedScreenProps {
  /** True when Supabase confirmed the pause; false when it just doesn't answer */
  confirmed: boolean
  /** Called once the database answers again */
  onRecovered: () => void
}

export function DatabasePausedScreen({ confirmed, onRecovered }: DatabasePausedScreenProps) {
  const [isChecking, setIsChecking] = useState(false)
  const [stillDown, setStillDown] = useState(false)

  const retry = async () => {
    setIsChecking(true)
    setStillDown(false)
    const status = await checkBackend()
    setIsChecking(false)
    if (status === 'ok') onRecovered()
    else setStillDown(true)
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-background p-4">
      <div className="w-full max-w-sm glass-card rounded-3xl p-8 text-center">
        <DatabaseZap className="w-12 h-12 mx-auto mb-4 text-primary" aria-hidden="true" />
        <h1 className="text-xl font-bold text-foreground mb-2">
          {confirmed ? 'La base de datos está en pausa' : 'No pudimos conectar con la base de datos'}
        </h1>
        <p className="text-muted-foreground mb-2">
          {confirmed
            ? 'Tus datos no se borraron. Supabase la pausa cuando pasa una semana sin uso.'
            : 'Puede que esté en pausa: Supabase la pausa cuando pasa una semana sin uso, pero no borra tus datos.'}
        </p>
        <p className="text-muted-foreground mb-6">
          Para reactivarla, abrí Supabase y tocá Resume. Puede tardar unos minutos.
        </p>
        <div className="flex flex-col gap-3">
          <Button asChild className="w-full h-11">
            <a href={supabaseDashboardUrl()} target="_blank" rel="noreferrer">Abrir Supabase</a>
          </Button>
          <Button variant="outline" onClick={retry} disabled={isChecking} className="w-full h-11">
            {isChecking ? 'Comprobando...' : 'Reintentar'}
          </Button>
        </div>
        <p role="status" className="mt-4 text-sm text-muted-foreground empty:hidden">
          {stillDown ? 'Todavía no responde. Probá de nuevo en un rato.' : ''}
        </p>
      </div>
    </main>
  )
}
