# Cierre local de Fase 1 — 28/11/2026

> **Publicación e integración autorizadas — 29/11/2026:** el estado y las puertas de cierre formal se registran en [el expediente de publicación](publicacion-fase-1-2026-11-29.md). Las restricciones de publicación de las secciones históricas siguientes quedan contextualizadas por esa autorización nueva; no se borran los resultados originales.

## Seguimiento autorizado de la reserva — 29/11/2026

Se confirma una carrera exclusivamente del arnés Frontend: el listener asíncrono de login/refresh no estaba unido a la navegación. La corrección autorizada espera solicitudes, cuerpo y captura antes de navegar, conserva los errores como fallos y no cambia la API, las aserciones de escenarios, dependencias ni Fase 2. La prueba afectada pasa **1/1** y la regresión completa **376/376**: 175 Web, 171 móvil, 24 Admin y 3+3 reales; cero fallos, omitidos, flaky o reintentos. Web/móvil pasan lint, formatos, tipos y build. **Reserva resuelta y verificada.** Detalle: `FCMatch-Frontend/docs/correccion-captura-respuesta-2026-11-29.md`. El registro inicial siguiente conserva el fallo del 28/11 y sus resultados; no se reescribe retrospectivamente. Publicación aún no autorizada y mismo orden catálogo → comprobación HTTP independiente → consumidores.

## Autorización y alcance

El propietario confirma la aprobación funcional y visual definitiva de Fase 1 y autoriza organizar commits **exclusivamente locales**. No autoriza push, creación de PR, fusiones ni nuevas funciones o cambios estéticos. Las frases de informes anteriores sobre aceptación/publicación pendiente describen su fecha y se conservan como historia.

Se mantienen los commits previos y las ramas `feature/etapa-7-validacion` de Backend, Frontend y AdminWeb. La separación temática se prepara con blobs de índice, sin sustituir los archivos finales aprobados. Las verificaciones nuevas corresponden al candidato final de trabajo, **no** a cada fotografía intermedia del índice.

## Verificaciones y evidencia

Backend: **62/62 pruebas unitarias y 73/73 de integración**, cero fallos. Tipos, ESLint, Prettier, lint OpenAPI y build correctos. Web, móvil y Admin: ESLint, Stylelint, colores, Prettier, tipos de aplicación/E2E y builds correctos. Regresión UI: **175 Web + 171 móvil + 24 Admin**, todos correctos. Aceptación real: **Web 2/3, móvil 3/3**. Total navegador de cierre: **375/376**, sin reintentos; hay un fallo de observación del arnés descrito abajo y no se declara toda la verificación en verde. Evidencia local ignorada: `FCMatch-Frontend/.local/reports/cierre-fase1-20261128/` (inventario, hashes, planes de capas, logs y JSON completos). No se incorpora material local de autenticación ni credenciales.

### Reserva de verificación: lectura del cuerpo tras navegación

La aceptación Web real falla en el primer escenario con `response.json: Protocol error (Network.getResponseBody): No resource with given identifier found`, en `web/e2e/identity-real.spec.ts:92`. El observador asíncrono de login/refresh intenta leer un cuerpo que Chromium ya no conserva tras navegar; el propio error indica leerlo antes de provocar la navegación. Los otros dos escenarios reales pasan. No se cambia el código productivo ni se oculta el fallo mediante reintentos. **Publicación bloqueada** hasta resolver y verificar el arnés: propuesta acotada, sincronizar la captura de la respuesta antes de navegar y distribuir la corrección desde el canónico a ambas aplicaciones. Esa corrección no se aplica en este cierre para preservar exactamente el candidato aprobado; requiere una tarea de seguimiento. Los 376/376 anteriores son evidencia histórica, no el resultado de esta ejecución.

Las cuatro auditorías completas de npm (producción, desarrollo, optional y peer) devuelven cero vulnerabilidades. El escaneo de candidatos y ocho commits preexistentes examinó 911 unidades de texto y clasificó 376 coincidencias: cero secretos reales confirmados y cero pendientes. Es una revisión acotada de dependencias/credenciales, no una certificación de seguridad; excluye infraestructura desplegada, contenido legítimo ignorado y análisis interno de binarios. Los locks no cambian.

La revisión incremental de 18 commits temáticos nuevos, snapshots intermedios, pins y notas de cierre añade 181 unidades/195 coincidencias clasificadas, sin secretos nuevos ni pendientes. No se repite la auditoría npm al no cambiar locks. La consolidación posterior solo agrega resultados, SHAs y notas documentales; no nuevos valores de configuración o credenciales.

## Commits temáticos locales

Se preservan los tres commits previos sobre `origin/develop` cacheado. Nuevos, en orden:

- `4e5a63d`: catálogo revisado de nueve skills.
- `1b37ca5`: revisión/retirada y cierre S7-D-001.
- `8f2fd2a`: aislamiento de cuotas entre escenarios de perfiles.
- `ca2f491`: verificación pendiente solo tras credenciales válidas, contrato y pruebas.
- `e0577df`: decisiones acumulativas.
- El commit que incorpora esta nota: aprobación definitiva, resultados y límites de publicación (sin autorreferencia SHA).

## Advertencias y validaciones aplazadas

Se conservan los presupuestos aprobados: advertencia de bundle inicial de 500 kB en Web (**531.77 kB**, +31.77) y móvil (**534.23 kB**, +34.23); no se eleva el umbral ni se eliminan proveedores Ionic para ocultarla. Admin: **437.45 kB**, sin esa advertencia. Los cuatro builds terminan correctamente.

El servidor Angular de desarrollo emite además `NG0913` por dimensiones intrínsecas de los PNG oficiales respecto a su tamaño renderizado. No se redimensionan, recortan ni sustituyen esos recursos; se conserva el branding aprobado. Es una advertencia de rendimiento de desarrollo, no un fallo de build.

Continúan pendientes Android/iOS nativos, IME/teclados y gestores de contraseñas reales, zoom nativo del navegador, certificación WCAG global, despliegue HTTPS/cookies/almacenamiento seguro nativo e integración real Cloudflare R2. Las verificaciones en navegador y almacenamiento S3 local no sustituyen esas validaciones.

## Fase 2 aislada

Se conserva el worktree independiente `fcmatch-fase2-backend`, rama `feature/fase-2-notificaciones-backend`, HEAD `7a398132f1462e4a9d78e810413c11ba8b68f274`, basado en `12070b0`. No se copia ni integra su implementación. Las limitaciones de su PostgreSQL 5544 y puertos S3/SMTP siguen documentadas y no se reparan como parte de este cierre. No se interrumpen los servicios originales.

## Publicación recomendada — requiere autorización nueva

1. Revisar la divergencia remota y el flujo de ramas tras autorización; este cierre usa referencias `origin/develop` ya cacheadas, sin fetch ni sincronización remota.
2. Publicar primero el objeto exacto del catálogo Backend **`4e5a63d65e172558a18370ec6d12d2564fa8523f`**, de nueve skills/121 archivos. Índice, policy, guía, versiones y hashes de archivos/blobs coinciden en ese objeto local; Frontend y Admin fijan catálogo, policy y guía al mismo SHA. Los pins locales no acreditan disponibilidad HTTP.
3. Verificar por HTTPS real índice, policy, guía y todos los archivos, sus hashes/versiones y carga independiente sin fuentes privadas ni caché sustitutiva.
4. Publicar Backend/API/contrato antes de activar los clientes con `EMAIL_VERIFICATION_REQUIRED`. Publicar después los consumidores Frontend y AdminWeb fijados al mismo SHA y crear los PR hacia `develop`.
5. Dejar los PR abiertos para revisión del propietario. Autorizar publicación no equivale a autorizar integración. Fase 2 no pertenece a esta entrega.

Referencias cruzadas: `FCMatch-Frontend/docs/cierre-fase-1-2026-11-28.md` y `FCMatch-AdminWeb/docs/cierre-fase-1-2026-11-28.md`.
