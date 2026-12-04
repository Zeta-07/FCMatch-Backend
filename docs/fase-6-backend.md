# Fase 6 — Bloque A Backend de Liga

## Inicio autorizado — 04/12/2026

Rama local `feature/fase-6-backend` creada desde `62fb3d3`, último commit local de Fase 5. El árbol Backend estaba limpio; se conserva íntegro el historial anterior. Sin publicación, fusiones ni inicio de Fase 7.

Alcance: implementar la Fase 6 del plan aprobado en `Contexto/plan para el desarrollo de la app.md`, exclusivamente en Backend. Calendario circular par/impar, descansos, ambas modalidades, tabla y desempates, retiros/descalificaciones, clasificación y reutilización del motor eliminatorio hasta campeón, notificaciones y OpenAPI. No se modifica Frontend, AdminWeb ni el prototipo móvil independiente.

Referencias consultadas: Engram (incluida observación 128), AGENTS.md Backend, DERCAS de Contexto, plan aprobado, `docs/fase-5-backend.md`, decisiones y motor/servicio de partidos existentes. Skill PostgreSQL cargada; referencia de orden consistente de bloqueos consultada. El motor eliminatorio existente admite 2–64 jugadores y separa esa capacidad del mínimo de inscripción de eliminación pura; no es necesario duplicarlo para las semifinales de Liga.

## Definiciones competitivas pendientes

No se han elegido comportamientos para estos casos, porque afectan clasificación y campeón:

1. **Empate entre tres o más participantes:** DERCAS 5.4 prescribe «resultado entre los empatados», pero no define la minitabla, sus criterios internos ni si se vuelve a calcular para un subconjunto que permanece empatado.
2. **Menos activos que plazas eliminatorias por retiros/descalificaciones:** DERCAS 5.1 establece 4 clasificados con 8–12 participantes y 8 con 13–20, pero no define el cuadro si quedan menos elegibles ni la resolución cuando quedan uno o ninguno. Tampoco precisa si el umbral se mantiene según los inscritos al inicio o se recalcula tras retiros.

Se solicita definición al propietario antes de implementar esas reglas. No se convierten hipótesis en decisiones aprobadas ni se modifica el DERCAS.

## Entorno y controles iniciales

- Node local comprobado: 26.14.0.
- `npm audit --audit-level=low`: cero vulnerabilidades.
- `npm outdated --json`: actualizaciones estables disponibles de SDK S3/presigner, Redocly, node-pg-migrate, Nodemailer, Prettier y smtp-server; TypeScript 7 sigue fuera del rango fijado y existe una excepción de compatibilidad previa. No se han actualizado dependencias en este checkpoint; su actualización y validación corresponden a una etapa separada al continuar.
- Perfil aislado existente revisado: `.local/phase4-acceptance-run.mjs`, PostgreSQL 5546 y almacenamiento 28333/28888. El runner valida destinos explícitos y evita fallback de configuración.
- No se han ejecutado migraciones ni escrituras en bases de datos, iniciado/reiniciado servicios, cambiado dependencias ni ejecutado suites funcionales. Personal y demo no se han tocado.

Este documento acredita únicamente la preparación y la consulta pendiente, no la implementación ni la verificación funcional del Bloque A.
