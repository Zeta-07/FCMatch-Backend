# Fase 2 — Backend de notificaciones internas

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
