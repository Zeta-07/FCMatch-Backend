# Continuidad de datos de desarrollo — actualizado 01/12/2026

## Entorno vigente

La revisión personal usa la misma copia coherente de los datos originales de Fase 1, migrada a Fase 2 y después a Backend Fase 4. No se crea otra base personal vacía por fase. El directorio fechado identifica su procedencia: **es persistente, no temporal ni desechable**.

| Uso                                  | PostgreSQL                           | API                     | S3 / filer                         |
| ------------------------------------ | ------------------------------------ | ----------------------- | ---------------------------------- |
| Desarrollo personal vigente          | `127.0.0.1:5550/fcmatch`             | `http://localhost:3004` | `31333 / 31888`                    |
| Pruebas automatizadas vigentes       | `127.0.0.1:5546/fcmatch_phase4_test` | instancias del arnés    | `28333 / 28888`                    |
| Revisión aislada/fixtures Fase 4     | `127.0.0.1:5546/fcmatch_phase4`      | solo arnés autorizado   | `28333 / 28888`                    |
| Clúster de pruebas anterior, apagado | `127.0.0.1:5544`                     | no usar                 | no reutilizar sus BD               |
| Original archivado, apagado          | `127.0.0.1:5433/fcmatch`             | —                       | almacenamiento original conservado |

Datos personales vigentes: `.local/development-continuity-20261130/{postgres,storage}`. Perfiles privados autoritativos: `.env.development` y **`.env.test.phase4`**; nunca versionarlos ni imprimirlos. `.env.test.development` se conserva como perfil histórico, no es el destino vigente. El original `.env` no se modifica. S3 usa credenciales independientes, proveedor `s3-local` y bucket `fcmatch-dev-avatars`. Pruebas usan su propio servidor, credenciales y bucket. SMTP de cuentas: `1026`, visor `http://localhost:8026`; no son notificaciones de torneos.

El nuevo clúster de pruebas vive en `.local/testing-phase4-20261201-1796140085194/postgres`; su puntero privado es `.local/phase4-test-current.json`. Puerto `5546`, loopback/SCRAM, rol de aplicación sin superusuario/creación de bases/roles, dos bases independientes propiedad de la aplicación. El clúster anterior del worktree en `5544` se conserva **sin reparar, borrar ni reinicializar**, apagado limpiamente: presenta archivos de catálogo ausentes y no debe reutilizarse como si estuviera sano. Se desconoce la causa; esto no implica pérdida del dataset personal.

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

Tras `93/93` integraciones verdes se cambian únicamente `TEST_DATABASE_URL` y `DEVELOPMENT_TEST_ENV_FILE` en `.env.development` para apuntar a `5546`/`.env.test.phase4`. Su conexión personal `5550`, contraseñas, secretos, puertos y demás configuración permanecen idénticos; perfil anterior respaldado. Para aceptación explícita existe el runner ignorado `node .local/phase4-acceptance-run.mjs run ...`: valida nombres exactos `fcmatch_phase4`/`fcmatch_phase4_test`, puerto `5546`, loopback y S3/filer `28333/28888`, sin fallback. No usar el runner histórico que fija `5544`.

Web y móvil cargan `http://localhost:3004/api/v1` desde su configuración local generada. Comprobar `/config.json` en `4200` y `8100`; después del cambio hacer recarga completa y login normal con correo/contraseña existentes. No copiar tokens ni pedir contraseñas al agente.

## Siguientes fases y recuperación

1. Reutilizar siempre este dataset y sus identificadores. No sincronizarlo con fixtures ni sembrar usuarios ficticios. Comprobar host, puerto, nombre de base, perfil y bucket antes de cualquier operación.
2. Antes de una migración autorizada: detener escrituras de la API, obtener un respaldo custom con `pg_dump`, verificar su catálogo con `pg_restore --list` y conservar una copia coherente del almacenamiento con metadatos y credenciales privadas. Para copias físicas, detener limpiamente PostgreSQL/SeaweedFS antes de copiar **todos** sus archivos; nunca copiar en caliente directorios de datos sin un mecanismo de backup consistente.
3. Registrar migraciones, recuentos/huellas y referencias de avatares antes y después, sin exponer datos personales. Aplicar solo pendientes mediante `npm run db:migrate:development`; nunca reescribir migraciones aplicadas ni ejecutar Down/reset. El arranque no sustituye esta autorización o respaldo.
4. Comprobar integridad, preservación de usuarios/hash/UUID/secuencias/perfiles y objetos antes de reanudar. Si falla, conservar evidencias y restaurar el conjunto BD/almacenamiento en **otro destino**, validarlo y cambiar perfiles explícitamente; nunca sobrescribir el original o una copia sana.
5. Proteger respaldos, claves y `.local` fuera de Git; mantener también una copia segura fuera del disco de trabajo. Esta operación dejó respaldo local verificado; no acredita un respaldo externo ni un simulacro completo de restauración.

## Verificación efectuada

### Fase 4 — 01/12/2026

- Respaldo físico offline exclusivo de todo PostgreSQL/almacenamiento/configuración privada; manifiestos SHA-256 exactos. El respaldo nunca se arranca: otra copia mutable en `5560` permite dump custom, catálogo legible y **restauración efectiva** en base nueva, con todas las filas/identidades/secuencias lógicas iguales. Se apaga `5560`; el respaldo físico queda inmutable. No acredita una copia externa a este disco.
- Antes de migrar, el dataset personal coincide lógicamente con el respaldo restaurado. Se aplica **solo** `1796054400000_tournaments`, mediante `npm run db:migrate:development`: **7 → 8**, registros anteriores de migraciones exactos y únicas tablas nuevas `tournaments`/`tournament_members`, ambas vacías.
- Todas las tablas anteriores, cuentas completas, hashes de contraseñas, UUID, `public_id`, `public_number`, perfiles y secuencias previas permanecen exactos; solo cambian la fila/secuencia de migraciones previstas. No se crean cuentas, se inician sesiones, se resetean contraseñas ni se alteran avatares.
- Original archivado `5433` apagado y físicamente idéntico al manifiesto histórico. Almacenamiento personal: dos buckets/un objeto, contenido y metadatos idénticos al inventario respaldado, sin reset.
- Nuevo entorno aislado: **93/93 integraciones**, sin fallos/omitidas/canceladas. Las 88 unitarias y controles estáticos ya verdes no se repiten en bloque. Corrección final usa **cross-spawn oficial 7.1.2**, sin adaptador/alias locales, ambas auditorías cero, generación OpenAPI con modelos idénticos, ocho pruebas focales de procesos/configuración, build e instalación limpia correctos. La regresión integral anterior fallida en `5544` se conserva como historia, no se reclasifica como éxito.
- Servicios personales activos y verificados: health/perfil público `200`, listado privado sin sesión `401`, código de ingreso inválido `422`, visor de correo `200`. API `3004` carga exclusivamente `.env.development`. No se modifica configuración/origen de los clientes en esta intervención.

Respaldo/evidencias privados ignorados: `.local/backups/phase4-frontend-20261201-1796138675933/`, con restauración, snapshots antes/después, `migration-verified.json`, auditorías, instalaciones limpias, diagnóstico histórico y `review-runtime-*.json`. [Detalle operativo e intentos previos](fase-4-bloque-b-operacion.md). Fase 4 no se declara cerrada; Fase 3/RF-09 y competición F5 siguen pendientes.

### Continuidad inicial — 30/11/2026

- Copia física exacta de **2378 archivos PostgreSQL**; hashes del original sin cambios, original nunca arrancado. `pg_amcheck` satisfactorio en las cinco bases clonadas y backup custom con catálogo legible.
- Migraciones **6 → 7**, solo `1795363200000_notifications`; tabla nueva vacía. Datos anteriores, cuenta existente, UUID, hash de contraseña, perfiles y secuencia preservados exactamente.
- **93 archivos de almacenamiento** exactos; dos buckets, un objeto de 35 bytes, lecturas repetidas de contenido y metadatos coincidentes. Credenciales nuevas válidas; originales y acceso anónimo rechazados. El avatar de la cuenta original ya era `NULL`; no se eliminó ni inventó uno.
- Health y perfil público originales disponibles en API `3004`; configuraciones HTTP de ambos clientes verificadas en `3004`. Sin intentos de login del agente, restablecimientos, nuevas cuentas ni cambios a autenticación.
- Tres pruebas focalizadas de aislamiento, tipos, ESLint, formato y build del Backend. No se repite la regresión completa acreditada de Fase 2. La comprobación personal de credenciales queda al propietario.

Evidencias privadas ignoradas: `db-copy-evidence.json`, `storage-copy-evidence.json`, `profile-evidence.json` y `api-smoke.json` dentro del directorio de continuidad. No publicar manifiestos privados, dumps, hashes de contraseñas ni inventarios de objetos. Decisión correlativa: `FCMatch-Frontend/docs/decisiones.md` (repositorio independiente).
