# Entrega local Backend — Fases 5, 6 y 7, ajustes A1–A4

## Alcance

Única API Express/PostgreSQL. Trabajo exclusivamente en `FCMatch-Backend`, rama `feature/fase-7-backend`, a partir de `fdde7d9`. Sin personal/demo, clientes, publicación, fusiones ni Fase 8. Las migraciones e integraciones se ejecutan solo contra el perfil aislado `_test`.

## Funcionalidades entregadas

- **Fase 5:** eliminación directa 8–64, siembra/byes, series ida/vuelta incluida final, adicionales sin empate, reportes/evidencia privada procesada, confirmación/disputa/resolución/delegación, auditoría inmutable, permisos y jobs. Reutilizados, no reimplementados.
- **Fase 6:** Liga 8–20, calendario circular/descansos, Ritmo Libre/Por Jornadas, tabla con minitablas y sorteo determinista, clasificación/KO, bajas sin puntos ficticios, finalización y motivos excepcionales.
- **Fase 7:** Grupos 8–32 equilibrados de 3/4, preparación automática/manual antes de iniciar, tablas por grupo, clasificación congelada, ratios exactos entre grupos, prioridad de primeros/byes y matching determinista. **A4 elimina la aprobación manual: KO se genera automáticamente y de forma atómica al completar la regular.**
- **A1:** participación/historial independientes del rol; colaboradores nuevos solo desde jugadores activos, sin revocar permisos previos o tras retiro voluntario.
- **A2:** auditoría única de torneo de las bajas y notificaciones privadas transaccionales; expulsiones con explicación limitada y confirmación explícita.
- **A3:** borrador completo con publicación explícita compatible con clientes legados y HTTP 409 MATCH_BLOCKED sin impedir consultas autorizadas.
- **A4:** recuperación de awaiting_validation previo por el job groups_advancement, actor de sistema y compatibilidad idempotente de la ruta obsoleta de validación.

Conservados clasificación, desempates, byes, cruces, bajas, resultados confirmados e historial. Ningún cliente contiene reglas de negocio nuevas en esta entrega; no se implementan estadísticas/resumen final de Fase 8.

## Atomicidad y operación

La última confirmación/baja que cierra Grupos, snapshot, siembra, etapa/series/partidos, auditoría y avisos comparten transacción y lock del torneo. Reintentos/competidores releen el estado; unicidad de etapa y eventos complementa los locks. Un fallo revierte todo, incluido el último resultado. Registros manuales previos no se alteran; nuevas transiciones usan actor null y modo automatic, sin atribuir aprobación al organizador.

El scheduler existente ejecuta groups_advancement cada 30 s, hasta 100 pendientes por lote. Revalida formato/estado, fase completa y elegibilidad contra snapshot congelado; no promueve terceros ni reactiva cancelados/finalizados. 0/1 elegibles finalizan sin cuadro; dos producen final. La migración A4 solo añade estructura; la recuperación competitiva se realiza por servicio, no por SQL de migración.

## Migraciones y contrato

Migraciones aditivas acumuladas, en orden: `1796400001000_groups`, `1796400002000_group_assignment_identity`, `1796480000000_member_participation`, `1796480001000_member_removal_notifications`, `1796480002000_tournament_publication_mode`, `1796480003000_automatic_group_transition` (archivos `.cjs`). No se reescriben migraciones aplicadas ni se usa Down.

OpenAPI y modelos generados permanecen solo en Backend. [Guía consolidada para DeepSeek](guia-integracion-deepseek-a1-a4.md): ocho ajustes, migraciones, payloads, errores, estados y cambios requeridos en móvil/Web. El endpoint validate-seeding queda deprecated, no eliminado; awaiting_validation/validatedAt se conservan como compatibilidad de datos históricos, no como requisito de aprobación.

Antes de activar personal/demo/despliegue: autorización operativa, respaldo, migraciones pendientes, arranque del único Backend con scheduler y verificación específica. No hacerlo como parte de esta entrega. Sincronizar DERCAS/contratos a otros repositorios requiere otra tarea autorizada.

## Verificación acumulada

Pendiente registrar la única validación integral A1–A4 y las correcciones focales que resulten necesarias. No reutilizar los conteos antiguos como evidencia de este cierre.

## Historial y límites

Referencias históricas: [Fase 5](fase-5-backend.md), [Fase 6](fase-6-backend.md), [Fase 7 original](fase-7-backend.md). Sus referencias a aprobación manual son históricas y quedan sustituidas por A4.

Commits previos de esta rama: `36c4bd3` cierre original, `d183fa5` A1, `e05a434` A2 y `fdde7d9` A3. El cierre A4 y la evidencia acumulada se incorporan en los commits locales de esta entrega.

Pruebas locales Windows/PostgreSQL/S3 compatible no acreditan CI remota/Linux, Cloudflare R2 real, validación móvil nativa ni integración de clientes. Auditoría de dependencias no equivale a garantía global de seguridad.
