# Configuración de Supabase

## 1. Crear Proyecto

1. Ve a https://supabase.com
2. Crea una cuenta o inicia sesión
3. Crea un nuevo proyecto llamado "gastitos"
4. Espera a que se complete la configuración

## 2. Configurar Google OAuth

1. En el dashboard de Supabase, ve a Authentication → Providers
2. Habilita Google
3. Crea credenciales en Google Cloud Console:
   - Ve a https://console.cloud.google.com
   - Crea un proyecto
   - Habilita Google+ API
   - Crea credenciales OAuth 2.0
   - Configura redirect URI: `https://tu-proyecto.supabase.co/auth/v1/callback`
4. Copia Client ID y Client Secret a Supabase

## 3. Variables de Entorno

Copia estas variables a tu archivo `.env`:

```
VITE_SUPABASE_URL=https://tu-proyecto.supabase.co
VITE_SUPABASE_ANON_KEY=tu_anon_key_aqui
```

Las encuentras en: Project Settings → API

## 4. Base de datos

- **Proyecto nuevo:** ejecuta `schema.sql` una sola vez en el SQL Editor. Nada más.
- **Proyecto existente:** ejecuta solo los archivos de `migrations/` que falten, en orden. Los de 2025 y 2026 son historial: ya están aplicados y no sirven para crear una base desde cero.

Para comparar una base existente con `schema.sql`, ejecuta `inspect.sql`. Solo lee la estructura, no tus datos.

## 5. Evitar la pausa por inactividad

Supabase pausa los proyectos gratuitos tras una semana sin actividad. Una tarea diaria de Vercel (`vercel.json` y `api/keepalive.ts`) actualiza una fecha en la tabla `keepalive`. Para activarla:

1. Ejecuta `migrations/20270101_keepalive.sql`.
2. En Vercel, Project Settings → Environment Variables (Production), crea `CRON_SECRET` con un texto aleatorio de al menos 16 caracteres, y comprueba que también estén `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY`.
3. Despliega a producción: las tareas programadas no corren en previews, y un cambio en las variables solo se aplica en el siguiente despliegue.
4. En Vercel → Cron Jobs, ejecútala una vez y comprueba que responda 200.
