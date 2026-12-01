# Fase 5 — Bloque A Backend

Autorización del propietario: 01/12/2026. Solo eliminación directa y motor común de partidos; sin Frontend, Liga, Grupos, RF-09, publicación ni fusiones. Commits locales por etapa. Fuente: DERCAS y plan aprobado, sección Fase 5 de `Contexto/plan para el desarrollo de la app.md`.

Rama `feature/fase-5-backend` desde `origin/develop` (Fase 4 publicada). Desarrollo personal 5550/API3004 y almacenamiento 31333/31888 no se migran ni se reinician. Pruebas exclusivamente con perfil aislado existente `.env.test.phase4` (5546 y S3 28333/28888). No borrar datos, inicializar clústeres ni usar Down.

## Etapas y evidencia

Implementación en curso; este documento no acredita controles aún no ejecutados. Los resultados efectivos se registrarán por etapa. Cloudflare R2 real y validación nativa permanecen pendientes. Estadísticas y resumen final completo siguen en Fase 8.

### Persistencia y motores

Node local 26.14.0, SDK S3/presigner actualizado a 3.1183.0 (commit `7f9e9c6`); auditoría cero. TypeScript 6.0.3 conserva la incompatibilidad documentada de typescript-eslint con 7.x. Baseline unitario, build y lint correctos antes de continuar.

Migración nueva aditiva: fases/rondas/cruces/partidos/reportes/evidencias/disputas/delegaciones/auditoría, diario de cargas y ejecuciones de jobs. Trigger impide UPDATE/DELETE de cualquier partido confirmado; auditoría append-only. No se modifica ninguna migración anterior. Up correcto exclusivamente en `5546/fcmatch_phase4`. PostgreSQL de pruebas estaba detenido: se reanuda su clúster existente sin init/configure/reset. Desarrollo 5550/3004 no se toca.

Motor puro reutilizable 2–64 (torneo puro exige 8–64), siembra criptográfica, byes mejores siembras y resolución global/extra. Evidencias con contenido PNG/JPEG real, 1–2, 5 MiB cada una, 16.777.216 píxeles/8192 por lado, sin animaciones; recodificación sanitaria sin cambiar dimensiones ni orientación. GET firmado 60 s; claves opacas y sin ACL pública. **80/80 pruebas focales** motor+almacenamiento, typecheck/lint correctos. No acredita aún integración de partidos ni verificación final.
