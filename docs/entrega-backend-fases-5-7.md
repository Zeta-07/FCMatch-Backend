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

Validación acumulada por etapas, sin reiniciar la batería integral. El primer `npm run check` verificó skills, tipos y lint y se detuvo en formato de una prueba; se corrigió y se continuaron únicamente las etapas pendientes. La batería unitaria se ejecutó una vez: 265/266 pasaron, y una aserción textual que exigía aprobación manual se adaptó a A4 y pasó en su revalidación focal 1/1. Evidencia combinada: **266 casos unitarios/contrato verificados**, sin omitidos ni cancelados; no se cuentan reintentos como casos adicionales.

| Control                      | Evidencia actual                                                                                                                                                                                                  |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skills y TypeScript estricto | Correctos en el control integral.                                                                                                                                                                                 |
| ESLint y formato global      | Correctos; cierre de documentos y eventuales regresiones se controla por archivos afectados.                                                                                                                      |
| OpenAPI                      | Válido, 11 advertencias previas; ninguna regla desactivada.                                                                                                                                                       |
| Modelos                      | Generación independiente: 2/2 archivos idénticos por hash.                                                                                                                                                        |
| Unitarias/contratos          | 266 casos verificados (265 iniciales + 1 corregido/focal).                                                                                                                                                        |
| Integraciones reales         | **245 casos verificados**: 240 pasaron en la única ejecución completa; cinco fallos de fixtures se corrigieron y los siete casos afectados por esos cambios pasaron en control focal. Sin omitidos ni cancelados. |
| Migraciones                  | UP sobre `_test`, runner repetible y restricciones/índices/actor automático comprobados en PostgreSQL real. Sin Down ni cambios de migraciones anteriores.                                                        |
| Build final                  | Correcto (`tsc -p tsconfig.build.json`), sin cambios productivos posteriores.                                                                                                                                     |
| Auditoría de dependencias    | **0 vulnerabilidades**, incluidas dependencias de desarrollo, sobre el lock sin cambios.                                                                                                                          |

**Resultado acumulado:** 266 unitarias/contratos + 245 integraciones = **511 casos distintos verificados**. No se repiten las baterías completas ni se suman revalidaciones como casos nuevos. El comando inicial no tuvo salida cero: se detuvo en formato y luego se continuaron por separado las etapas pendientes; las integraciones completas registraron los cinco fallos descritos y el cierre se acredita con sus correcciones focales, no ocultando ese intento.

Las cinco regresiones eran de pruebas, no cambios necesarios de reglas productivas: tres contadores globales se contaminaron con escrituras concurrentes de otras fixtures (ahora se limitan al torneo/usuarios propios); el final HTTP anterior esperaba solo confirmados y ahora comprueba explícitamente W.O. de bajas posteriores al cuadro; y la fixture «un elegible al cerrar regular» se prepara atómicamente, pues bajas secuenciales pueden completar legítimamente los grupos cuando aún quedan dos y generar una final antes de la siguiente baja. No se elimina ese cuadro real para satisfacer un aserto obsoleto. Las comprobaciones de resultados, motivos, privacidad, historia y rollback se mantienen.

Se probaron cantidades y modalidades de los tres formatos, casos 0/1/2 elegibles antes del cuadro, clasificación congelada sin terceros, byes y cruces deterministas, transición y último resultado atómicos con fallo posterior a avisos, recuperación histórica, replay, cancelación y carreras entre conexiones PostgreSQL distintas. Las integraciones incluyeron S3 compatible real, SMTP local y sesiones/JWT reales; las pruebas de dominio que usan actores sintéticos/almacenamiento en memoria no se presentan como otra validación de R2 o de JWT.

Evidencia privada ignorada: `.local/a1-a4-complete-check.log`, `a1-a4-format-resume.log`, `a1-a4-api-lint.log`, `a1-a4-unit-contract.log`, `a1-a4-unit-fix.log`, `a1-a4-integrations.log`, `a1-a4-integration-fixes.log`, `a1-a4-build.log`, `a1-a4-dependency-audit.log` y `a1-a4-generated-check.log`. Los resultados previos de A1–A3 no se presentan como una ejecución nueva.

## Historial y límites

Referencias históricas: [Fase 5](fase-5-backend.md), [Fase 6](fase-6-backend.md), [Fase 7 original](fase-7-backend.md). Sus referencias a aprobación manual son históricas y quedan sustituidas por A4.

Commits previos de esta rama: `36c4bd3` cierre original, `d183fa5` A1, `e05a434` A2 y `fdde7d9` A3. `76c296b` implementa A4, contrato, documentación y adaptación de pruebas; `4c1cb5c` corrige el aislamiento de pruebas y las expectativas obsoletas, sin cambios productivos. El cierre documental se incorpora en un commit posterior.

**Backend Fases 5–7 y A1–A4 cerrado localmente.** La integración móvil/Web queda documentada y pendiente de autorización. No hay publicación, Pull Request, fusión ni inicio de Fase 8. El arranque operativo y la migración de personal/demo siguen sin realizarse.

Pruebas locales Windows/PostgreSQL/S3 compatible no acreditan CI remota/Linux, Cloudflare R2 real, validación móvil nativa ni integración de clientes. Auditoría de dependencias no equivale a garantía global de seguridad.
