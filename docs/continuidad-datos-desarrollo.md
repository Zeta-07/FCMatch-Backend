# Continuidad de datos de desarrollo — 30/11/2026

## Entorno vigente

La revisión personal usa una copia coherente de los datos originales de Fase 1, migrada a Fase 2. No se crea otra base vacía por fase. El directorio fechado identifica su procedencia: **es persistente, no temporal ni desechable**.

| Uso                                  | PostgreSQL                           | API                     | S3 / filer                         |
| ------------------------------------ | ------------------------------------ | ----------------------- | ---------------------------------- |
| Desarrollo personal vigente          | `127.0.0.1:5550/fcmatch`             | `http://localhost:3004` | `31333 / 31888`                    |
| Pruebas automatizadas separadas      | `127.0.0.1:5544/fcmatch_phase2_test` | instancias del arnés    | `28333 / 28888`                    |
| Revisión Fase 2 anterior, conservada | `127.0.0.1:5544/fcmatch_phase2`      | `3002`                  | `28333 / 28888`                    |
| Original archivado, apagado          | `127.0.0.1:5433/fcmatch`             | —                       | almacenamiento original conservado |

Datos vigentes: `.local/development-continuity-20261130/{postgres,storage}`. Perfiles privados: `.env.development` y `.env.test.development`; nunca versionarlos ni imprimirlos. El original `.env` no se modifica. S3 usa credenciales nuevas independientes, proveedor `s3-local` y bucket `fcmatch-dev-avatars`. Pruebas usan su propio servidor, credenciales y bucket. SMTP de cuentas: `1026`, visor `http://localhost:8026`; no son notificaciones de torneos.

## Arranque y comprobación

Con herramientas locales activadas, desde Backend, en terminales separadas y **solo si el servicio correspondiente está detenido**:

```powershell
./.local/development-continuity-20261130/start-postgres.ps1
node .local/start-storage.mjs
npm run dev:check
npm run dev
```

PostgreSQL arranca exclusivamente el clúster existente, sin inicializarlo; conserva `autovacuum=on`. No usar `scripts/postgres-local.ps1`, `initdb`, scripts de preparación de fases ni opciones `--init` para recuperar este entorno. Si falta un archivo o un puerto está ocupado, investigar; no borrar ni recrear.

`npm run dev` selecciona `.env.development` explícitamente, sin fallback a `.env`, sin migrar ni crear infraestructura. `dev:check` valida configuración y aislamiento, **no** conectividad/integridad. `DEVELOPMENT_ENV_FILE` permite seleccionar otro perfil explícito compatible; no debe apuntar al original. `npm run test:development` carga el perfil separado de pruebas: sus suites pueden modificar exclusivamente sus bases/buckets propios. Los comandos genéricos de CI no cambian.

Web y móvil cargan `http://localhost:3004/api/v1` desde su configuración local generada. Comprobar `/config.json` en `4200` y `8100`; después del cambio hacer recarga completa y login normal con correo/contraseña existentes. No copiar tokens ni pedir contraseñas al agente.

## Siguientes fases y recuperación

1. Reutilizar siempre este dataset y sus identificadores. No sincronizarlo con fixtures ni sembrar usuarios ficticios. Comprobar host, puerto, nombre de base, perfil y bucket antes de cualquier operación.
2. Antes de una migración autorizada: detener escrituras de la API, obtener un respaldo custom con `pg_dump`, verificar su catálogo con `pg_restore --list` y conservar una copia coherente del almacenamiento con metadatos y credenciales privadas. Para copias físicas, detener limpiamente PostgreSQL/SeaweedFS antes de copiar **todos** sus archivos; nunca copiar en caliente directorios de datos sin un mecanismo de backup consistente.
3. Registrar migraciones, recuentos/huellas y referencias de avatares antes y después, sin exponer datos personales. Aplicar solo pendientes mediante `npm run db:migrate:development`; nunca reescribir migraciones aplicadas ni ejecutar Down/reset. El arranque no sustituye esta autorización o respaldo.
4. Comprobar integridad, preservación de usuarios/hash/UUID/secuencias/perfiles y objetos antes de reanudar. Si falla, conservar evidencias y restaurar el conjunto BD/almacenamiento en **otro destino**, validarlo y cambiar perfiles explícitamente; nunca sobrescribir el original o una copia sana.
5. Proteger respaldos, claves y `.local` fuera de Git; mantener también una copia segura fuera del disco de trabajo. Esta operación dejó respaldo local verificado; no acredita un respaldo externo ni un simulacro completo de restauración.

## Verificación efectuada

- Copia física exacta de **2378 archivos PostgreSQL**; hashes del original sin cambios, original nunca arrancado. `pg_amcheck` satisfactorio en las cinco bases clonadas y backup custom con catálogo legible.
- Migraciones **6 → 7**, solo `1795363200000_notifications`; tabla nueva vacía. Datos anteriores, cuenta existente, UUID, hash de contraseña, perfiles y secuencia preservados exactamente.
- **93 archivos de almacenamiento** exactos; dos buckets, un objeto de 35 bytes, lecturas repetidas de contenido y metadatos coincidentes. Credenciales nuevas válidas; originales y acceso anónimo rechazados. El avatar de la cuenta original ya era `NULL`; no se eliminó ni inventó uno.
- Health y perfil público originales disponibles en API `3004`; configuraciones HTTP de ambos clientes verificadas en `3004`. Sin intentos de login del agente, restablecimientos, nuevas cuentas ni cambios a autenticación.
- Tres pruebas focalizadas de aislamiento, tipos, ESLint, formato y build del Backend. No se repite la regresión completa acreditada de Fase 2. La comprobación personal de credenciales queda al propietario.

Evidencias privadas ignoradas: `db-copy-evidence.json`, `storage-copy-evidence.json`, `profile-evidence.json` y `api-smoke.json` dentro del directorio de continuidad. No publicar manifiestos privados, dumps, hashes de contraseñas ni inventarios de objetos. Decisión correlativa: `FCMatch-Frontend/docs/decisiones.md` (repositorio independiente).
