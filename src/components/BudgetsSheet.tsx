import { useState } from 'react'
import { formatAmountInput, parseAmountInput, toAmountInput } from '../lib/utils'
import { useDataStore } from '../stores/dataStore'
import { useUserStore } from '../stores/userStore'
import { Card } from './ui/card'
import { Input } from './ui/input'
import { Sheet } from './ui/sheet'

/** A monthly limit for each category, saved as it's typed. */
export function BudgetsSheet({ onClose }: { onClose: () => void }) {
  const categories = useDataStore((s) => s.categories)
  return (
    <Sheet title="Presupuestos" onClose={onClose}>
      <p className="mb-4 text-muted-foreground">Cuánto querés gastar por mes, en pesos. Dejá vacías las que no quieras limitar.</p>
      <Card>
        {categories.map((c) => (
          <BudgetRow key={c.id} id={c.id} name={c.name} icon={c.icon} />
        ))}
      </Card>
    </Sheet>
  )
}

function BudgetRow({ id, name, icon }: { id: string; name: string; icon: string }) {
  const { budgets, setBudget, removeBudget } = useUserStore()
  const [text, setText] = useState(budgets[id] ? toAmountInput(budgets[id]) : '')

  return (
    <label className="flex items-center gap-3 py-1.5">
      <span className="flex-1 min-w-0 font-medium">
        {icon} {name}
      </span>
      <Input
        inputMode="decimal"
        placeholder="Sin límite"
        value={text}
        onChange={(e) => {
          const next = formatAmountInput(e.target.value)
          const cents = parseAmountInput(next)
          setText(next)
          if (cents > 0) setBudget(id, cents)
          else removeBudget(id)
        }}
        className="w-36 text-right bg-background"
      />
    </label>
  )
}
