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
