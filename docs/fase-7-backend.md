# Fase 7 — Bloque A Backend de Grupos y eliminación directa

> Registro histórico de la entrega original. A1–A4 actualizan el contrato y A4 sustituye la aprobación manual por transición automática. Véanse [entrega acumulada](entrega-backend-fases-5-7.md) y [guía DeepSeek](guia-integracion-deepseek-a1-a4.md). Los conteos de este registro no son los del cierre acumulado.

## Inicio autorizado — 04/12/2026

Rama `feature/fase-7-backend` creada desde `36aa23c`, último commit local de Fase 6. El árbol estaba limpio; se conserva íntegro el historial de Fases 5 y 6. Autorización limitada a Backend, commits locales y pruebas aisladas. Sin publicación, fusiones, Fase 8, Frontend, AdminWeb ni prototipo móvil independiente.

Consultados AGENTS.md Backend, DERCAS de Contexto y Backend, plan aprobado (Fase 7), Engram (observación 143 y contexto reciente), informe de Fase 6 y motor de Liga existente. Skill PostgreSQL cargada. Se reutilizarán el calendario circular, el cálculo de tablas/desempates, el motor eliminatorio y el ciclo transaccional de partidos existentes; no se reinicia la planificación del producto.

Las ampliaciones de Fase 6 están documentadas en el DERCAS Backend, pero no se han sincronizado a Contexto u otros repositorios por la restricción de alcance anterior. La nueva autorización permite reutilizarlas donde sean aplicables, sin modificar los otros proyectos.

## Consulta inicial — resuelta por el propietario

Historial del checkpoint inicial `839a40a`: entonces no se habían elegido comportamientos para estos puntos. Las decisiones posteriores y el cierre se registran debajo; no quedan estas consultas pendientes.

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

El checkpoint inicial anterior acreditaba únicamente preparación y consulta; las etapas siguientes registran su resolución y los resultados efectivos.

## Resolución aprobada y ejecución

El propietario aprobó los tres puntos: mínimo número de grupos, primeros prioritarios para byes y comparación entre grupos normalizada por partidos computables, emparejamientos con preferencias y excepciones por retiros, y clasificación cerrada sin reemplazar retirados. Ampliaciones incorporadas al DERCAS Backend; las propuestas previas quedan como historia, no como decisiones pendientes.

La comparación normalizada reutiliza los contadores de la tabla de Liga: puntos/PJ, DG/PJ y GF/PJ; dentro de un grupo no se normaliza. Se usan productos cruzados BigInt para no resolver posiciones por redondeos. Con cero computables se representan totales normalizados cero y se aplica el sorteo persistido si corresponde. Se mantiene primero la separación de grupos al optimizar emparejamientos, luego los puestos opuestos y, al empatar soluciones, el orden determinista de siembra. Las preferencias se aplican sobre quienes no tienen bye; los byes ya se asignan por la prioridad aprobada.

Se mantienen el calendario circular, la tabla/minitablas, los desbloqueos de regular y el motor eliminatorio existentes. Se generaliza el núcleo circular para grupos de 3/4 sin relajar la validación 8–20 de Liga. No se generan partidos para descansos, byes ni vacantes.

Mantenimiento separado `b4633e1`: SDK S3/presigner 3.1185.0 y transitivas estables. Build, ESLint y 13 pruebas puras de almacenamiento/evidencias correctos; auditoría cero. El primer comando incluyó un patrón de integración S3 que no correspondía a un archivo existente; no acredita integración S3. Se verifica después con los archivos reales de integración de almacenamiento, registrando sus resultados efectivos por separado.

## Etapa 1 — motores y persistencia

- Migración aditiva `1796400001000_groups`: grupos, miembros y estado/versiones; vínculo de partido regular al grupo, claves foráneas compuestas y protección de asignaciones iniciadas y snapshots. No se modifica ninguna migración anterior.
- Migración adicional `1796400002000_group_assignment_identity`: inmoviliza la identidad del padre/usuario/grupo antes de verificar el estado del torneo, evitando mover por SQL una asignación desde un torneo iniciado hacia otro abierto. Se agrega otra migración porque la primera ya había sido aplicada a pruebas; no se reescribe la aplicada.
- Se reutiliza el núcleo circular y la tabla/minitablas existentes. El motor eliminatorio admite emparejamientos iniciales explícitos validados sin duplicar series, avances ni dependencias.
- Motor nuevo de distribución, orden normalizado y matching exacto: 38 pruebas puras nuevas. Núcleo compartido/calendario de tres y cuatro y validación de emparejamientos: otras 4. No se suman las pruebas antiguas que el agente ejecutó junto a ellas.
- SDK actualizado: integración real S3 **2/2**, además de las 13 puras ya registradas (`.local/phase7-sdk-storage-check.log`).
- Primera regresión focal amplia: **208/209**, solo falló una expectativa del arnés Fase 4 que no configura motor de competición. Se conserva el 409 de servicio no configurado y se corrige el nombre del escenario; verificación focal posterior **1/1**. No se atribuye ese fallo a una ejecución real de Grupos ni se considera éxito global.
- Typecheck, ESLint y build correctos tras las correcciones iniciales. Los recorridos HTTP reales de Grupos pasan **6/6** (8/10/13/32 participantes, sesiones y S3); la suite PostgreSQL específica sigue verificándose en este checkpoint.

La revisión estática independiente identificó el posible traslado SQL de asignaciones descrito y un despacho de retiro basado en un estado de grupos residual al cambiar de formato antes de iniciar. Se exige ahora formato actual Grupos y fase realmente iniciada para elegir esa rama; los torneos cambiados a Liga/eliminación usan sus motores y W.O. originales. Se incorporan regresiones específicas para comprobar ambas correcciones; no se declara una auditoría global de seguridad.

Todas las migraciones y fixtures usan únicamente el destino de pruebas `_test` en 5546 y S3 de pruebas existente. Personal, demo y otros proyectos no se modifican ni se reinician.

## Etapa 2 — servicio, API e integraciones

Preparación automática/manual con versiones, comprobación de inscripción vigente y bloqueo del torneo. Inicio real de Grupos en la API compartida; calendario y desbloqueos reutilizan el motor de Liga, y reportes/ediciones/confirmaciones/disputas/auto-confirmación reutilizan Fase 5. Al cerrar la regular se congelan tablas y clasificados sin generar todavía el cuadro. La validación del organizador comprueba versión y elegibilidad en la misma transacción que persiste el plan, crea el cuadro compartido y emite las notificaciones de fase/partidos. No se aceptan clasificados ni emparejamientos arbitrarios del cliente.

Las lecturas privadas y capability devuelven `GroupStageView`, sin correo, IDs internos de usuario, reportes, disputas ni evidencias privadas. El calendario existente admite Grupos y las listas añaden filtro de grupo; `groupId` solo pertenece a los partidos regulares. El plan antes de validar es determinista sobre los elegibles; una vez validado se conserva, y los retiros se resuelven por W.O. sin reescribir el snapshot.

Verificación focal efectiva: **50/50** integraciones PostgreSQL y **6/6** recorridos HTTP con sesiones/almacenamiento reales. Incluye cantidades límite y grupos de distintos tamaños en ambas modalidades, reparto y manual estricto, inscripción obsoleta, descansos, tablas y normalización, versión/roles/CSRF, espera obligatoria y validación explícita, retiros regulares y posteriores al cierre sin promover terceros, casos reducidos, final, W.O., cancelación, auditoría, privacidad e inmutabilidad. Ocho carreras PG comprueban PID distintos, serialización y rollback sin datos parciales. Las regresiones de cambio de formato y traslado SQL de asignaciones pasan; el cierre estático independiente confirma ambas correcciones sin nuevos hallazgos asociados en su alcance.

Con diez participantes y dos byes para primeros, un cruce segundo–segundo puede ser inevitable. Se registra como excepción del plan, no se inventan participantes ni se revocan byes legítimos para ocultarlo.

Contrato válido y **17/17** pruebas focales de contrato correctas; 11 advertencias de rutas ambiguas (10 previas y una nueva de Grupos), sin desactivar reglas. Guía posterior: [`fase-7-frontend-contrato.md`](fase-7-frontend-contrato.md). Solo se generan tipos Backend; no se distribuyen a los clientes.

Estos conteos focales se solapan con el control completo posterior y no deben sumarse como ejecuciones adicionales. El cierre definitivo se acredita a continuación.

## Cierre definitivo — 05/12/2026

**Fase 7 — Bloque A Backend implementado y verificado localmente.** La ejecución completa anterior terminó correctamente antes de la interrupción del harness. Al retomar, la rama seguía en `0ea084d`, con árbol limpio y sin cambios funcionales posteriores al control. Se aprovechan sus resultados, incluidas las 50/50 PG y 6/6 HTTP aprobadas: no se repiten suites, migraciones ni servicios para este cierre documental.

| Control                  | Resultado efectivo                                                                                                                                                                                                                                                                                                                                               |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check` completo | Salida 0: **259/259** unitarias/HTTP/contrato y **204/204** integraciones reales. Cero fallos, omitidas o canceladas. Incluye skills, TypeScript, ESLint, Prettier, OpenAPI y build final.                                                                                                                                                                       |
| Grupos específico        | 42 pruebas puras nuevas, **50/50 PG** y **6/6 HTTP**, incluidas en el control completo; no sumar otra vez. Ocho carreras PG con conexiones/PID distintos y rollback sin parciales.                                                                                                                                                                               |
| Contrato                 | OpenAPI válido con 11 advertencias `no-ambiguous-paths` (10 anteriores y una nueva), sin desactivar reglas. Rutas, permisos y datos públicos comprobados por HTTP.                                                                                                                                                                                               |
| Tipos generados          | Generación independiente previa y, al retomar, comparación de hashes con sus archivos conservados: **2/2 idénticos**. No se regenera ni distribuye código a clientes.                                                                                                                                                                                            |
| Dependencias             | Auditoría completa previa: **0 vulnerabilidades**, incluidas dependencias de desarrollo, sobre el lock de `b4633e1`, sin cambios posteriores. SDK S3/presigner 3.1185.0. Se conserva la excepción documentada TS6/TS7 por el peer compatible de ESLint; no se instalan betas ni dependencias nuevas. No se repite ni se presenta como auditoría nueva del 05/12. |
| Integridad               | Confirmados y auditoría inmutables; snapshots cerrados, versiones y validación transaccional; regresiones de formato residual y movimiento SQL de asignaciones correctas. Revisión estática focal cerrada, sin afirmar seguridad global.                                                                                                                         |
| Entorno                  | Windows, PostgreSQL y S3/SeaweedFS de pruebas. No se atribuye CI remota/Linux, R2 real ni ejecución móvil nativa. Personal/demo y otros proyectos no se migran, escriben ni reinician.                                                                                                                                                                           |

Comando ejecutado anteriormente desde Backend, con Node26.14.0/npm12.2.3 locales:

```text
node .local/phase4-acceptance-run.mjs run ../.tools/node-v26.14.0-win-x64/node_modules/npm/bin/npm-cli.js run check
```

Evidencia privada ignorada: `.local/phase7-complete-check.log` conserva los dos resúmenes exitosos y la invocación final de `tsc`; `.local/phase7-generated-idempotence.log` y su directorio de salida conservan la generación comparada. Las comprobaciones focales y el intento anterior con el arnés sin motor quedan como historia, no sustituyen ni inflan el control completo.

El harness notificó después la cancelación del lanzador S3 por reinicio del servidor. No es una cancelación de las suites ya terminadas; no se reinician servicios para cerrar esta documentación. El siguiente ensayo que necesite almacenamiento deberá comprobar únicamente el entorno aislado correspondiente.

### Migraciones y commits

Migraciones nuevas, aplicadas solo en `5546/fcmatch_phase4_test`, sin alterar migraciones anteriores ni ejecutar Down:

- `1796400001000_groups.cjs`: grupos, membresías, estado/versiones, snapshots y referencia de partidos al grupo.
- `1796400002000_group_assignment_identity.cjs`: identidad inmutable de asignaciones y comprobación segura del padre original.

| Commit local | Etapa                                                                            |
| ------------ | -------------------------------------------------------------------------------- |
| `839a40a`    | Inicio desde Fase 6 `36aa23c` y consulta de reglas.                              |
| `b4633e1`    | Actualización estable del SDK S3 y transitivas.                                  |
| `b1d5cbe`    | Motores compartidos, distribución/normalización/matching y persistencia aditiva. |
| `0ea084d`    | Servicio transaccional, API, validación, contrato y pruebas.                     |

El cierre documental se incorpora en un commit posterior, sin cambios funcionales ni nuevas ejecuciones de las suites aprobadas.

### Entrega y límites

- Flujo completo Backend: preparación → grupos → tablas y clasificados congelados → validación del organizador → eliminatorias → campeón o motivo terminal excepcional.
- Guía Frontend lista en [`fase-7-frontend-contrato.md`](fase-7-frontend-contrato.md); contrato en `docs/openapi.yaml` y tipos en `src/shared/api`. No se modifica ni integra ningún cliente.
- Las ampliaciones aprobadas constan en DERCAS Backend y decisiones. La sincronización de Contexto y otros repositorios queda pendiente por la restricción de alcance.
- Activar código en personal/demo/despliegue requiere autorización operativa, respaldo y migraciones pendientes; no se realiza aquí.
- Sin publicación, Pull Request, fusión ni inicio de Fase 8. Esperar autorización para el trabajo posterior.
