import { useState, type ReactNode } from 'react'
import {
  CalendarCheck, ChevronRight, CircleDollarSign, CreditCard, Download, History, Landmark, LogOut, Moon, PiggyBank, Share, Smartphone, Sun, Tag, Target, Wallet, WandSparkles,
} from 'lucide-react'
import { BudgetsSheet } from '../components/BudgetsSheet'
import { CategoriesSheet } from '../components/CategoriesSheet'
import { RecurringSheet } from '../components/RecurringSheet'
import { RulesSheet } from '../components/RulesSheet'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { Sheet } from '../components/ui/sheet'
import { buildCsv, downloadCsv } from '../lib/exportCsv'
import { importedUntil, longDay } from '../lib/importStatus'
import { promptInstall, useInstallState } from '../lib/installPrompt'
import { formatAmountInput, parseAmountInput, toAmountInput } from '../lib/utils'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'
import { useUIStore } from '../stores/uiStore'
import { useUserStore } from '../stores/userStore'

type Open = 'categories' | 'budgets' | 'rules' | 'recurring' | 'goal' | 'billing' | 'install' | null

const count = (n: number, one: string, many: string) => (n === 0 ? `Sin ${many}` : `${n} ${n === 1 ? one : many}`)

export function SettingsPage({ onLogout }: { onLogout: () => void }) {
  const { user, showUsd, toggleShowUsd, isLightMode, toggleTheme, budgets, monthlySavingsGoalUSD, billingDay, exchangeRate } = useUserStore()
  const { categories, recurring, importData, expenses } = useDataStore()
  const setIsImportOpen = useUIStore((s) => s.setIsImportOpen)
  const { installed } = useInstallState()
  const [open, setOpen] = useState<Open>(null)
  const close = () => setOpen(null)
  const openImport = () => setIsImportOpen(true)

  return (
    <div className="space-y-4">
      <h1 className="pt-2 text-[26px] font-bold">Ajustes</h1>

      <Card title="Cuentas">
        {importData?.accounts.map((account) => {
          const until = importedUntil(importData, account.id)
          return (
            <Row
              key={account.id}
              icon={account.kind === 'bank' ? <Landmark /> : <Wallet />}
              title={account.name}
              detail={until ? `Importado hasta el ${longDay(until)}` : 'Sin importaciones'}
              onClick={openImport}
            />
          )
        })}
        {!importData?.accounts.length && <Row icon={<Landmark />} title="Importar movimientos" detail="De Banco Nación o Mercado Pago" onClick={openImport} />}
      </Card>

      <Card title="Organización">
        <Row icon={<Tag />} title="Categorías" detail={count(categories.length, 'categoría', 'categorías')} onClick={() => setOpen('categories')} />
        <Row icon={<Target />} title="Presupuestos" detail={count(Object.keys(budgets).length, 'categoría con límite', 'límites')} onClick={() => setOpen('budgets')} />
        <Row icon={<CalendarCheck />} title="Gastos fijos" detail={count(recurring.length, 'gasto fijo', 'gastos fijos')} onClick={() => setOpen('recurring')} />
        <Row icon={<WandSparkles />} title="Reglas" detail={count(importData?.rules.length ?? 0, 'regla al importar', 'reglas al importar')} onClick={() => setOpen('rules')} />
        <Row icon={<History />} title="Importaciones" detail="Ver o deshacer archivos anteriores" onClick={openImport} />
      </Card>

      <Card title="App">
        <Row icon={<CircleDollarSign />} title="Moneda" detail={showUsd ? 'Dólares, cotización oficial' : 'Pesos'} action="Cambiar" onClick={toggleShowUsd} />
        <Row icon={isLightMode ? <Sun /> : <Moon />} title="Tema" detail={isLightMode ? 'Claro' : 'Oscuro'} action="Cambiar" onClick={toggleTheme} />
        <Row
          icon={<PiggyBank />}
          title="Meta de ahorro"
          detail={monthlySavingsGoalUSD > 0 ? `US$ ${monthlySavingsGoalUSD.toLocaleString('es-AR')} por mes` : 'Sin meta'}
          onClick={() => setOpen('goal')}
        />
        <Row icon={<CreditCard />} title="Vencimiento de las cuotas" detail={`El día ${billingDay} de cada mes`} onClick={() => setOpen('billing')} />
        <Row icon={<Download />} title="Exportar mis datos" detail="Archivo CSV" onClick={() => downloadCsv(buildCsv(expenses, categories, exchangeRate))} />
        {!installed && <Row icon={<Smartphone />} title="Instalar la app" detail="En tu pantalla de inicio" onClick={() => setOpen('install')} />}
      </Card>

      <Card>
        <p className="text-[13px] text-muted-foreground break-words">{user?.email}</p>
        <Button variant="destructive" onClick={onLogout} className="mt-3 w-full">
          <LogOut /> Cerrar sesión
        </Button>
      </Card>

      {open === 'categories' && <CategoriesSheet onClose={close} />}
      {open === 'budgets' && <BudgetsSheet onClose={close} />}
      {open === 'rules' && <RulesSheet onClose={close} />}
      {open === 'recurring' && <RecurringSheet onClose={close} />}
      {open === 'goal' && <GoalSheet onClose={close} />}
      {open === 'billing' && <BillingSheet onClose={close} />}
      {open === 'install' && <InstallSheet onClose={close} />}
    </div>
  )
}

function Row({ icon, title, detail, action, onClick }: { icon: ReactNode; title: string; detail: string; action?: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="w-full min-h-[58px] py-1.5 flex items-center gap-3.5 text-left rounded-lg">
      <span className="text-brand [&_svg]:w-5 [&_svg]:h-5">{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block text-[13px] text-muted-foreground">{detail}</span>
      </span>
      {action ? <span className="text-sm font-semibold text-brand">{action}</span> : <ChevronRight className="w-[18px] h-[18px] text-muted-foreground" />}
    </button>
  )
}

const SaveFooter = ({ onSave }: { onSave: () => void }) => (
  <Button size="lg" className="w-full" onClick={onSave}>
    Guardar
  </Button>
)

function GoalSheet({ onClose }: { onClose: () => void }) {
  const { monthlySavingsGoalUSD, setMonthlySavingsGoalUSD } = useUserStore()
  const [text, setText] = useState(monthlySavingsGoalUSD > 0 ? toAmountInput(Math.round(monthlySavingsGoalUSD * 100)) : '')
  const save = () => {
    setMonthlySavingsGoalUSD(parseAmountInput(text) / 100)
    onClose()
  }
  return (
    <Sheet title="Meta de ahorro" onClose={onClose} footer={<SaveFooter onSave={save} />}>
      <label className="block space-y-2">
        <span className="block">Cuánto querés ahorrar por mes, en dólares</span>
        <Input inputMode="decimal" placeholder="Sin meta" value={text} onChange={(e) => setText(formatAmountInput(e.target.value))} />
      </label>
      <p className="mt-3 text-[13px] text-muted-foreground">Vas a ver cómo venís en Análisis.</p>
    </Sheet>
  )
}

function BillingSheet({ onClose }: { onClose: () => void }) {
  const { billingDay, setBillingDay } = useUserStore()
  const [day, setDay] = useState(billingDay)
  const save = () => {
    setBillingDay(day)
    onClose()
  }
  return (
    <Sheet title="Vencimiento de las cuotas" onClose={onClose} footer={<SaveFooter onSave={save} />}>
      <label className="block space-y-2">
        <span className="block">Día del mes en que vence tu tarjeta</span>
        <select value={day} onChange={(e) => setDay(Number(e.target.value))} className="w-full min-h-12 px-3 rounded-[14px] border border-input bg-card text-base">
          {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
            <option key={d} value={d}>
              Día {d}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-3 text-[13px] text-muted-foreground">Se usa para las compras en cuotas que cargues desde ahora.</p>
    </Sheet>
  )
}

/** The browser's own prompt where there is one, otherwise how to do it by hand. */
function InstallSheet({ onClose }: { onClose: () => void }) {
  const { canPrompt, isIOS } = useInstallState()
  const install = async () => {
    if (await promptInstall()) useToastStore.getState().addToast('¡Listo! Gastitos quedó instalada', 'success')
    onClose()
  }
  return (
    <Sheet
      title="Instalar la app"
      onClose={onClose}
      footer={
        canPrompt && (
          <Button size="lg" className="w-full" onClick={install}>
            Instalar Gastitos
          </Button>
        )
      }
    >
      {canPrompt ? (
        <p>Se abre desde tu pantalla de inicio, a pantalla completa.</p>
      ) : isIOS ? (
        <p>
          En Safari, tocá <Share className="inline w-4 h-4 -mt-0.5" aria-hidden="true" /> <strong>Compartir</strong> y después <strong>Agregar a inicio</strong>.
        </p>
      ) : (
        <p>
          Abrí el menú del navegador (⋮) y elegí <strong>Instalar app</strong> o <strong>Agregar a la pantalla de inicio</strong>.
        </p>
      )}
    </Sheet>
  )
}
