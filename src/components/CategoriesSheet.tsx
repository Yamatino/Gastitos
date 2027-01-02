import { useState } from 'react'
import { ChevronRight, Plus, Trash2 } from 'lucide-react'
import { sanitizeCategoryName } from '../lib/validation'
import type { Category } from '../services/supabase'
import { useDataStore } from '../stores/dataStore'
import { useToastStore } from '../stores/toastStore'
import { useUserStore } from '../stores/userStore'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Input } from './ui/input'
import { Sheet } from './ui/sheet'

const ICONS = ['📦', '💰', '🏠', '🛋️', '🛒', '🍔', '🍻', '🚗', '💡', '💊', '🐱', '🐶', '🎮', '🎬', '🛍️', '💳', '📱', '🔄', '🎓', '✈️', '📚', '🏋️', '🎨', '🎵', '🎁', '💕', '👶', '🔧']
const COLORS = ['#7C3AED', '#8B5CF6', '#6366F1', '#3B82F6', '#0EA5E9', '#14B8A6', '#10B981', '#22C55E', '#F59E0B', '#F97316', '#EF4444', '#EC4899', '#A21CAF', '#A16207', '#6B7280']

/** Create, rename and delete categories. Deleting one in use moves what it has to another. */
export function CategoriesSheet({ onClose }: { onClose: () => void }) {
  const categories = useDataStore((s) => s.categories)
  const [editing, setEditing] = useState<Category | 'new' | null>(null)

  if (editing) return <CategoryForm category={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />

  return (
    <Sheet
      title="Categorías"
      onClose={onClose}
      aside={
        <Button variant="secondary" onClick={() => setEditing('new')}>
          <Plus /> Agregar
        </Button>
      }
    >
      <Card>
        {categories.length === 0 && <p className="text-muted-foreground">Todavía no tenés categorías.</p>}
        {[...categories]
          .sort((a, b) => a.name.localeCompare(b.name, 'es'))
          .map((c) => (
            <button key={c.id} onClick={() => setEditing(c)} className="w-full min-h-12 flex items-center gap-3 text-left rounded-lg">
              <span className="text-xl">{c.icon}</span>
              <span className="flex-1 font-medium">{c.name}</span>
              <span className="w-3 h-3 rounded-full" style={{ backgroundColor: c.color }} />
              <ChevronRight className="w-[18px] h-[18px] text-muted-foreground" />
            </button>
          ))}
      </Card>
    </Sheet>
  )
}

function CategoryForm({ category, onClose }: { category: Category | null; onClose: () => void }) {
  const { categories, expenses, recurring, importData, addCategory, updateCategory, removeCategory } = useDataStore()
  const removeBudget = useUserStore((s) => s.removeBudget)
  const toast = useToastStore((s) => s.addToast)
  const [name, setName] = useState(category?.name ?? '')
  const [icon, setIcon] = useState(category?.icon ?? ICONS[0])
  const [color, setColor] = useState(category?.color ?? COLORS[0])
  const [isDeleting, setIsDeleting] = useState(false)
  const [moveTo, setMoveTo] = useState('')
  const [busy, setBusy] = useState(false)

  const uses = category ? expenses.filter((e) => e.category_id === category.id).length : 0
  // Bills and remembered choices would lose their category too
  const isInUse = uses > 0 || [...recurring, ...(importData?.rules ?? [])].some((r) => r.category_id === category?.id)
  const others = categories.filter((c) => c.id !== category?.id)

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    try {
      await action()
      onClose()
    } catch {
      // The store already showed the error
    } finally {
      setBusy(false)
    }
  }

  const save = (e: React.FormEvent) => {
    e.preventDefault()
    const clean = sanitizeCategoryName(name)
    if (!clean) return toast('Falta el nombre')
    if (others.some((c) => c.name.toLowerCase() === clean.toLowerCase())) return toast(`Ya tenés una categoría "${clean}"`)
    void run(() => (category ? updateCategory(category.id, { name: clean, icon, color }) : addCategory({ name: clean, icon, color, is_default: false })))
  }

  const remove = () =>
    run(async () => {
      await removeCategory(category!.id, isInUse ? moveTo : undefined)
      removeBudget(category!.id)
      toast('Categoría eliminada', 'success')
    })

  if (isDeleting && category) {
    return (
      <Sheet
        title={`Eliminar ${category.name}`}
        onClose={() => setIsDeleting(false)}
        busy={busy}
        footer={
          <Button variant="destructive" size="lg" className="w-full" disabled={busy || (isInUse && !moveTo)} onClick={remove}>
            {busy ? 'Eliminando...' : isInUse ? 'Mover y eliminar' : 'Eliminar'}
          </Button>
        }
      >
        {isInUse ? (
          <label className="block space-y-3">
            <span className="block">
              {uses > 0
                ? `Tiene ${uses} ${uses === 1 ? 'movimiento' : 'movimientos'}. ¿A qué categoría ${uses === 1 ? 'lo pasamos' : 'los pasamos'}?`
                : 'La usan tus gastos fijos o reglas. ¿Qué categoría les ponemos?'}
            </span>
            <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} className="w-full min-h-12 px-3 rounded-[14px] border border-input bg-card text-base">
              <option value="">Elegir categoría</option>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.icon} {c.name}
                </option>
              ))}
            </select>
            <span className="block text-[13px] text-muted-foreground">No se puede deshacer. Si tenía un presupuesto, también se borra.</span>
          </label>
        ) : (
          <p>No tiene movimientos, así que no cambia nada más.</p>
        )}
      </Sheet>
    )
  }

  return (
    <Sheet
      title={category ? 'Editar categoría' : 'Nueva categoría'}
      onClose={onClose}
      busy={busy}
      aside={
        category && (
          <Button variant="destructive" size="icon" aria-label="Eliminar" onClick={() => setIsDeleting(true)}>
            <Trash2 />
          </Button>
        )
      }
      footer={
        <Button type="submit" form="category-form" size="lg" className="w-full" disabled={busy}>
          Guardar
        </Button>
      }
    >
      <form id="category-form" onSubmit={save} className="space-y-5">
        <Input aria-label="Nombre" placeholder="Nombre" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
        <div role="radiogroup" aria-label="Ícono" className="grid grid-cols-7 gap-1.5">
          {(ICONS.includes(icon) ? ICONS : [icon, ...ICONS]).map((i) => (
            <button
              key={i}
              type="button"
              role="radio"
              aria-checked={i === icon}
              onClick={() => setIcon(i)}
              className={`min-h-11 rounded-xl text-xl border-[1.5px] ${i === icon ? 'border-brand bg-muted' : 'border-transparent hover:bg-muted'}`}
            >
              {i}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label="Color" className="grid grid-cols-7 gap-1.5">
          {(COLORS.includes(color.toUpperCase()) ? COLORS : [color, ...COLORS]).map((c, n) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c.toUpperCase() === color.toUpperCase()}
              aria-label={`Color ${n + 1}`}
              onClick={() => setColor(c)}
              className={`min-h-11 flex items-center justify-center rounded-xl border-[1.5px] ${c.toUpperCase() === color.toUpperCase() ? 'border-brand' : 'border-transparent'}`}
            >
              <span className="w-7 h-7 rounded-full" style={{ backgroundColor: c }} />
            </button>
          ))}
        </div>
      </form>
    </Sheet>
  )
}
