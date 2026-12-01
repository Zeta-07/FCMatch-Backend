# Fase 4 — Bloque B operativo — 01/12/2026

## Estado final: respaldo restaurado, migración aplicada y servicios activos

El propietario aprueba Backend F4 y autoriza Frontend condicionado a verificar advertencias/dependencias y respaldar coherentemente los datos persistentes antes de migrar. Esta delegación trabaja solo en operaciones/documentación del Backend: sin cambios de negocio, clientes, commits, push, PR o fusiones.

**El coordinador puede conectar Frontend a la API de revisión `3004`.** Los bloqueos e intentos de los apartados siguientes se conservan como historia; quedan resueltos con la versión oficial corregida, nuevo clúster de pruebas, integración verde y migración verificada del apartado final. La base personal tiene ocho migraciones; API/almacenamiento/correo permanecen activos. No se declara cerrada Fase 4 ni se habilita F5.

## Respaldo efectivamente realizado

- Comprobación inicial de listeners: sin servicios en `5433`, `5544`, `5550`, `5560`, `3004`, `31333`, `31888`, `28333`, `28888`, `1026`, `8026`; tampoco procesos `postgres.exe`, `weed.exe` o `node.exe` activos. Se comprueban adicionalmente los puertos internos del almacenamiento antes de copiar.
- Copia física exclusiva, sin sobrescritura, de **todo** `development-continuity-20261130/postgres` y **todo** `storage`, incluida configuración, credenciales, metadatos y archivos auxiliares. Perfiles privados de desarrollo/pruebas y credencial administrativa se conservan también fuera de Git.
- Inventarios SHA-256 anteriores/posteriores y del destino coinciden exactamente; ningún archivo se copia en caliente. El respaldo físico permanece sin arrancar ni modificar. El PID histórico del almacenamiento había sido reutilizado por un proceso ajeno; se verifica su identidad real, no se detiene ni modifica ese proceso.
- Se crea una **segunda copia mutable** del PostgreSQL respaldado, arrancada exclusivamente en loopback `5560`. Recupera correctamente el WAL de la interrupción previa. No se declara que el apagado anterior fuese limpio; la consistencia recuperada se demuestra con la restauración posterior.
- `pg_dump --format=custom`, catálogo `pg_restore --list` legible y **restauración real** en otra base nueva del clúster aislado. Lecturas en transacciones `REPEATABLE READ READ ONLY` demuestran igualdad de todas las filas de todas las tablas existentes, filas de migraciones, identidad completa de las cuentas y estado lógico de todas las secuencias (`last_value`, `is_called`). No se imprimen datos personales, UUID, números públicos ni hashes de contraseñas.
- Se apaga limpiamente `5560`. Solo entonces se arranca brevemente el dataset personal `5550` y se verifica su identidad lógica contra el respaldo restaurado. Todas las filas/identidades/secuencias permanecen exactas, con **7 migraciones y sin tablas de torneos**.
- El inventario del original archivado `5433` coincide con su manifiesto histórico; nunca se arranca. El almacenamiento permanece apagado e idéntico. El respaldo físico se vuelve a verificar íntegro después de la comprobación.

Destino privado ignorado: `.local/backups/phase4-frontend-20261201-1796138675933/`. No acredita respaldo externo a este disco. Incluye `offline-proof.json`, `source-before.json`, `verified-physical.json`, `postgres/`, `storage/`, `private-config/`, `fcmatch-before-phase4.dump`, catálogo, resultado de restauración, snapshots lógicos y `blocked-unmigrated-verified.json`. **No publicar este contenido.** El puntero privado `.local/phase4-ops-current.json` y `.local/phase4-backend-ops.mjs` permiten al coordinador recuperar el procedimiento sin adivinar rutas.

## Las seis advertencias OpenAPI

`npm run api:lint`: salida **0**, contrato válido, seis advertencias sin desactivar reglas:

1. Cinco `no-ambiguous-paths`: `/tournaments/join/{code}` frente a `/{id}/members`, `join`, `transfer`, `cancel`, `start`. La herramienta compara plantillas sin considerar validadores y, en varios casos, verbos distintos. Express registra el GET público `/join/:code` antes de rutas dinámicas. El código exige 32 caracteres base64url; `id` exige UUID. Las palabras reservadas de esas rutas no son códigos válidos y `join` no es UUID. No aparece una operación válida que colisione con otra válida. Comprobado en rutas y DTO existentes; no se cambia el contrato ni se añade un éxito ficticio.
2. `operation-2xx-response` en `startTournament`: deliberado porque figura `planned`. El servicio verifica sesión/propietario/estado y rechaza inicio con `409 COMPETITION_NOT_AVAILABLE`; no genera competición, partidos ni eventos de F5. No existe 2xx real que documentar.

Esta revisión reproduce las advertencias y verifica la implementación estáticamente; **no añade ni atribuye nuevas pruebas HTTP**. Las 176 pruebas verdes del candidato F4 anterior no se repiten ni se suman otra vez.

## Bloqueo nuevo: auditoría de dependencias

Node local **26.14.0** y npm **12.2.3**. `npm run build` correcto. `npm outdated --json` identifica AWS SDK S3/presigner `3.1181.0 → 3.1182.0`; TypeScript permanece `6.0.3`, con incompatibilidad de peers ya documentada para `7.0.2`.

La auditoría actual **no reproduce** el cero de la entrega anterior:

- `npm audit`: salida **1**, cuatro entradas vulnerables: tres críticas contando el paquete afectado y sus dependientes, una moderada; no son cuatro vulnerabilidades independientes demostradas.
- `cross-spawn@7.0.6`: advisory `GHSA-ghv9-86vm-4v8m`, ejecución de comandos al lanzar batch en Windows. El árbol incluye generador Hey API, SDK MCP y ESLint; **también** `argon2 → cross-env → cross-spawn`, por lo que `npm audit --omit=dev` sigue fallando con una entrada crítica. La presencia transitiva no prueba explotación desde una petición de la API, pero impide afirmar auditoría de producción limpia.
- `glob@14.0.3`, fijado por override: advisory `GHSA-qxr8-q827-836c`, moderado, límites de expansión de llaves en patrones de exclusión. El registro confirma `14.0.6` disponible.
- El registro confirma `cross-spawn@8.0.0`; **no** existe `7.0.7`. No se fuerza un major transitivo ni se ejecuta `npm audit fix --force`: npm propone además un downgrade incompatible de Hey API. Corresponde al coordinador autorizar/gestionar una actualización compatible o un override explícito validado, en etapa y commit separados.

Los JSON privados de auditoría completa/producción, cadena de dependencias, outdated, consultas de versiones, lint OpenAPI y build permanecen en el directorio de respaldo. No se modifica `package.json`, lock ni dependencias en esta delegación.

## Intento previo y estado final

El control previo a migrar falló al consultar `data_directory` con el usuario de aplicación (`42501`, permisos correctamente restringidos), **antes de ejecutar el comando de migración**. El script privado corrige la comprobación para usar la credencial administrativa existente solo en esa lectura; no concede permisos ni cambia credenciales. El hallazgo posterior de auditoría mantiene cerrada la puerta de migración.

`5550` se apaga limpiamente tras verificar la preservación. `5560` también apagado. No se arrancan API `3004`, almacenamiento `31333/31888`, pruebas ni correo `1026/8026`. No hay nuevos usuarios, fixtures, login, resets, cambios de hash o modificación de avatares.

## Reanudación por el coordinador

1. Resolver el bloqueo de dependencias y validar auditoría/build/controles focales; no confundirlo con las seis advertencias OpenAPI aceptables.
2. Comprobar listeners, perfiles privados autoritativos y evidencia restaurada. Arrancar solo el PostgreSQL persistente existente con su lanzador; nunca inicializar ni tocar `5433`.
3. Ejecutar el modo privado `migrate` con Node local: valida destino, respaldo, identidad de todas las tablas/secuencias y pendiente única; invoca **`npm run db:migrate:development`**. Si el dataset cambia mientras tanto, detenerse: no reutilizar a ciegas este baseline.
4. Exigir `7 → 8`, solo `1796054400000_tournaments`, dos tablas nuevas vacías y preservación exacta de todo lo anterior salvo fila/secuencia de migraciones. Actualizar entonces `continuidad-datos-desarrollo.md`, nunca anticipadamente.
5. Solo tras esa verificación, arrancar almacenamiento persistente y API real `3004`, con guardas de listeners y perfiles. Investigar el lanzador existente SMTP/visor antes de arrancarlos; no sustituirlo por el capturador de `1025` que descarta correos.

## Segundo preflight autorizado — auditoría resuelta, incompatibilidad comprobada

El coordinador autoriza ajustes de dependencias y establece overrides `glob@14.0.6` y `cross-spawn@8.0.0`. Se ejecutan correctamente `npm update @aws-sdk/client-s3 @aws-sdk/s3-request-presigner --ignore-scripts` y `npm install --ignore-scripts`, sin `audit fix --force` ni downgrade. Ambas auditorías, completa y `--omit=dev`, pasan ahora con **cero vulnerabilidades**. Esta actualización modifica el lock; el fallo de seguridad inicial queda conservado como historia, no se borra.

**La compatibilidad no pasa.** El major 8 de cross-spawn es ESM y exporta únicamente `spawn` y `spawnSync`; elimina el callable/default anterior y `.sync`. La condición Node `>=22.13.0` es compatible con Node 26.14.0, pero no garantiza compatibilidad de API:

- ESLint instalado hace `require('cross-spawn')` y llama `.sync`. Prueba real `eslint --env-info`: salida **2**, `spawn.sync is not a function`.
- SDK MCP instalado importa `spawn` como default. Importación real de `@modelcontextprotocol/sdk/client/stdio.js`: salida **1**, porque el paquete ya no exporta default.
- `npm run api:generate`: salida **1** con el árbol actualizado. Se comprueban hashes de todos los modelos **antes y después**: permanecen idénticos; no se modifica `src/shared/api`. Esto **no** equivale a una regeneración exitosa.
- `cross-env` instalado ya usa el export nombrado `spawn`, pero esa compatibilidad parcial no corrige los otros consumidores.

Evidencias nuevas exclusivas, sin sobrescribir las anteriores: `dependency-preflight-1796139199835/` dentro del respaldo privado indicado arriba. Incluyen ambas auditorías verdes, fallos CLI/importación/generación y manifiestos de modelos iguales.

El override puro no se presenta como solución terminada. Resolver exige consumidores compatibles o una adaptación explícita y durable; no se parchea `node_modules`, no se añade un loader/shim ni se modifica código ajeno al alcance sin decisión del coordinador. La regresión completa única del nuevo árbol queda **pendiente de resolver la incompatibilidad**, no se arranca infraestructura para suites destinadas a fallar antes del negocio. Sigue sin migración ni API de revisión; no se repite el respaldo físico ya verificado.

## Adaptación durable autorizada

El coordinador autoriza explícitamente `vendor/cross-spawn-compat/`: paquete privado local `@fcmatch/cross-spawn-compat@1.0.0`, CommonJS, Node `>=22.13.0`. Su único código delega los exports callable/default, `.sync`, `spawn` y `spawnSync` a las dos funciones del **paquete oficial corregido 8.0.0**, instalado con el alias `cross-spawn-runtime`. No copia parsing, escapes, selección de shell ni algoritmos de cross-spawn. No se publica el paquete ni se parchea `node_modules`.

npm 12 admite `overrides.cross-spawn = file:vendor/cross-spawn-compat`. Los consumidores ESLint, Hey API, MCP y cross-env resuelven al adaptador local. El alias oficial se declara también como dependencia raíz para que npm instale el runtime del paquete enlazado en instalaciones normales y CI; se conserva en el manifiesto del adaptador. El alias tiene otra clave y no recibe el override, evitando recursión. El árbol completo pasa `npm ls --all`; la versión oficial del runtime es exactamente 8.0.0, sin rama vulnerable 7.

Cinco pruebas focales en `tests/cross-spawn-compat.test.ts` verifican resolución real de consumidores, identidades de funciones, CJS/ESM legacy y nuevo, importación MCP sin abrir servidores, ejecución async/sync de Node con metacaracteres literales y `shell:false`, y errores ENOENT en ambas variantes. Los primeros intentos de estas pruebas descubrieron condiciones de exports solo-import de cross-env/Hey API y un tipo de error de Node: se corrige únicamente el arnés para resolver el punto real de entrada/import y tipar `ErrnoException`; no se relajan aserciones. El adaptador necesita CommonJS de forma deliberada: excepción ESLint localizada exclusivamente en esa línea `require`, no un debilitamiento global.

Validación efectiva del adaptador: generación OpenAPI normal **exit 0 y todos los hashes de modelos idénticos**, CLI real ESLint correcto, importación MCP correcta, Argon2 hash/verify efímero correcto sin imprimir hashes, auditorías completas/producción **0**, árbol npm válido. Instalación `npm ci --ignore-scripts` en destino ignorado nuevo con `vendor/` copiado: correcta, lock idéntico, runtime/adaptador/MCP/Argon2 correctos y auditoría limpia. Evidencias nuevas: `adapter-verification-1796139577702/` dentro del respaldo privado. La copia física original no se vuelve a crear ni se altera.

Se mantiene `glob@14.0.6`, patch corregido del major 14 ya usado. Aunque el registro ofrece major 15, forzarlo sobre consumidores que requieren 14 añadiría otra ruptura de compatibilidad sin necesidad de seguridad; la excepción queda explícita y acotada. AWS SDK actualizado al estable disponible. TypeScript conserva la restricción de peers ya documentada. El coste de mantenimiento añadido es el adaptador mínimo y sus cinco pruebas: se podrá retirar cuando los consumidores soporten nativamente la API 8.

## Regresión integrada: bloqueada por infraestructura de pruebas

Se ejecuta **una vez** `npm run check` con Node 26.14.0/npm 12.2.3 a través de `.local/fase4-run.mjs`, que aplica y valida el perfil separado de pruebas. Solo se reanudan el PostgreSQL existente `5544` y SeaweedFS `28333/28888` del worktree de pruebas, sin inicializar clúster, modificar perfiles ni usar `5550`. El log de almacenamiento usa un nombre nuevo; se preservan los anteriores.

- Skills, TypeScript, ESLint, formato y lint OpenAPI pasan; las seis advertencias aceptadas permanecen visibles.
- Unitarias/HTTP/contrato/configuración: **88/88**, sin fallos/omitidas/canceladas; incluyen las cinco nuevas del adaptador, no se suman de nuevo.
- Integración: hay fallos y la regresión **no queda verde**. PostgreSQL informa repetidamente `could not open file "global/6100": No such file or directory`. Diagnóstico de solo lectura identifica `pg_subscription`, relación compartida mapeada a `global/6100`; el archivo no existe en el directorio actual del clúster de pruebas. El catálogo conserva ocho migraciones, pero eso no acredita integridad del clúster.
- Se detiene exclusivamente el runner de integración propio y sus hijos, identificado por sus argumentos, cuando permanece abierto tras fallos repetidos. El comando integrado termina con salida **1**. No se atribuye un recuento final de integraciones aprobadas a una ejecución interrumpida.
- No se recrea el archivo de catálogo, no se ejecuta `initdb`, no se hace reset ni se borran/restauran bases automáticamente. La causa del archivo ausente **no se establece** y no se infiere pérdida de datos personales. Se requiere decisión del coordinador para diagnosticar/recuperar el entorno de pruebas en un destino autorizado.

Log integrado exclusivo: `.local/fase4-b-adapter-full-check-20261201104051269.log`. Diagnóstico y copia persistente de logs PostgreSQL en el respaldo ignorado: `test-infrastructure-blocker-*.json` y `test-postgres-startup-and-errors-*.log`.

Estado al entregar este bloqueo: `5544` PID **10184**, S3/filer `28333/28888` PID **10212**, solo loopback. Desarrollo `5550`, copia `5560`, original archivado `5433`, API `3004`, almacenamiento personal `31333/31888`, SMTP/visor `1026/8026` permanecen apagados. La migración de desarrollo sigue **sin invocarse**, con siete migraciones acreditadas antes de este preflight; ninguna suite se conecta allí. El respaldo físico restaurado se conserva sin repetirlo. No habilitar todavía la conexión del Frontend.

Se localiza y revisa el lanzador privado de correo previo `fcmatch-fase2-integrada-runtime/.local/review-mail.mjs`: usa SMTP `1026`, visor `8026` restringido a loopback, contenido escapado, solo memoria y TTL de 15 minutos. Su arranque se difiere hasta resolver el bloqueo y aplicar la migración; no se sustituye por el capturador de `1025`.

## Recuperación aislada autorizada, sin reparar el clúster anterior

El coordinador autoriza crear **otro clúster de pruebas**, no recuperar archivos individuales ni reinicializar el de `5544`. Se comprueba que el runner anterior terminó y que listener/PID/`postmaster.pid` pertenecen exactamente al PostgreSQL arrancado en el worktree anterior; `pg_ctl -D` sobre esa ruta lo apaga limpiamente. El directorio y todos sus datos se conservan, sin borrar ni reparar.

Destino nuevo exclusivo: `.local/testing-phase4-20261201-1796140085194/postgres`, PostgreSQL 18.6 en loopback `5546`, inicializado únicamente en ese destino ausente, con SCRAM y contraseñas aleatorias privadas. Rol de aplicación `fcmatch`: `NOSUPERUSER NOCREATEDB NOCREATEROLE`, propietario de dos bases distintas `fcmatch_phase4` y `fcmatch_phase4_test`. El administrador local permanece separado. Ninguna cuenta personal se copia, siembra ni recrea en desarrollo; las suites usan únicamente fixtures propias en `_test`.

Perfil privado nuevo `.env.test.phase4`, derivado de `.env.test.development` conservando todos los valores excepto ambas conexiones PostgreSQL, ahora en `5546`. S3/filer de pruebas siguen `28333/28888` con credenciales/bucket de pruebas existentes, sin reset. Runner nuevo ignorado `.local/phase4-acceptance-run.mjs`: exige ambas conexiones loopback `5546`, nombres exactos distintos, sufijo `_test`, esquema PostgreSQL, entorno local/test y S3/filer separados; rechaza `5550` y `5433`, sin fallback, arranque, reset ni migración implícita.

Se repite únicamente la integración que no quedó acreditada; las 88 unitarias y controles estáticos verdes anteriores no se ejecutan de nuevo en bloque. La referencia de pruebas en `.env.development` solo se cambiará después de `93/93`, preservando exactamente los demás valores y respaldando el perfil anterior.

## Resultado final — bloqueos resueltos y revisión habilitada

### Dependencias oficiales, sin adaptador propio

El coordinador detecta una alternativa que el primer preflight no había investigado: **cross-spawn oficial 7.1.2**. Consultar la inexistencia de 7.0.7 no demostraba ausencia de una versión corregida del major 7. Se verifica en el registro que 7.1.2 es estable, con Node `>=8`, y en el [changelog oficial del tag](https://github.com/moxystudio/node-cross-spawn/blob/v7.1.2/CHANGELOG.md): 7.1.0 corrige escapes de comandos/argumentos, 7.1.1 exige comillas y 7.1.2 ejecuta batch por la ruta resuelta en Windows. El archivo oficial de entrada conserva callable/default, `.spawn` y `.sync`.

Por indicación explícita se reemplaza el override por **`cross-spawn: 7.1.2`**, necesario porque Hey API fija exactamente 7.0.6. Se eliminan únicamente los dos archivos propios del adaptador, su alias raíz y las referencias locales del lock, incluido un registro extraneous vacío que npm conservaba. No queda adaptador, alias runtime ni dependencia `file:vendor`; no se vuelve a la versión vulnerable 7.0.6 ni se degrada un consumidor. Elegir el major 7 corregido y compatible sustituye explícitamente el intento incompatible del 8 y la adaptación intermedia ya autorizada.

Las cinco pruebas se conservan adaptadas en `tests/cross-spawn.test.ts` sobre el **paquete oficial**, sin aserciones de una API 8 inventada para el 7. Verifican versiones/resolución desde cada consumidor —npm puede instalar copias físicas distintas de la misma versión—, CJS/ESM default y named sync, literales sin shell, async/sync y ENOENT. No se añaden APIs ni capas propias. El primer intento focal tras el cambio asumía que una dependencia transitiva estaría hoisted en raíz; se corrige solo el arnés para resolver desde ESLint y los demás consumidores reales.

Controles del candidato oficial final: auditorías completa/producción **0**, árbol npm válido, generación OpenAPI normal **exit 0/modelos idénticos**, CLI ESLint real, MCP importado sin servidor, Argon2 hash/verify efímero, **8/8 pruebas focales** (5 procesos + 3 configuración), tipos, ESLint y build correctos. Instalación limpia sin copiar vendor: npm ci correcto, lock idéntico, runtime/MCP/Argon2 y auditoría limpios. Se verifica otra instalación final después de retirar el registro extraneous del lock, también sin adaptador y con lock idéntico. Evidencias: `official-spawn-verification-1796140342803/` y `final-official-clean-install-*.json` en el respaldo ignorado. El intento focal fallido previo permanece separado.

### Integración y enlaces de perfiles

El runner nuevo termina **93/93**, salida **0**, sin fallos/omitidas/canceladas, 148,404 s: `.local/fase4-b-integration-5546-20261201104828739.log`. Por instrucción del coordinador no se interrumpe esa ejecución iniciada con la adaptación intermedia. El cambio posterior al major 7 oficial se valida con los gates focales de dependencia anteriores, sin repetir componentes de negocio intactos ni atribuirles otra regresión completa. Las 88 unitarias verdes anteriores incluyen las cinco del adaptador intermedio; las cinco equivalentes finales sobre el paquete oficial quedan acreditadas por separado y no se suman como cobertura distinta.

Solo después del resultado verde se cambian **dos referencias** de `.env.development`: `TEST_DATABASE_URL` a `5546/fcmatch_phase4_test` y `DEVELOPMENT_TEST_ENV_FILE` a `.env.test.phase4`. Comparación de todos los demás valores exacta y copia privada del perfil anterior conservada; `.env`, conexiones personales, secretos y contraseñas intactos. `npm run dev:check` acepta efectivamente el perfil vigente. No se cambia el lanzador versionado ni se añade fallback.

### Migración única y preservación

Se arranca exclusivamente el PostgreSQL personal existente. El guard operativo comprueba identidad de instancia/ruta con lectura administrativa, baseline lógico igual al respaldo restaurado y única pendiente `1796054400000_tournaments`. Invoca **`npm run db:migrate:development`**, salida 0. Resultado: **7 → 8**, registros antiguos de migración exactos, tablas nuevas `tournaments` y `tournament_members` **vacías**. Todas las filas anteriores y cuentas completas coinciden; conservados hashes, UUID, public_id/public_number, perfiles, avatares y secuencias previas, salvo el avance previsto de la secuencia de migraciones.

El almacenamiento todavía apagado coincide físicamente con el respaldo al migrar; la copia física PostgreSQL/almacenamiento permanece exacta e inmutable. Original `5433` nunca arrancado y físicamente idéntico al manifiesto histórico. No se repite el respaldo ni se ejecutan Down/reset, fixtures, login o modificaciones de cuentas en desarrollo. Evidencias: `logical-after.json`, `migration-result.json`, `migration-verified.json` y `development-test-link-*.json` dentro del respaldo privado.

### Runtime activo y comprobación final

Se reanudan almacenamiento persistente, correo/visor y API real con herramientas existentes y logs **nuevos**, sin sobrescribir los anteriores. Primer intento API coincide con la inicialización de SeaweedFS y sale por `ECONNREFUSED 31333`; se conserva ese log, se comprueba readiness autenticado del almacenamiento y se arranca API una sola vez después. No se cambia código para ocultar el fallo ni se altera configuración. El primer smoke asumía incorrectamente 400 para DTO de código inválido: se corrige únicamente la expectativa operativa a **422**, conforme al comportamiento/contrato existente; el smoke final pasa.

| Servicio                                         | Puerto             | PID al verificar | Estado                     |
| ------------------------------------------------ | ------------------ | ---------------- | -------------------------- |
| PostgreSQL personal                              | 5550               | 11968            | activo, 8 migraciones      |
| PostgreSQL pruebas nuevo                         | 5546               | 19844            | activo, aislado            |
| S3/filer personal                                | 31333 / 31888      | 16812            | activo, persistente        |
| S3/filer pruebas                                 | 28333 / 28888      | 10212            | activo, separado           |
| API personal                                     | 3004               | 19092            | activa, `.env.development` |
| SMTP/visor local                                 | 1026 / 8026        | 19808            | activo, memoria/TTL        |
| Original / test anterior / copia de verificación | 5433 / 5544 / 5560 | —                | apagados                   |

Lectura íntegra de los dos buckets/un objeto personal: payload y metadatos exactos frente al inventario respaldado. Health y perfil público original `200`; listado privado sin sesión `401`; código público inválido `422`; visor `200`. No se muestran datos personales ni se realizan intentos de login. Evidencia `review-runtime-*.json`. Estos PID son una observación puntual, no una garantía tras reiniciar el harness; comprobar listeners antes de cualquier nuevo arranque.

El coordinador puede continuar Frontend contra **`http://localhost:3004/api/v1`**. Para fixtures/suites aisladas, usar **`.env.test.phase4`** o `node .local/phase4-acceptance-run.mjs run ...`; no `5550` ni el perfil histórico de `5544`. Servicios quedan activos. Sin commits del delegado, push, PR, merges, cambios de fuentes de negocio o clientes. Fase 4 no cerrada; RF-09/Fase 3, F5 y R2 real siguen pendientes.
