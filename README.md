# Gastitos 💜

Tu tracker de gastos personales. Controla tus gastos en pesos argentinos con conversión a USD.

## Características ✨

- 📥 Importa los movimientos de Banco Nación y Mercado Pago desde sus archivos CSV, sin duplicar lo que ya cargaste
- ➕ Carga rápida de gastos, ingresos y ahorros, con centavos, cuotas y dólares
- 🏠 Inicio con el mes de un vistazo y lo que falta resolver
- 📊 Análisis de seis meses, categorías, presupuestos y cuotas que vienen
- 🔁 Gastos fijos que se confirman con un toque
- 💵 Montos en pesos o en dólares, a la cotización de cada día
- 📱 Se instala en el teléfono, con tema claro y oscuro

## Tecnologías 🛠️

- **Frontend**: React 19 + TypeScript + Vite
- **Estilos**: Tailwind CSS 4
- **Backend**: Supabase (PostgreSQL + Auth con Google)
- **Estado**: Zustand
- **Deploy**: Vercel

## Configuración Local 🚀

1. **Clonar y instalar**:
```bash
git clone https://github.com/tu-usuario/gastitos.git
cd gastitos
npm install
```

2. **Configurar Supabase**:
- Crea proyecto en https://supabase.com
- Configura Google OAuth (ver `supabase/README.md`)
- Copia `.env.example` a `.env` y completa las variables

3. **Base de datos**:
- Ejecuta el SQL en `supabase/schema.sql` en el SQL Editor de Supabase

4. **Iniciar**:
```bash
npm run dev
```

## Variables de Entorno 🔑

```env
VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
VITE_SUPABASE_ANON_KEY=tu_anon_key
```

## Despliegue 🌐

```bash
npm run build
# Subir a Vercel (conecta tu repo GitHub)
```

## Estructura del Proyecto 📁

```
src/
├── pages/           # Una por pantalla: Inicio, Movimientos, Análisis, Ajustes
├── components/      # Ventanas (carga, importación, categorías...) y piezas compartidas
├── hooks/           # Mes elegido y formato de los montos
├── lib/             # Lógica: lectura de archivos, importación, cuotas, estadísticas
├── stores/          # Estado (Zustand)
└── services/        # Cliente de Supabase
```

## Licencia 📄

MIT - Libre para usar y modificar
