import { useEffect, useRef, useState } from 'react'
import { supabase } from './services/supabase'
import { useUserStore } from './stores/userStore'
import { useDataStore } from './stores/dataStore'
import { useUIStore } from './stores/uiStore'
import { fetchExchangeRate } from './lib/api'
import { LoginPage } from './pages/LoginPage'
import { Dashboard } from './pages/Dashboard'
import { DatabasePausedScreen } from './components/DatabasePausedScreen'
import { checkBackend, type BackendStatus } from './lib/backendStatus'
import { Toaster } from './components/ui/toaster'
import { useToastStore } from './stores/toastStore'
import { startSettingsSync, stopSettingsSync } from './lib/settingsSync'

function App() {
  const { user, setUser, isLightMode, setExchangeRate, clearSyncedSettings } = useUserStore()
  const { initializeCategories, resetData, loadError, categories } = useDataStore()
  const { isLoading, setIsLoading, setScreen } = useUIStore()
  const categoriesInitializedForUser = useRef<string | null>(null)
  const [backendStatus, setBackendStatus] = useState<BackendStatus>('ok')

  // Checked on launch without waiting for the session: with the database paused, an
  // expired session can't refresh and the user would land on a login that can't work.
  // Checked again if loading the data fails.
  useEffect(() => {
    let stale = false
    checkBackend().then((status) => {
      if (!stale) setBackendStatus(status)
    })
    return () => {
      stale = true
    }
  }, [loadError])

  // Theme tokens in index.css hang off a class on <html>, so the whole page
  // (including modals portaled to body) follows the selected theme
  useEffect(() => {
    const root = document.documentElement
    root.classList.toggle('light', isLightMode)
    root.classList.toggle('dark', !isLightMode)
    // Match the phone's status bar / browser chrome to the page background
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', isLightMode ? '#f3f4f7' : '#101115')
  }, [isLightMode])

  useEffect(() => {
    setIsLoading(true)

    // Check if we have OAuth hash to parse
    const hash = window.location.hash
    const hasAuthHash = hash && hash.includes('access_token')
    
    // App initialization

    // Listen for auth changes FIRST (before checking session)
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null)
      if (event === 'SIGNED_OUT') {
        // Also covers logouts from another tab and expired sessions
        resetData()
        stopSettingsSync()
        clearSyncedSettings()
        categoriesInitializedForUser.current = null
      }
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') {
        setIsLoading(false)
        // Initialize categories only once per user
        if (session?.user && categoriesInitializedForUser.current !== session.user.id) {
          categoriesInitializedForUser.current = session.user.id
          initializeCategories(session.user.id)
          startSettingsSync(session.user.id)
        }
      }
    })

    // If there's no auth hash, check session immediately
    // If there IS an auth hash, wait for onAuthStateChange to fire
    if (!hasAuthHash) {
      supabase.auth.getSession().then(({ data: { session }, error }) => {
        if (error) {
          console.error('Session error:', error)
        }
        // Don't call setUser here - onAuthStateChange handles it
        // Just handle the loading state if there's no session
        if (!session) {
          setIsLoading(false)
        }
      })
    } else {
      // Wait for Supabase to parse the hash (max 3 seconds)
      setTimeout(() => {
        setIsLoading(false)
      }, 3000)
    }

    return () => subscription.unsubscribe()
  }, [setUser, setIsLoading, resetData, clearSyncedSettings, initializeCategories])

  // Fetch exchange rate on app load
  useEffect(() => {
    const loadExchangeRate = async () => {
      try {
        const rate = await fetchExchangeRate()
        if (rate === null) {
          useToastStore.getState().addToast(
            'No se pudo obtener la cotización del dólar. Los montos en USD no están disponibles por ahora.'
          )
          return
        }
        setExchangeRate(rate)
      } catch (error) {
        console.error('Failed to load exchange rate:', error)
      }
    }
    loadExchangeRate()
  }, [setExchangeRate])

  const handleLogout = async () => {
    setUser(null)
    // The next account on this device starts at the beginning
    setScreen('inicio')
    resetData()
    stopSettingsSync()
    clearSyncedSettings()
    categoriesInitializedForUser.current = null
    await supabase.auth.signOut()
  }

  // Never cover data that did load: on a slow connection the check can time out on its own
  if ((backendStatus === 'paused' || backendStatus === 'unreachable') && categories.length === 0) {
    return (
      <DatabasePausedScreen
        confirmed={backendStatus === 'paused'}
        // Start clean: the session and data loads from while it was down have already failed
        onRecovered={() => window.location.reload()}
      />
    )
  }

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <div className="text-base font-medium text-muted-foreground">Cargando...</div>
      </div>
    )
  }

  if (!user) {
    return <LoginPage />
  }

  return (
    <>
      <Dashboard onLogout={handleLogout} />
      <Toaster />
    </>
  )
}

export default App
