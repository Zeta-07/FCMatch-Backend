# Fase 6 — Bloque A Backend de Liga

## Inicio autorizado — 04/12/2026

Rama local `feature/fase-6-backend` creada desde `62fb3d3`, último commit local de Fase 5. El árbol Backend estaba limpio; se conserva íntegro el historial anterior. Sin publicación, fusiones ni inicio de Fase 7.

Alcance: implementar la Fase 6 del plan aprobado en `Contexto/plan para el desarrollo de la app.md`, exclusivamente en Backend. Calendario circular par/impar, descansos, ambas modalidades, tabla y desempates, retiros/descalificaciones, clasificación y reutilización del motor eliminatorio hasta campeón, notificaciones y OpenAPI. No se modifica Frontend, AdminWeb ni el prototipo móvil independiente.

Referencias consultadas: Engram (incluida observación 128), AGENTS.md Backend, DERCAS de Contexto, plan aprobado, `docs/fase-5-backend.md`, decisiones y motor/servicio de partidos existentes. Skill PostgreSQL cargada; referencia de orden consistente de bloqueos consultada. El motor eliminatorio existente admite 2–64 jugadores y separa esa capacidad del mínimo de inscripción de eliminación pura; no es necesario duplicarlo para las semifinales de Liga.

## Definiciones competitivas pendientes

No se han elegido comportamientos para estos casos, porque afectan clasificación y campeón:

1. **Empate entre tres o más participantes:** DERCAS 5.4 prescribe «resultado entre los empatados», pero no define la minitabla, sus criterios internos ni si se vuelve a calcular para un subconjunto que permanece empatado.
2. **Menos activos que plazas eliminatorias por retiros/descalificaciones:** DERCAS 5.1 establece 4 clasificados con 8–12 participantes y 8 con 13–20, pero no define el cuadro si quedan menos elegibles ni la resolución cuando quedan uno o ninguno. Tampoco precisa si el umbral se mantiene según los inscritos al inicio o se recalcula tras retiros.

Resueltas por el propietario el 04/12/2026: minitabla puntos/DG/GF con recálculo de subconjuntos estrictamente menores; sorteo persistido y auditable como último recurso. Plazas fijas al inicio, retirados/descalificados excluidos, pases directos a los mejores; dos elegibles disputan la final, uno es campeón sin partidos, cero finaliza sin campeón con motivo registrado. Ampliación incorporada al DERCAS Backend. No se modifican los documentos de otros repositorios ni Contexto por el alcance exclusivo autorizado.

## Entorno y controles iniciales

- Node local comprobado: 26.14.0.
- `npm audit --audit-level=low`: cero vulnerabilidades.
- `npm outdated --json`: actualizaciones estables disponibles de SDK S3/presigner, Redocly, node-pg-migrate, Nodemailer, Prettier y smtp-server; TypeScript 7 sigue fuera del rango fijado y existe una excepción de compatibilidad previa. No se han actualizado dependencias en este checkpoint; su actualización y validación corresponden a una etapa separada al continuar.
- Perfil aislado existente revisado: `.local/phase4-acceptance-run.mjs`, PostgreSQL 5546 y almacenamiento 28333/28888. El runner valida destinos explícitos y evita fallback de configuración.
- No se han ejecutado migraciones ni escrituras en bases de datos, iniciado/reiniciado servicios, cambiado dependencias ni ejecutado suites funcionales. Personal y demo no se han tocado.

El checkpoint inicial anterior acreditaba únicamente preparación y consulta; las etapas siguientes registran su resolución y las verificaciones efectivas.

## Etapa 1 — persistencia y motores

Reglas pendientes resueltas e incorporadas al DERCAS Backend y a decisiones. Migración nueva aditiva `1796400000000_league`: fases regular/eliminatoria por torneo, jornadas hasta 20, partidos regulares en el mismo ciclo Fase 5, descansos explícitos, estado de Liga con plazas y sorteo inmutables, snapshot definitivo de tabla/clasificación, auditoría de torneo y motivo de finalización. Conserva todos los partidos/auditorías existentes y los triggers de confirmados; no modifica migraciones anteriores ni usa Down. Aplicada mediante arnés de integración exclusivamente en `5546/fcmatch_phase4_test`.

Calendario circular y tablas en motor puro; el motor eliminatorio existente admite tamaño fijo opcional para conservar plazas con vacantes, sin fabricar resultados. El sorteo SHA-256 se compromete al inicio y se filtra por elegibles sin repetirlo.

Verificación focal efectiva: **60/60** pruebas de motores Liga/cuadro y regresión PG de partidos/torneos, cero fallos/omitidas/canceladas (`.local/phase6-core-check.log`). Typecheck y ESLint correctos tras la integración inicial. El primer ensayo focal falló por contaminación de reservas huérfanas históricas en almacenamiento simulado y una comparación entre relojes distintos; el arnés ahora limita huérfanos a sus objetos y verifica el plazo con el reloj autoritativo PostgreSQL, sin cambiar el plazo productivo ni relajar inmutabilidad. La prueba antigua de inicio no disponible se conserva para Grupos, aún fuera de alcance.

Mantenimiento de dependencias en commit separado `e1b83eb`: siete parches compatibles, build y auditoría cero correctos. No se atribuye éxito al primer check completo que falló por infraestructura apagada; el control integrado final queda pendiente.
