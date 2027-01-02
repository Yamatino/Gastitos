import { useEffect, useRef, useState } from 'react'
import { BottomNav } from '../components/BottomNav'
import { EntrySheet } from '../components/EntrySheet'
import { ImportSheet } from '../components/ImportSheet'
import { InstallmentPlanSheet } from '../components/InstallmentPlanSheet'
import { Button } from '../components/ui/button'
import { useDataStore } from '../stores/dataStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'
import { AnalysisPage } from './AnalysisPage'
import { HomePage } from './HomePage'
import { MovementsPage } from './MovementsPage'
import { SettingsPage } from './SettingsPage'

/** Loads the user's data and shows the current screen, with whatever is open on top. */
export function Dashboard({ onLogout }: { onLogout: () => void }) {
  const userId = useUserStore((s) => s.user?.id)
  const { loadUserData, loadImportData, loadError } = useDataStore()
  const { screen, entry, setEntry, isImportOpen, setIsImportOpen } = useUIStore()
  const [isLoading, setIsLoading] = useState(true)
  const loadedFor = useRef<string | undefined>(undefined)

  const load = async (id: string) => {
    setIsLoading(true)
    try {
      await loadUserData(id)
      // Not needed to see the month, so it neither delays the app nor stops it
      loadImportData(id).catch((error) => console.error('Error loading import data:', error))
    } catch (error) {
      // loadError in the store drives the retry screen below
      console.error('Error loading data:', error)
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (!userId || userId === loadedFor.current) return
    loadedFor.current = userId
    void load(userId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [screen])

  if (isLoading) {
    return <p className="h-dvh flex items-center justify-center text-muted-foreground">Cargando...</p>
  }

  if (loadError && userId) {
    return (
      <div className="h-dvh px-6 flex flex-col items-center justify-center gap-4 text-center">
        <p className="text-lg font-semibold">No pudimos cargar tus datos</p>
        <p className="text-muted-foreground">{loadError}</p>
        <Button onClick={() => load(userId)}>Reintentar</Button>
        <Button variant="ghost" onClick={onLogout}>
          Cerrar sesión
        </Button>
      </div>
    )
  }

  return (
    <>
      <main className="max-w-xl mx-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-32 text-[15px]">
        {screen === 'inicio' && <HomePage />}
        {screen === 'movimientos' && <MovementsPage />}
        {screen === 'analisis' && <AnalysisPage />}
        {screen === 'ajustes' && <SettingsPage onLogout={onLogout} />}
      </main>
      <BottomNav />

      {entry &&
        (entry !== 'new' && entry.is_installment ? (
          <InstallmentPlanSheet expense={entry} onClose={() => setEntry(null)} />
        ) : (
          <EntrySheet editing={entry === 'new' ? null : entry} onClose={() => setEntry(null)} />
        ))}
      {isImportOpen && <ImportSheet onClose={() => setIsImportOpen(false)} />}
    </>
  )
}
