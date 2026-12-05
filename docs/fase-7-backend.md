# Fase 7 — Bloque A Backend de Grupos y eliminación directa

## Inicio autorizado — 04/12/2026

Rama `feature/fase-7-backend` creada desde `36aa23c`, último commit local de Fase 6. El árbol estaba limpio; se conserva íntegro el historial de Fases 5 y 6. Autorización limitada a Backend, commits locales y pruebas aisladas. Sin publicación, fusiones, Fase 8, Frontend, AdminWeb ni prototipo móvil independiente.

Consultados AGENTS.md Backend, DERCAS de Contexto y Backend, plan aprobado (Fase 7), Engram (observación 143 y contexto reciente), informe de Fase 6 y motor de Liga existente. Skill PostgreSQL cargada. Se reutilizarán el calendario circular, el cálculo de tablas/desempates, el motor eliminatorio y el ciclo transaccional de partidos existentes; no se reinicia la planificación del producto.

Las ampliaciones de Fase 6 están documentadas en el DERCAS Backend, pero no se han sincronizado a Contexto u otros repositorios por la restricción de alcance anterior. La nueva autorización permite reutilizarlas donde sean aplicables, sin modificar los otros proyectos.

## Precisiones competitivas pendientes

No se han implementado ni elegido comportamientos para estos puntos:

1. **Cantidad de grupos:** DERCAS exige grupos equilibrados de 3 o 4, pero no fija cuántos. Con 12 participantes son válidos 3 grupos de 4 (6 clasificados) o 4 de 3 (8 clasificados); con 24, 6 de 4 o 8 de 3. El máximo cuadro de 16 descrito en DERCAS obliga además a no superar 8 grupos. Propuesta pendiente de aprobación: usar el menor número de grupos compatible con tamaños 3–4, repartidos con diferencia máxima 1 (para 8–32, `ceil(inscritos / 4)`).
2. **Prioridad de byes frente a puestos de grupo:** por puntos/DG/GF, un segundo de un grupo puede superar a un primero de otro. DERCAS exige primera ronda entre primeros y segundos y no precisa si los mejores byes se determinan entre todos los clasificados o si primero se favorece a los ganadores de grupo. Propuesta pendiente: priorizar primeros para los byes y aplicar puntos/DG/GF/desempate aprobado dentro de cada puesto. Si retiros dejan únicamente primeros de varios grupos, falta confirmar que se permiten cruces entre puestos iguales al ser imposible un primero-contra-segundo, conservando la separación de grupos cuando sea posible. Estas prioridades no se dan por autorizadas.
3. **Retiros entre cierre de grupos y validación:** Fase 7 añade una espera obligatoria antes de generar el cuadro. Falta precisar si un clasificado que sale en ese intervalo deja su plaza vacía conservando el snapshot (precedente de Fase 6), o si se promueve al siguiente elegible de su grupo. Propuesta pendiente: congelar al cerrar grupos, no promover terceros y conservar vacantes, excluyendo al retirado del cuadro efectivo.

Se mantienen las reglas ya aprobadas de Fase 6 donde correspondan: minitabla y reducción estricta, sorteo persistido/auditable, exclusión de retirados de tablas, conservación de confirmados y auditoría, byes sin resultados ficticios y resolución reducida con dos/uno/cero elegibles. No se propone normalizar puntos por cantidad de partidos: DERCAS prescribe puntos, diferencia y goles a favor sin promedios.

La validación de siembra por el organizador después de los grupos es obligatoria según DERCAS y el plan; no se sustituirá por generación automática al completar el último partido.

## Preflight efectivo

- Node local 26.14.0 comprobado.
- `npm audit --audit-level=low`: cero vulnerabilidades.
- `npm outdated --json`: SDK S3/presigner 3.1185.0 disponibles; TypeScript 7 continúa fuera del rango por la incompatibilidad documentada de ESLint. No se han actualizado dependencias todavía; las actualizaciones compatibles se validarán y registrarán en commit separado al continuar.
- No hay migraciones nuevas, cambios funcionales ni suites ejecutadas en este checkpoint. No se ha abierto conexión ni modificado ninguna base de datos, iniciado servicios o cambiado configuraciones de personal/demo.

Este registro acredita únicamente el inicio y la consulta de reglas, no la implementación ni el cierre del Bloque A.
