# Fase 5 — Bloque A Backend

Autorización del propietario: 01/12/2026. Solo eliminación directa y motor común de partidos; sin Frontend, Liga, Grupos, RF-09, publicación ni fusiones. Commits locales por etapa. Fuente: DERCAS y plan aprobado, sección Fase 5 de `Contexto/plan para el desarrollo de la app.md`.

Rama `feature/fase-5-backend` desde `origin/develop` (Fase 4 publicada). Desarrollo personal 5550/API3004 y almacenamiento 31333/31888 no se migran ni se reinician. Pruebas exclusivamente con perfil aislado existente `.env.test.phase4` (5546 y S3 28333/28888). No borrar datos, inicializar clústeres ni usar Down.

## Etapas y evidencia

Implementación en curso; este documento no acredita controles aún no ejecutados. Los resultados efectivos se registrarán por etapa. Cloudflare R2 real y validación nativa permanecen pendientes. Estadísticas y resumen final completo siguen en Fase 8.

### Persistencia y motores

Node local 26.14.0, SDK S3/presigner actualizado a 3.1183.0 (commit `7f9e9c6`); auditoría cero. TypeScript 6.0.3 conserva la incompatibilidad documentada de typescript-eslint con 7.x. Baseline unitario, build y lint correctos antes de continuar.

Migración nueva aditiva: fases/rondas/cruces/partidos/reportes/evidencias/disputas/delegaciones/auditoría, diario de cargas y ejecuciones de jobs. Trigger impide UPDATE/DELETE de cualquier partido confirmado; auditoría append-only. No se modifica ninguna migración anterior. Up correcto exclusivamente en `5546/fcmatch_phase4`. PostgreSQL de pruebas estaba detenido: se reanuda su clúster existente sin init/configure/reset. Desarrollo 5550/3004 no se toca.

Motor puro reutilizable 2–64 (torneo puro exige 8–64), siembra criptográfica, byes mejores siembras y resolución global/extra. Evidencias con contenido PNG/JPEG real, 1–2, 5 MiB cada una, 16.777.216 píxeles/8192 por lado, sin animaciones; recodificación sanitaria sin cambiar dimensiones ni orientación. GET firmado 60 s; claves opacas y sin ACL pública. **80/80 pruebas focales** motor+almacenamiento, typecheck/lint correctos. No acredita aún integración de partidos ni verificación final.

### Servicio, API y contrato

Inicio puro real, siembra manual/aleatoria, dependencias por cruce, ida/vuelta y repetición de extra, avance/campeón/subcampeón. Las otras modalidades conservan 409 de inicio no disponible. Retiros competitivos generan W.O. sin marcadores ficticios y conservan confirmados; cancelación detiene pendientes y mantiene evidencias. Resultados y notificaciones se confirman en la transacción de sesión. Jobs internos cada 30 s: autoconfirmación a 24 h y borrado reintentable al finalizar, con registro de ejecuciones.

API añade cuadro/partidos privados y públicos por capability, siembra, detalle, reportar/editar multipart, confirmar, disputar, resolver, resultado directo, tercero temporal, evidencias y auditoría paginada. DTO strict y comprobación de sesión/CSRF/actor antes de leer archivos; se repiten permisos y versión al persistir. OpenAPI/modelos Backend actualizados, sin distribución al Frontend.

Pruebas focales: **18/18 integración PostgreSQL**, incluyendo torneos 8/9/64 hasta campeón, adicionales repetidos, conflictos de interés, plazos controlados, W.O., inmutabilidad UPDATE/DELETE, privacidad y carreras reales por inicio/reporte/confirmación/resolución en conexiones distintas. **5/5 DTO/HTTP/multipart**, **1/1 S3 real** (carga, GET firmado, anónimo 403, borrado idempotente) y **10/10 contrato**. Build, lint y tipos correctos. Regresión integrada final pendiente en este checkpoint.

Hallazgos corregidos durante implementación: (1) edición de reporte no actualizaba aviso; reabrirlo chocaba correctamente con el trigger terminal de Fase 2, se resuelve mediante sustitución versionada con tombstone conservado; (2) delegado podía conservar acceso tras W.O./cancelación, ahora se revoca y se comprueba estado competitivo; (3) evidencias obsoletas se borraban prematuramente, ahora esperan Finalizado. Intentos fallidos conservados en logs privados; no se reclasifican como pruebas satisfactorias. La migración adicional de integridad refuerza par de scores, participantes/orientación de cada cruce y autor/identidad de reportes sin modificar la migración ya aplicada.

Checkpoint del servicio/API: `c5ab16e`. Después se refuerza el preflight de archivos: POST solo pendiente, PATCH solo reportado y por su autor antes de leer multipart; límite inclusivo de 5 MiB. La inscripción de nuevos jugadores después de elegir siembra obliga a actualizarla, sin sustituir silenciosamente el orden elegido. Las rondas posteriores emiten avisos agrupados a jugadores afectados en la misma transacción, sin saturar moderadores ajenos a esos partidos.

Revisión de seguridad focal posterior: ambos hallazgos medios cerrados, sin nuevos hallazgos confirmados en las fronteras revisadas; no es garantía de ausencia global. Una URL ya firmada puede seguir vigente hasta sus 60 s tras revocar permisos, pero no se emiten nuevas URLs sin autorización vigente.

## Operación y pendientes deliberados

- Las migraciones de Fase 5 se validaron inicialmente en pruebas aisladas. Con la autorización del Bloque B se actualizó el entorno personal mediante respaldo previo y restauración verificada; ver la sección siguiente.
- La prueba completa de API incorpora sesiones/CSRF, PostgreSQL y SeaweedFS reales. Las fixtures competitivas confirmadas persisten exclusivamente en la BD de pruebas, identificadas por UUID; no se trasladan a desarrollo.
- Frontend de Fase 5 exige autorización posterior. No se distribuyen contratos a los clientes ni se cambia Arena Elite, temas, skills o funcionalidades publicadas.
- Fase 3/RF-09, Liga/Fase 6, Grupos/Fase 7, estadísticas/resumen completo/Fase 8, R2 real y validación nativa permanecen fuera de esta entrega.

## Actualización del entorno personal — Bloque B

Con autorización explícita del propietario (02/12/2026) se migró el desarrollo personal sin reutilizar las pruebas:

- Respaldo custom de `5550/fcmatch` en `.local/backups/phase5-personal-20261201-182209/fcmatch.dump` (58 648 bytes; catálogo de 104 entradas).
- Restauración comprobada en un clúster PostgreSQL aislado temporal con las mismas 8 migraciones, 1 usuario, 1 torneo, 1 miembro, 76 sesiones, 8 tablas y huella de columnas idéntica. El clúster temporal se detuvo y eliminó.
- Migraciones aditivas `1796140800000_competition` y `1796140801000_competition_integrity` aplicadas: 8 → 10 migraciones y 8 → 19 tablas, conservando usuarios, torneo, miembros, sesiones y secuencias.
- API personal `3004` reiniciada con el código de Fase 5; salud correcta. No se modificaron el almacenamiento personal `31333/31888`, el correo ni los respaldos anteriores.
- Las fixtures de aceptación y sus cuentas sintéticas permanecen únicamente en el perfil `_test` (5546), coherentes con la inmutabilidad de resultados confirmados.

## Verificación final del Bloque A

| Control                                                            | Resultado efectivo                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check` completo, perfil aislado y Node 26.14.0/npm 12.2.3 | Correcto, salida 0: **176/176** unitarias/HTTP/contrato y **116/116** integraciones reales; ninguna omitida/cancelada. Incluye nueve skills, tipos, ESLint, formato, OpenAPI y build.                                                                                  |
| Delta final tras revisión                                          | **40/40** correctas: imágenes, multipart/DTO/429, S3 real, API con sesiones reales y reglas/carreras PostgreSQL. Incluye dos pruebas nuevas (error uniforme 429 y reintento/log de jobs); las restantes se solapan con el check y **no se suman como pruebas nuevas**. |
| Controles estáticos sobre el árbol final                           | Typecheck, ESLint, Prettier, build y `git diff --check` correctos tras el delta.                                                                                                                                                                                       |
| OpenAPI/modelos                                                    | Contrato válido con **8 advertencias de ambigüedad sintáctica de rutas**, sin desactivar reglas; orden de rutas, UUID y códigos separan las rutas en ejecución. Generación repetida deja hashes idénticos.                                                             |
| Auditoría de dependencias                                          | **0 vulnerabilidades**, incluidas devDependencies, umbral low. Registro oficial confirma Node 26.14.0 LTS y npm 12.2.3 vigentes. Excepción TS/ESLint documentada y sin nuevas dependencias.                                                                            |
| Instalación limpia estilo CI                                       | `npm ci --ignore-scripts` correcto en destino ignorado nuevo; lock idéntico y carga de sharp/Argon2 correcta, sin repetir suites en ese destino. No acredita CI remota/Linux.                                                                                          |
| Preservación                                                       | Huellas lógicas de **8/8 tablas personales** y catálogo de migraciones idénticos entre lecturas de control. Ninguna escritura/migración personal. Frontend/AdminWeb sin modificaciones.                                                                                |
| Seguridad focal                                                    | Dos hallazgos medios corregidos y revisión de cierre sin nuevos hallazgos confirmados; alcance limitado, no garantía global.                                                                                                                                           |

El check completo antecede a los últimos ajustes acotados, cubiertos por el delta y controles estáticos finales: respuesta 429 uniforme, portabilidad de tests a CI (sin fijar 5546/28333), migración propia del arnés HTTP, aislamiento de selección de jobs con almacenamiento simulado, prueba de reintento/log y tamaño real del JPEG almacenado. No se atribuye una segunda ejecución completa de componentes intactos.

La doble validación/recodificación JPEG puede producir bytes y tamaño distintos (comprobado). El adaptador devuelve el tamaño realmente almacenado y el servicio persiste ese valor; el recorrido HTTP real verifica `size` contra los bytes descargados de S3, tanto en confirmación como en disputa. Las notificaciones conservan las garantías publicadas de Fase 2. Los ensayos normales usan rollback y las fixtures competitivas inmutables permanecen únicamente en `_test`; las consultas de jobs con almacenamiento simulado se acotan a sus torneos para no tocar objetos de suites con S3 real.

Evidencias privadas ignoradas: `.local/phase5-final-check.log`, `.local/phase5-final-delta.log`, `.local/phase5-engine-evidence.log`, `.local/phase5-http-{s3,fixed}.log`, `.local/phase5-contract.log`, `.local/phase5-preservation-{before,after}.json`, `.local/phase5-ci-install.log` y destino de instalación limpio. Los intentos fallidos se conservan separadamente; nunca publicar perfiles, credenciales, fixtures privadas ni huellas de datos personales.

**Resultado:** Backend Fase 5 Bloque A implementado y verificado localmente. No cierra Fase 5 completa (falta Bloque B autorizado), no publica cambios, no migra desarrollo, no inicia Fase 6. Tras el informe se detiene la ejecución.

## Ajuste autorizado antes de publicación — imágenes — 02/12/2026

Trabajo exclusivamente sobre Backend local `4e06703` y commits previos, rama `feature/fase-5-backend`. La autorización actual cambia expresamente la política histórica de evidencias: **una imagen nueva** PNG/JPEG/WebP por creación/edición, manteniendo dos históricas y MIME anteriores en lectura. Enmienda en DERCAS Backend, decisiones, OpenAPI/modelos generados y [guía de transición para DeepSeek](imagenes-webp-fase-5.md). No se implementa editor ni se modifican Frontend/AdminWeb; permanecen respectivamente en `64cec83` y su rama local de diseño intacta.

Procesador compartido seguro con sharp0.35.6 existente: WebP único, avatar cuadrado <=512 calidad80 y evidencia completa <=1920 calidad90, sin ampliar; orientación previa al crop opcional `{left,top,size}`, metadatos eliminados, 5MiB/8192lado/16.777.216píxeles, decodificación estricta y rechazo APNG/WebP animado. Cupos hasta terminar realmente el trabajo y límite compartido2, incluso con desconexiones. Resultado preparado autenticado/copia defensiva evita una segunda generación de compresión. Nueva migración aditiva MIME `1796227200000_evidence_webp` aplicada **solo a pruebas**. No hay conversión masiva ni alteración de migraciones anteriores.

### Verificación efectiva

Código, contrato y pruebas: commit local `396ec86` (`feat: optimizar imagenes WebP y exigir una evidencia nueva`); esta verificación y la guía DeepSeek se incorporan en el commit documental siguiente.

| Control                                                                                                | Resultado                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check` completo con Node26.14.0/npm12.2.3 y perfil aislado `.local/phase4-acceptance-run.mjs` | Salida0, **183/183** unitarias/HTTP/contrato y **118/118** integraciones, cero fallos/omitidas/canceladas. Incluye nueve skills, TypeScript, ESLint, Prettier, OpenAPI y build. Log privado `.local/image-check-verified.log`.                                                                           |
| Imágenes y crop                                                                                        | PNG/JPEG/WebP válidos, falsificación MIME, truncados/corruptos, bytes/dimensiones/píxeles, APNG/WebP2cuadros, EXIF, metadatos, recorte seleccionado y central, no ampliación, cupos/desconexión y resultado preparado no falsificable/alterable.                                                         |
| PostgreSQL y S3 real                                                                                   | Nuevo MIME/tamaño coincide con WebP descargado; objetos privados, GET firmado60s, anónimo403, eliminación404 e idempotencia. PNG histórico sin extensión conserva bytes y MIME. Reportes históricos2 siguen autorizados; edición con1 conserva objetos antiguos hasta Finalizado, también si se cancela. |
| Regresión de permisos/ciclo de vida                                                                    | Sesión/CSRF, participante ajeno/espectador, conflictos de moderación/delegados, auditoría, confirmación24h, sustituciones concurrentes, fallos S3/BD, sesión revocada durante carga, publicación tardía y borrados reintentables correctos.                                                              |
| Seguridad focal independiente y cierre                                                                 | Sin nuevos hallazgos confirmados tras corregir disponibilidad/cupos y APNG de avatar dentro del alcance autorizado; [informe](seguridad-imagenes-fase-5.md). No equivale a auditoría global.                                                                                                             |
| Dependencias                                                                                           | Auditoría completa0; sin nuevas dependencias ni cambios de lock. sharp vigente0.35.6/libvips8.18.8/libwebp1.6.0; binarios opcionales Linux/Windows ya presentes en lock. Parches ajenos pendientes documentados por alcance; excepción TS6/7 conservada.                                                 |
| Compresión/legibilidad                                                                                 | Seis muestras, resultados y comando reproducible en la guía. Reducción evidencias27,50–76,98%; textura avatar98,48%. Inspección marcador y capturas demo oscuro/claro legibles; calidad80/90 se conserva. No acredita captura real de FC Mobile no aportada ni legibilidad universal.                    |
| Preservación y alcance                                                                                 | Sin escrituras/migraciones/reinicios en personal5550/API3004 o demo5560/API3060, sin reset/down ni borrado de datos demo/personales. Clúster de pruebas5546 existente estaba detenido y se reanudó sin initdb. Frontend/AdminWeb limpios, sin cambios visuales.                                          |

Comando de check utilizado desde Backend con Node local en PATH:

```text
node .local/phase4-acceptance-run.mjs run ../.tools/node-v26.14.0-win-x64/node_modules/npm/bin/npm-cli.js run check
```

Los intentos anteriores no se cuentan como éxitos: conexión5546 rechazada antes de reanudar el clúster; mocks/regresiones que todavía esperaban dos cargas/formato original; arnés nuevo de desconexión con servidores efímeros sin cerrar, corregido usando servidor compartido y teardown explícito (sin relajar el aserto); primera regresión completa detenida por la expectativa antigua JPEG del avatar, actualizada a WebP. Logs disponibles `.local/image-integration{,-resumed}.log`, `.local/image-matches-corrected.log`, `.local/image-full-check{,-final}.log`; el último check completo verificado sustituye esos resultados, no los reclasifica.

Las ocho advertencias OpenAPI preexistentes se mantienen sin desactivar reglas. R2 remoto y ejecución CI Linux siguen pendientes, no atribuidos a estas pruebas Windows/SeaweedFS. No se repiten pruebas de interfaces intactas.

**Entrega del bloque:** código, contrato Backend, pruebas, comparación y guía DeepSeek listos localmente. Antes de activar código nuevo en personal/demo/despliegue, obtener autorización operativa, respaldar y aplicar migración MIME. La adaptación futura de clientes debe sincronizar contratos y cambiar selección de evidencias a1, manteniendo lectura2; incorporar crop solo cuando se autorice el editor. No publicar, abrir PR, fusionar ni iniciar Fase6. Detenerse aquí.
