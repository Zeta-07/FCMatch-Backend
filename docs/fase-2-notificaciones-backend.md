# Fase 2 — Backend de notificaciones internas

## Integración local sobre Fase 1 publicada — 29/11/2026

Autorización vigente: completar Fase 2 con commits exclusivamente locales, sin push, PR, fusiones ni reescritura del historial. La rama nueva `feature/fase-2-notificaciones-integrada` parte de `main=ded15c822e81d5a2d2b3942635026eb333a1a817`. La rama y el worktree originales permanecen intactos en `7a398132f1462e4a9d78e810413c11ba8b68f274`.

| Original preservado                        | Cherry-pick `-x` integrado | Responsabilidad      |
| ------------------------------------------ | -------------------------- | -------------------- |
| `8d8a233e8ff24a4843c3afe0cb8c3536eaef73af` | `e3d751a`                  | Persistencia         |
| `1b122bda0c87941b200f025eba6fbc7249d10e59` | `de99d06`                  | API y contrato       |
| `a882c9af573845ba473cfe0bd1ca5fa8405c6d54` | `3aecede`                  | Pruebas              |
| `7a398132f1462e4a9d78e810413c11ba8b68f274` | `aba7098`                  | Historial documental |

Los dos conflictos fueron documentales: comentario equivalente del aislamiento de perfiles (se conserva el de Fase 1) y secciones acumulativas de decisiones (se conservan ambas). Se mantienen la verificación de credenciales previa a ofrecer verificación de correo, el OpenAPI actualizado, scripts, catálogo y cierres de Fase 1. **S7-D-001 está cerrado por retirada oficial**, conforme a `cierre-s7-d-001-2026-11-26.md`; todas las menciones siguientes a abierto/alta o Fase 1 pendiente son exclusivamente antecedentes del 22/11, no estados vigentes.

### Arnés aislado y comprobación previa a actualizar dependencias

Los tests de perfiles/almacenamiento permiten `S3_ENDPOINT`, `TEST_STORAGE_CREDENTIALS_FILE` y `TEST_FILER_ENDPOINT`, preservando sus valores por defecto y todas las aserciones. No se cambian umbrales, limitadores ni código de negocio para lograr éxito. La migración nueva conserva exactamente su SQL; se fija LF para este archivo con `.gitattributes` (la primera comprobación de formato detectó CRLF), sin modificar las seis migraciones anteriores.

Ejecución previa a actualizar el lock: **68/68 unitarias y 81/81 integración**, cero fallos, canceladas u omitidas; integración 151,433 s. Son resultados de ese candidato previo, no acreditación del lock posterior. Tipos, ESLint, build y lint OpenAPI correctos; dos generaciones consecutivas idénticas. El primer `format:check` detectó decisiones y CRLF de la migración nueva; se corrige sin ocultar ese fallo.

La ejecución carga `.env` del worktree en memoria, valida PostgreSQL loopback `5544` y BD `_test`, y dirige S3/filer a `28333/28888` con credenciales propias del entorno aislado. No usa PostgreSQL `5433`, S3 `8333` ni interrumpe API `3000`. Solo los runners de tests crean datos sintéticos `_test`; no se crean notificaciones ficticias de desarrollo. La bandeja real vacía es esperable hasta productores de fases posteriores.

### Herramientas y actualización compatible

El registro oficial de Node informa `26.13.1` LTS; npm informa `12.2.3`. `npm outdated` detectó actualizaciones estables frente al cierre anterior; auditoría inicial cero. Se actualiza npm local a 12.2.3. TypeScript 7.0.2 no es compatible con el peer actual de `typescript-eslint` (`>=4.8.4 <6.1.0`) ni Angular 22.3.0 (`>=6.0 <6.1`); se conserva explícitamente 6.0.3, sin downgrade silencioso ni beta.

El primer `npm update --ignore-scripts` supera su timeout; el siguiente intento confirma `EBUSY` de la DLL de sharp usada por el API original. No se detiene dicho API ni se presenta el intento como éxito. `npm update --package-lock-only --ignore-scripts` resuelve el lock compatible y devuelve cero vulnerabilidades. La instalación y validación final del nuevo lock se documentan a continuación.

### Validación definitiva del candidato actualizado

Con autorización expresa se prepara una copia fiel de **250 archivos candidatos versionados**, sin `.env`, secretos, datos, `node_modules` previo ni artefactos. Cada archivo se compara con SHA-256 contra la raíz; las fuentes de negocio y el lock de la copia permanecen iguales después de las pruebas. Node **26.13.1 LTS** y npm **12.2.3**, verificados contra fuentes oficiales, ejecutan `npm ci --ignore-scripts` en esa instalación propia: cero vulnerabilidades. TypeScript 6.0.3 es la única actualización mayor excluida por incompatibilidad comprobada de peers. El mínimo de Node y npm de CI se alinea exclusivamente con estas versiones; no se cambian jobs, servicios, umbrales ni políticas de seguridad.

La primera ejecución con este lock pasa **69/69 unitarias y 82/82 integración** (150,246 s), incluyendo un caso nuevo de ciclo de vida de la fixture. La revisión posterior detecta que esa aceptación deliberadamente exige 5544/base exacta, incompatible con el PostgreSQL efímero genérico de CI en 5432: se mueve únicamente ese caso nuevo a `tests/acceptance/`, manteniendo sus guardas y todas las integraciones anteriores. Se añade `test:notifications-fixture`, no un skip ni un control omitido. Se repite la validación completa del candidato final, reutilizando la instalación exacta del mismo lock (no se intenta `ci` con la DLL del API de revisión ya cargada).

| Verificación final, Node 26.13.1/npm 12.2.3             | Resultado                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Unitarias completas                                     | **69/69**, cero fallos/omitidas/canceladas                                             |
| Integraciones completas                                 | **81/81**, cero fallos/omitidas/canceladas; 148,362 s                                  |
| Aceptación local de fixture                             | **1/1**, emisión real/snapshots/limpieza por IPC; 1,219 s                              |
| Tipos, ESLint, Prettier, build, catálogo y lint OpenAPI | Correctos                                                                              |
| Generación de contrato, dos ejecuciones consecutivas    | Ambos archivos idénticos byte a byte                                                   |
| Comparación semántica de OpenAPI frente a `main`        | 18 rutas anteriores, componentes y seguridad sin cambios; solo cinco rutas adicionales |
| Auditoría completa, umbral low, incluye devDependencies | **0 vulnerabilidades**                                                                 |
| Migración de desarrollo aislado                         | Up comprobado en 5544/base `fcmatch_phase2`; bandeja real **0** registros              |
| Smoke de API compilada real                             | health 200; bandeja anónima 401/no-store; creación pública 404                         |

Evidencia ignorada en la copia runtime: `.local/candidate-integrity.json`, `.local/final-validation.log`, `.local/validation-results.json` y las dos evidencias `*-before-acceptance-split.*` conservadas. Las 68/81 previas a actualizar dependencias y los resultados del 22/11 son fotografías distintas, no sustituyen esta ejecución. La prueba nueva de ausencia de IPC confirma rechazo antes de cargar módulos/BD. Su caso PostgreSQL compone el servicio real, crea solo dos usuarios propios `_test`, valida 25/3 notificaciones y una emisión concurrente adicional, y verifica limpieza propia; nunca registra las credenciales IPC.

### Revisión manual operativa, sin tocar servicios originales

El API de revisión queda activo desde la copia fiel `C:/Users/DELL5401/AppData/Local/Temp/opencode/fcmatch-fase2-integrada-runtime`, no desde el `node_modules` parcial de la raíz. URL **http://localhost:3002**, PostgreSQL **5544**, S3 **28333**, filer **28888**. Solo se carga el entorno del worktree en memoria; se fijan los orígenes de identidad 4200/8100 y se conservan los orígenes locales de pruebas 4300/4301 en CORS. No se copian cuentas originales, se verifica correo por el flujo real ni se crean notificaciones ficticias de desarrollo. No se altera producción ni se apaga el API 3000.

Para poder completar el registro real, se habilita una herramienta ignorada de revisión: SMTP loopback **1026** y visor **http://localhost:8026**, usando `smtp-server` ya instalado. Mensajes solo en memoria, TTL 15 minutos, máximo 40 y 128 KiB por mensaje; no hay logs de contenido ni archivos de tokens. El visor escapa texto, no interpreta HTML, rechaza Host/Origin ajenos y métodos de mutación, no habilita CORS y envía no-store, CSP `frame-ancestors 'none'` y DENY. El SMTP original 1025 sigue intacto. No es una funcionalidad de notificaciones ni correo de torneos. Un smoke inicial intentó sustituir Host mediante `fetch`, que no emitió ese Host; se repitió correctamente mediante `node:http` y se confirmó 403, sin cambiar ni relajar el visor. El intento inicial de comando inline también falló por comillas de PowerShell antes de ejecutar solicitudes; se corrigió el comando, no las aserciones.

Los scripts locales de arranque y los registros sanitizados `.local/review-api-runtime.json` y `.local/review-mail-runtime.json` de la copia registran PID, puertos, ruta, HEAD de origen y hash del inventario replicado, sin credenciales. La fixture versionada de aceptación vive en `scripts/notifications-browser-fixture.mjs`; instrucciones y protocolo en `docs/notifications-browser-fixture.md`. Los clientes y sus pruebas se gestionan en el repositorio Frontend; esta entrega Backend no acredita por sí sola sus resultados ni implementa productores reales de fases futuras.

Commits posteriores a los cuatro cherry-picks, sin reescribirlos: `4d40230` parametriza el arnés; `9b1897b` actualiza dependencias/herramientas compatibles; `f8056b3` versiona la fixture y pruebas; `a295a49` alinea únicamente versiones CI; `5d297ae` separa el caso de aceptación y `fc3d66c` añade su comando/guía. El commit documental posterior conserva estos resultados, límites y README vigente. Los cambios solo documentales posteriores a la última regresión reciben comprobación de formato e igualdad de copia, no se presentan como nuevas ejecuciones de las suites.

### Recuperación operativa tras interrupción — 30/11/2026

Se conserva `56abdf8` como candidato funcional ya acreditado y la rama/worktree original en `7a39813`, sin cambios en `main` ni `develop`. Antes de arrancar se comprobó ausencia de listeners Fase 2, ausencia de procesos PostgreSQL y ausencia del PID 24068 indicado en el archivo residual. `pg_ctl status` confirmó que no había servidor; `pg_controldata` conservaba estado «en producción», consistente con interrupción no limpia. Se ejecutó `pg_ctl start` sobre el clúster existente en 5544, dejando a PostgreSQL gestionar el PID residual y recuperar WAL: redo y checkpoint de fin de recuperación completados, servidor listo. No se borraron manualmente PID/WAL/datos, no se ejecutaron `initdb`, creación de BD ni migraciones. Esto acredita recuperación operativa, no una auditoría integral de todos los datos.

SeaweedFS vuelve a usar sus datos/configuración propios y los ocho puertos dedicados documentados. El log de almacenamiento anterior se preserva antes de arrancar. Lecturas SQL en transacciones `READ ONLY` verifican ambas bases esperadas, PostgreSQL 18.6/5544, `pg_is_in_recovery()=false` y cero notificaciones en ambas bases en ese momento; no se crean fixtures de desarrollo. `HeadBucket` propio dev/test devuelve 200 sin crear buckets y filer `/healthz` devuelve 200. No se listan ni descargan objetos privados.

La copia `C:/Users/DELL5401/AppData/Local/Temp/opencode/fcmatch-fase2-integrada-runtime` y la raíz coinciden con los **250/250 archivos SHA-256** del inventario de `56abdf8`. Se reutilizan Node 26.13.1/npm 12.2.3 y las instalaciones existentes: `npm ls --all` de raíz termina en cero; sharp y Argon2 cargan tanto en raíz como en copia. El diagnóstico de instalación parcial del 29/11 es histórico: ahora no se reproduce y no se reinstala ni actualiza ninguna dependencia. El API permanece en la copia previamente validada, con el entorno del worktree cargado solo en memoria; SMTP/visor ignorados 1026/8026 también se reanudan.

Smoke actual: `/api/v1/health` 200, bandeja anónima 401 con `no-store`, visor 8026 200. El primer smoke consultó por error `/health` y recibió 404; se preserva ese resultado fallido y se corrige solo la ruta del comprobador conforme al contrato. Evidencia local ignorada en raíz: `.local/reports/phase2-recovery-20261130.json`, su script, `phase2-listeners-20261130.json`, `phase2-root-dependencies-full-recovery-20261130.json` y `phase2-recovery-20261130-initial-health-path-error.json`. Servicios dejados activos en llamadas background del harness; no garantiza supervivencia a otro cierre del harness/Windows. El API original 3000 no se restaura ni se detiene ningún servicio ajeno.

Las 69 unitarias, 81 integraciones, aceptación, contrato y auditoría documentadas arriba **no se repiten por reiniciar infraestructura** ni se presentan como ejecuciones nuevas. La fixture versionada `scripts/notifications-browser-fixture.mjs` conserva su hash validado y se comunica al coordinador junto con la ruta absoluta de copia y `.env` original para las pruebas UI→API→PG pendientes de Frontend. No se modifican Frontend/AdminWeb, no se escriben memorias Engram ni se inicia Fase 3. Esta recuperación no acredita por sí sola el cierre de las verificaciones de interfaz.

### Revisión de seguridad acotada RF-18–RF-20

| Severidad                     | Hallazgos confirmados |
| ----------------------------- | --------------------- |
| Crítica / alta / media / baja | 0 / 0 / 0 / 0         |

Confianza alta en las propiedades revisadas; no certifica ausencia global de vulnerabilidades. Alcance: módulo nuevo TypeScript/Express, migración y su integración con `SessionsService`, CSRF y controladores, contrato y pruebas. La entrada HTTP nunca selecciona destinatario: identidad y familia se vuelven a validar en la transacción; SQL parametrizado y predicados de titular/deleted_at en cada lectura/mutación; proyección explícita sin motivos, evidencias, correo ni tokens. Cursor HMAC vinculado a titular/filtro/límite, comparación constante y límites de tamaño; JSON estricto, límites de cuerpo y errores genéricos. Claves únicas y tombstones evitan resurrección; emisión usa transacción del productor y destinatarios ordenados. GET y mutaciones conservan no-store; no hay creación pública ni transporte externo.

La revisión de los 25 archivos versionados distintos de `main` en este punto no encontró patrones de credencial de alta confianza; `.env` y `.local` no están versionados. Las coincidencias funcionales de password/token pertenecen a fixtures sintéticos, variables de entorno, tipos o documentación, no credenciales incorporadas. Auditoría inicial y resolución de lock: cero avisos, incluidas dependencias de desarrollo. No se modifica infraestructura para realizar el escaneo. RF-19/20 reales siguen pendientes de los módulos futuros; las pruebas de selección/agrupación son sintéticas y no sustituyen autorización por recurso en sus fases. No se proponen parches de seguridad porque no se confirmó vulnerabilidad en este alcance.

---

## Historial preservado del 22/11/2026

## Aceptación y conservación exclusivamente local (22/11/2026)

El propietario aprueba la implementación y las verificaciones locales del **Backend parcial** y autoriza conservar esta entrega mediante cuatro commits locales en `feature/fase-2-notificaciones-backend`, desde `12070b0d9e154f8ee39e1985b3c71d9930cea008`. Esta aprobación sustituye únicamente la espera de revisión y la prohibición de commits de los apartados históricos; no autoriza push, PR, fusiones, cambios de alcance ni cierre de Fase 1 o finalización de Fase 2.

Inventario completo: **20 archivos**, sin dependencias, lockfiles, workflows ni modificaciones de las seis migraciones anteriores. Se conserva la cadena previa de Fase 1. Los commits se separan por dependencia y responsabilidad:

| Orden | Responsabilidad          | Archivos                                                                                                        |
| ----- | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| 1     | Persistencia             | Migración nueva, tipos de frontera y repositorio: 3 archivos                                                    |
| 2     | API/seguridad y contrato | DTO, servicio, controlador, rutas, helper compartido, composición, OpenAPI y dos modelos generados: 10 archivos |
| 3     | Pruebas                  | Dos suites de notificaciones, catálogos de contrato/persistencia y aislamiento de perfiles: 5 archivos          |
| 4     | Documentación            | Este informe y decisiones técnicas: 2 archivos                                                                  |

La aceptación conserva **81/81**, **81/81**, **14/14** y **42/42**, y auditoría completa cero, con sus alcances y limitaciones descritos más abajo. No se presentan como ejecuciones nuevas realizadas por el mero hecho de hacer commits. **S7-D-001 continúa abierta/alta**, pendiente de revisión formal, sin nueva excepción ni cierre automático.

Antes de cada commit se revisan el diff del índice, su inventario exacto, los hashes frente al contenido revisado y patrones sensibles. El stage se realiza mediante rutas explícitas, sin `.env`, `.local`, logs, secretos, evidencias privadas, `node_modules`, `dist` ni otros artefactos. Las utilidades locales de verificación permanecen ignoradas y no forman parte de los commits. El historial siguiente se conserva, incluidas las referencias a autorizaciones anteriores sin commits o a resultados iniciales fallidos.

La verificación de conservación compara, mediante lecturas sin actualizar el índice original, los hashes de archivos y del índice, el estado residual, su rama/HEAD y las refs `main`, `develop` y `feature/etapa-7-validacion` antes y después. No se normalizan ni limpian entradas del árbol original. Los SHA completos de los cuatro commits se entregan al propietario al finalizar; el SHA del commit documental no se introduce dentro de su propio contenido.

## Corrección posterior — aislamiento de HTTP 429 (22/11/2026)

El propietario acepta provisionalmente las funcionalidades y autoriza exclusivamente investigar y corregir los cuatro fallos de integración, sin cambios de producción, umbrales, dependencias, migraciones de desarrollo/producción ni publicación. Los apartados de entrega inicial posteriores se conservan como historial; los resultados de esta corrección se distinguen expresamente.

### Reproducción y causa exacta

Suite completa previa a la corrección: **81 casos, 77 satisfactorios y los mismos cuatro fallos**, ninguna omitida/cancelada (`.local/429-reproduction.log`). Se añade únicamente diagnóstico seguro a las aserciones, sin cambiar el comportamiento ejecutado. En los cuatro fallos: `error.code=RATE_LIMITED`, política `120-in-1min`, `q=120`, `w=60`, `r=0` y `Retry-After` de 6–7 segundos. No se registran cookies, credenciales ni cuerpos de solicitud. El diagnóstico permanente también suprime `pk` de la política.

La causa es **estado de middleware HTTP compartido entre escenarios independientes**: `app` y `numericApp` se creaban una vez en el `before` del archivo y las 19 pruebas consumían sus cuotas con la misma IP loopback. Cada fixture sí creaba usuario, cookies, sesión y JWT nuevos, pero eso no creaba un limitador nuevo. Las solicitudes negativas también consumen cuota. Los últimos casos alcanzaban legítimamente el límite global de **120 solicitudes/minuto** antes de terminar su ventana.

El primer fallo se produce al editar el perfil del caso cookie jar; los tres siguientes, al preparar el login de publicación tardía de avatar y SMTP reject/ambiguous. Los cuatro proceden del limitador global, no del bloqueo de contraseña, los buckets durables PostgreSQL ni los límites de ruta de 30/15 minutos. El número de casos afectados puede variar con la duración de la ejecución y la renovación de la ventana: por eso pasaban aislados. No se demuestra un defecto de producción ni una configuración incorrecta de PostgreSQL/S3.

### Corrección y revisión

`tests/integration/profiles.test.ts` compone las mismas aplicaciones reales en `beforeEach`, manteniendo infraestructura y servicios en `before`. **Dentro de cada caso** todos los usuarios, fixtures, peticiones concurrentes y cookie jar siguen compartiendo su aplicación; no se crea una aplicación por llamada. Los casos de este archivo continúan siendo secuenciales entre sí. No se reinician, borran ni modifican buckets SQL para conseguir éxito; se conserva su secreto y limpieza acotada existente.

Sin cambios a limitadores, IP/headers simulados, ventanas, umbrales, relojes, reintentos o pausas artificiales. Se conservan las 81 pruebas y sus aserciones; tres comprobaciones de status se expresan mediante un helper equivalente con igualdad estricta y diagnóstico seguro. Dos subagentes de investigación de solo lectura separaron fixtures y fuentes de los 429; la revisión independiente del diff confirma que no se retiran aserciones ni controles.

Se capturan SHA-256 de **57 archivos** de fuentes, configuración, migraciones, manifests/lock y workflows del candidato antes de corregir, para verificar que permanecen idénticos al entregar (no basta comparar contra HEAD porque este worktree ya contiene implementación local de Fase 2).

### Verificación de esta corrección

| Verificación                                                                | Resultado                                                                                      |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Reproducción previa                                                         | 77/81, los cuatro 429 originales; ninguna omitida/cancelada                                    |
| Completa 1: `npm run test:integration`                                      | **81/81**, cero fallos/omitidas/canceladas; 147,799 s                                          |
| Completa 2: ocho archivos, lista de entrada inversa, `--test-concurrency=2` | **81/81**, cero fallos/omitidas/canceladas; 174,911 s                                          |
| Notificaciones, ejecución dirigida                                          | **14/14** (6 unitarias + 8 PostgreSQL)                                                         |
| Unitarias completas y contratos                                             | **42/42**, incluidos límites, CSRF y autenticación                                             |
| Tipos, ESLint, formato, build y OpenAPI                                     | Satisfactorios                                                                                 |
| Auditoría completa, umbral `low`, incluidas devDependencies                 | **0 vulnerabilidades**                                                                         |
| SHA-256 del candidato inicial de esta corrección                            | **57/57 archivos idénticos**: producción, configuración, migraciones, dependencias y workflows |
| Inventario AST de perfiles frente a su versión previa                       | Mismas 18 declaraciones (19 casos al expandir plantilla) y cuatro `Promise.all`                |

Las dos ejecuciones incluyen las 73 integraciones anteriores y las ocho de notificaciones, sin seleccionar casos ni cambiar aserciones. Las regresiones de identidad y los cuatro casos originalmente fallidos pasan en ambas. La segunda cambia la planificación de archivos, no la concurrencia interna de los casos. No se observó dependencia del orden en estas ejecuciones; no se afirma una prueba exhaustiva de todas las planificaciones posibles.

Evidencia local ignorada: `.local/429-reproduction.log`, `.local/429-fixed-run1.log`, `.local/429-fixed-run2.log` y `.local/429-audit.json`. Para repetir la segunda: `node .local/429-run-reordered.mjs` usando Node 26.13.0; el script enumera todos los archivos `tests/integration/*.test.ts`, invierte su lista y aplica concurrencia de archivos dos. No contiene exclusiones, retries ni umbrales alternativos.

La corrección modifica solo `tests/integration/profiles.test.ts`, este informe y `docs/decisiones.md` (DT-018). No se ejecutan migraciones sobre desarrollo/producción; los runners existentes se limitan a la BD `_test` y sus esquemas sintéticos. PostgreSQL/S3 de pruebas propios se detienen al terminar sin borrar datos. No hay commits, push, PR, fusiones ni cambios del árbol original. **S7-D-001 permanece abierta/alta**, pendiente de revisión formal, sin cierre automático ni nueva excepción. No se cierra Fase 1 ni se declara completa Fase 2.

---

## Entrega inicial — historial conservado

## Alcance y conservación

Candidato local desde `12070b0d9e154f8ee39e1985b3c71d9930cea008`, rama `feature/fase-2-notificaciones-backend`, en worktree independiente. No se modifica el árbol original de Fase 1, `main` ni `develop`. Sin commits, push, PR, fusiones, UI, nuevas skills, dependencias ni lockfiles modificados. No implica cierre de Fase 1 ni finalización de Fase 2.

Responsabilidades exclusivas: principal (tipos de frontera, composición, OpenAPI, documentación y verificación); `general` persistencia (migración/repositorio); `general` API/seguridad (DTO/servicio/controlador/rutas); `general` pruebas (dos archivos nuevos); `explore` revisión independiente de solo lectura. No se instalan agentes ni se permiten dos escritores simultáneos por archivo.

## Etapa 1 — Base y regresión

Herramientas locales fijadas: Node 26.13.0/npm 12.2.2 y PostgreSQL 18.6. `npm ci --ignore-scripts` reconstruye exactamente el lock existente; no actualiza versiones. Dependencias desactualizadas detectadas en revisión previa, sin autorización para cambiarlas. PostgreSQL de pruebas nuevo y aislado en `127.0.0.1:5544`, bases distintas con sufijo `_test`; no usa datos de las bases originales. S3 local existente se ejecuta con datos/credenciales nuevos en el worktree para verificar las regresiones de avatares, no como infraestructura de notificaciones.

Antes de las modificaciones funcionales, unitarias: **36/36**. Integración de referencia: **69/73**, cuatro fallos `429 !== 200` en `tests/integration/profiles.test.ts`:

- Cookie jar/CSRF, línea 1035.
- Publicación tardía de avatar, fixture línea 271.
- SMTP reject y SMTP ambiguous, fixture línea 271.

Se reproducen también ejecutando solamente el archivo de perfiles: 15/19. La batería acumula solicitudes sobre la misma aplicación y agota su limitador. No se altera el limitador ni se retocan estos tests para ocultarlo. La primera ejecución global fue interrumpida por timeout de 120 s; la repetición completa finalizó en aproximadamente 147 s con los resultados anteriores. Evidencia local ignorada: `.local/baseline-integration.log`.

## Etapa 2 — Persistencia, API y pruebas paralelas

Migración nueva `1795363200000_notifications.cjs`: `fcmatch.notifications`, destinatario FK, tipo, clave de evento, destino JSON estricto, fechas UTC, lectura y tombstone. Unicidad por destinatario/tipo/evento, índices para bandeja y no leídas y protección de identidad/marcas terminales. No se reescriben migraciones anteriores ni se crean dominios futuros.

Endpoints bajo `/api/v1`:

| Método/ruta                       | Contrato                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------- |
| `GET /notifications`              | `{items,nextCursor}`, `limit` 20 por defecto/máximo 50, `filter=all/read/unread` |
| `GET /notifications/unread-count` | `{unreadCount}` global, no depende de la página                                  |
| `PATCH /notifications/:id/read`   | Notificación propia, primera fecha de lectura conservada                         |
| `POST /notifications/read-all`    | `{updatedCount}`                                                                 |
| `DELETE /notifications/read`      | `{deletedCount}`, exclusivamente leídas propias                                  |

Se reutilizan JWT, familia vigente y CSRF navegador de identidad sin modificar sus reglas. Consultas y mutaciones acotadas por titular autenticado, errores 404 indistinguibles para ID ajeno/inexistente/eliminado. Destinos tipados, no URLs; la bandeja no concede acceso al recurso. Las mutaciones no aceptan parámetros arbitrarios ni destinatarios. Cursor privado firmado y orden keyset con microsegundos.

`emit(client,event)` se invoca solo desde servicios de dominio, dentro de su transacción. La restricción única protege reintentos concurrentes; los tombstones evitan resurrección tras eliminación. `emitPhaseStarted` agrupa por fase/destinatario y elimina duplicados por varios roles. Sin endpoint público de creación, WebSocket, cron, colas ni correo/push.

## Etapas 3–4 — Integración, revisión y resultados

El principal conecta el módulo a `createApp` y al arranque real, añade las cinco operaciones a OpenAPI y regenera los dos archivos de tipos. El cambio es aditivo: se conservan los contratos de identidad. Se añade `shared/utils/parse-dto.ts` para no importar DTO privados de `users`; ese módulo no se refactoriza.

La revisión independiente encontró una deduplicación incorrecta de fases al variar mayúsculas/minúsculas en el mismo UUID. Se corrige normalizando únicamente los identificadores de fase/torneo del agrupador; las claves opacas de eventos no se normalizan. Pruebas unitarias y PostgreSQL comprueban replay alternando capitalización, también tras tombstone. La validación de claves rechaza espacios exteriores antes de SQL.

Los catálogos cerrados de dos pruebas globales se amplían explícitamente: `identity-contract.test.ts` admite únicamente los cinco endpoints adicionales y `identity-persistence.test.ts` admite la tabla nueva. Se mantienen todas las comprobaciones anteriores de identidad, columnas, seguridad y prohibición de tablas/operaciones no autorizadas. La primera suite integrada detectó esta aserción de esquema desactualizada; se corrige la expectativa aditiva, no se omite la prueba ni se modifica identidad.

Resultados específicos ya ejecutados:

| Control                                 | Resultado                                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| Unitarias completas                     | 42/42 satisfactorias (36 existentes + 6 nuevas)                                              |
| Notificaciones, unitarias + PostgreSQL  | 14/14 (6 + 8), sin omitidas                                                                  |
| Tipos, ESLint y build                   | Satisfactorios                                                                               |
| Prettier y catálogo existente de skills | Satisfactorios; sin instalar skills                                                          |
| OpenAPI                                 | Válido, tipos regenerados y segunda generación idéntica byte a byte                          |
| Migraciones                             | Siete Up en BD aislada; repetición sin pendientes; también comprobadas en `_test`            |
| Arranque compilado real                 | Health 200, bandeja anónima 401/no-store y creación pública 404; servidor cerrado tras smoke |
| Auditoría completa                      | 0 vulnerabilidades, incluidas dependencias de desarrollo, umbral `low`                       |
| Regresiones de perfiles dirigidas       | Los cuatro casos de la referencia pasan aislados: 4/4, sin alterar limitadores               |

**Integración completa de la entrega inicial: 77/81, cuatro fallos previos, ninguna omitida o cancelada.** La batería (`.local/final-integration-reviewed.log`) tarda aproximadamente 148 s y reproduce los mismos cuatro fallos enumerados en la referencia de Etapa 1. Los ocho casos nuevos de PostgreSQL pasan y la aserción global del esquema ampliado pasa. **La verificación global de aquella entrega no estaba en verde**; el éxito de las pruebas dirigidas no sustituía ese resultado. Se propuso aislar la aplicación/fixtures de perfiles, manteniendo limitadores y sus pruebas; en aquella entrega no se modificó `tests/integration/profiles.test.ts`. La corrección posterior autorizada y sus dos ejecuciones completas satisfactorias se documentan al principio de este informe.

El revisor confirmó estáticamente la corrección del hallazgo de capitalización y que las ampliaciones de catálogos no retiran verificaciones existentes. La idempotencia de lectura conserva `readAt`; repetir esa operación todavía actualiza `updatedAt` mediante el trigger, observación no bloqueante de optimización. No se afirma ausencia general de vulnerabilidades ni validación completa de productores futuros.

Cobertura nueva: paginación con empates/microsegundos y cursor ligado al usuario/filtro/límite, contador global, lectura individual/masiva, borrado exclusivo de leídas, aislamiento entre titulares, sesiones revocadas, origen/contexto, CSRF, límites de cuerpo, JSON inválido y asignación masiva. Incluye dos conexiones con transacciones solapadas para unicidad, lectura/eliminación/replay y frontera de lectura masiva frente a una emisión posterior; rollback, índices, restricciones y migración repetible. RF-19 sigue usando eventos sintéticos sin remitentes de dominio inventados.

### Archivos creados

- `migrations/1795363200000_notifications.cjs`.
- `src/modules/notifications/types.ts`.
- `src/modules/notifications/repository/notifications.ts`.
- `src/modules/notifications/dto/notifications.ts`.
- `src/modules/notifications/service/notifications.ts`.
- `src/modules/notifications/controller/notifications.ts`.
- `src/modules/notifications/routes/notifications.ts`.
- `src/shared/utils/parse-dto.ts`.
- `tests/notifications.test.ts`.
- `tests/integration/notifications.test.ts`.
- Este informe `docs/fase-2-notificaciones-backend.md`.

### Archivos modificados

- `src/app.ts`, `src/server.ts`: composición y protección no-store de la ruta nueva.
- `docs/openapi.yaml`, `src/shared/api/index.ts`, `src/shared/api/types.gen.ts`: ampliación aditiva del contrato y tipos generados.
- `tests/identity-contract.test.ts`, `tests/integration/identity-persistence.test.ts`: catálogos permitidos ampliados, sin retirar aserciones de identidad.
- `docs/decisiones.md`: DT-017 e historial conservado.

Manifest/lock, workflows y las seis migraciones previas permanecen sin cambios; no se hace normalización adicional de finales de línea. Las utilidades, logs, secretos sintéticos y datos efímeros de comprobación quedan exclusivamente en rutas ignoradas (`.local`, `.env`, `node_modules`, `dist`), nunca en archivos versionables.

Al entregar, el HEAD de esta rama permanece en `12070b0`; `main=3b4a3ee`, `develop=718ba9c` y `feature/etapa-7-validacion=12070b0` se conservan. La comparación de contenido del árbol original sigue sin diferencias. PostgreSQL y S3 efímeros del worktree se detienen tras las comprobaciones, sin borrar sus datos ni afectar instancias originales. No hay servidor de API de esta tarea activo.

## Seguridad S7-D-001

Estado administrativo conservado: **abierta, alta**, sin nueva excepción. Auditoría completa de la base exacta: **0 vulnerabilidades**, sin omitir devDependencies ni reducir umbral. Lock conserva `picomatch@4.0.7`. La API oficial de GitHub informa que GHSA-fc5q-39xc-vjpf/CVE-2026-112366 fue retirado el **18/11/2026**, actualizado el 19/11, porque no se considera un problema de seguridad. La evidencia histórica fallida no se sobrescribe; no se declara instalado un parche ni cerrado el hallazgo basándose en auditoría. Fuente: <https://api.github.com/advisories/GHSA-fc5q-39xc-vjpf>. Su revisión corresponde al propietario; no se modifica el estado de otros repositorios.

## Pendientes de integración futura

- Web y móvil: campana/pestaña, contador, navegación, lectura y eliminación mediante este contrato; sin pantallas implementadas aquí.
- Amigos e invitaciones: conectar productores reales y probar sus destinatarios en la transacción de negocio.
- Torneos/partidos: eventos reales, agrupación al iniciar fase y avisos personales, edición del reporte sin duplicados, confirmación/disputa y resolución.
- Aplicar permisos actuales y delegaciones de disputa en cada recurso; no enviar datos sensibles al payload de la bandeja.
- Distribuir modelos actualizados desde OpenAPI a los clientes cuando se autorice su integración; los modelos anteriores permanecen compatibles porque el cambio es aditivo.
- La corrección de los cuatro 429 ya está verificada en dos ejecuciones completas; sigue pendiente la revisión formal de S7-D-001 y de la entrega por el propietario. No publicar este candidato.

## Aprobación y cierre autorizado — 30/11/2026

El propietario aprueba funcional/visualmente Fase 2 y autoriza publicación, PR y fusiones a develop y main únicamente tras CI satisfactorio. La única corrección funcional previa está en Web/móvil: disponibilidad global de «Eliminar leídas», usando el contrato existente; no modifica esta API. Se publica Backend antes de sus consumidores. Se mantienen las verificaciones locales ya acreditadas y se ejecutan los controles completos requeridos en CI. La base persistente de desarrollo, storage, perfiles privados y respaldos permanecen ignorados y no se recrean durante la publicación: [continuidad](continuidad-datos-desarrollo.md). Las referencias y resultados finales de integración constan en los PR y Engram; autorización no implica aún fusión realizada. No se inicia Fase 3.
