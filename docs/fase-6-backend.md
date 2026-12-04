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

## Etapa 2 — servicio, API y transición competitiva

Inicio Liga real con 8–20 inscritos (no requiere llenar la capacidad), fecha informativa y modalidades aprobadas. Se generan todas las jornadas de una vez; Ritmo Libre habilita un partido cuando ambos jugadores han cerrado sus anteriores, y Por Jornadas espera los pendientes de la jornada vigente. Descansos y cancelaciones no bloquean artificialmente. Confirmación por rival, directa o automática y resolución de disputa reutilizan la misma vía de avance de Fase 5.

Los retiros/descalificaciones de fase regular conservan confirmados, excluyen todos los resultados contra el retirado del cómputo y cancelan sus restantes partidos, sin goles ni puntos ficticios. Al cerrar la regular, se congela la tabla y los clasificados, se audita la decisión y se crea el cuadro compartido. Con tres elegibles en ocho plazas se distinguen vacantes estructurales de W.O.: pases iniciales y derivados son `bye`; con dos se crea únicamente la final. Uno/cero elegibles finalizan sin generar partidos y con motivo durable. Retiros durante eliminatorias usan W.O. y no reescriben la tabla regular congelada.

Endpoints nuevos, todos sin query:

- `GET /api/v1/tournaments/:id/standings` y `/schedule`: sesión vigente y membresía comprobadas por Backend.
- `GET /api/v1/tournaments/spectate/:code/standings` y `/schedule`: capability existente, sin datos privados; calendario público solo publica confirmados.
- Listado de partidos existente admite filtro `phase=regular|knockout` y jornadas hasta 20. Las proyecciones incluyen fase, jornada y cruce nullable para regulares. Los partidos cancelados regulares se conservan en BD, pero no se ofrecen en calendario/listado.
- Cuadro y clasificación devuelven `completionReason`: `final_resolved`, `sole_eligible_player`, `no_eligible_players` o null mientras no exista resolución.

OpenAPI y tipos generados únicamente en Backend. No se distribuyen ni cambian contratos de clientes durante este bloque. El contrato conserva las operaciones Fase 5 y no implementa Grupos, estadísticas ni resumen final.

Revisión independiente focal identificó una omisión de proyección: `completion_reason` se persistía, pero la consulta de torneos no lo seleccionaba. Corregida la columna y su tipo explícito; las regresiones cubren su exposición privada/pública. La revisión es acotada y no equivale a una auditoría global de seguridad.

Verificación focal de Liga: **24/24** integraciones PostgreSQL y **5/5** recorridos HTTP con sesiones reales; sin fallos. Cubren 8/9/12/13/20 en ambas modalidades, descanso y desbloqueos, tablas/sorteo reproducible e inmutable, permisos, retiros y descalificaciones, reducción a 5/3/2/1/0, W.O. durante eliminatorias, cancelación en ambas fases y carreras en conexiones distintas por inicio, últimos resultados y retiro frente a resultado. HTTP cubre regular → eliminatorias → campeón, reporte con una evidencia S3 privada y confirmación, auditoría, inmutabilidad y motivo terminal visible para miembros y espectadores. Las fixtures sin elegibles simulan la salida atómica de todos antes del resolvedor bajo lock padre: la API ordinaria finaliza inmediatamente al quedar uno, sin dejar ventana para retirar al último tras finalizar.

Guía de integración posterior: [`fase-6-frontend-contrato.md`](fase-6-frontend-contrato.md). Ningún cliente se ha modificado. El control completo del repositorio se registra a continuación cuando termine; los conteos focales se solapan y no deben sumarse al control completo.

Primer control integrado: **213/213** unitarias/HTTP/contrato y **146/147** integraciones. El único fallo fue el catálogo estricto heredado que todavía esperaba solo las tablas hasta Fase 5; se añaden explícitamente `league_state` y `league_rests` sin sustituir la comparación exacta. Regresión focal del catálogo **1/1**, incluida repetición idempotente de migraciones. Typecheck, ESLint y build correctos tras esta corrección. Este intento no se declara check completo satisfactorio.

## Etapa 3 — concurrencia con sesiones reales

Se amplía HTTP con una barrera después del bloqueo de usuario en la autorización transaccional real (no la autenticación corta del preflight), dos conexiones y observación de bloqueos PostgreSQL. La versión anterior reproduce `40P01`: retiro200/resultado503 y espera FK. Se corrige exclusivamente el bloqueo de usuario de `SessionsRepository` a `FOR NO KEY UPDATE`, sin cambiar autenticación, rotación de refresh, permisos ni locks de familia/sesión. La fuerza conserva exclusión entre operaciones del mismo usuario, DELETE y actualizaciones de claves; deja de bloquear el `KEY SHARE` necesario para las FK de destinatarios.

Regresión determinista corregida: **1/1**, retiro200/resultado200, ningún SQLSTATE, sin espera FK; confirma resultado histórico conservado, retirada excluida de tabla, auditoría e inmutabilidad y notificaciones sin duplicados (`.local/phase6-session-lock-fixed.log`). Una invocación previa con filtro de nombre que no coincidía no ejecutó este escenario y no se cuenta como verificación. Revisión estática independiente confirma la seguridad de esta fuerza para los consumidores actuales de sesiones; no es garantía global contra deadlocks de otros flujos.

## Verificación final y entrega local

**Resultado: Fase 6 Bloque A Backend implementado y verificado localmente.** No cierra la integración de Fase 6 en clientes, no activa personal/demo, no publica y no inicia Fase 7.

| Control                  | Resultado efectivo                                                                                                                                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check` completo | Salida 0, **213/213** unitarias/HTTP/contrato y **148/148** integraciones reales; cero fallos, canceladas u omitidas. Incluye skills, TypeScript, ESLint, Prettier, OpenAPI y build.                                                         |
| Liga específica          | 27 pruebas puras de calendario/tablas/cuadro, 24 integraciones PG y 6 HTTP; están incluidas en el control completo, no se suman nuevamente.                                                                                                  |
| Concurrencia             | Dos conexiones distintas por inicio, últimos resultados clasificatorios y retiro frente a resultado. La prueba adicional con autorización HTTP real también pasa en el check completo: retiro200/resultado200, sin SQLSTATE ni espera FK.    |
| Contrato                 | OpenAPI válido, 10 advertencias `no-ambiguous-paths` (8 previas y 2 nuevas), sin desactivar reglas. UUID, capability y orden/longitud de rutas se verifican en ejecución.                                                                    |
| Generación               | Generación independiente en directorio ignorado nuevo: **2/2** archivos idénticos a `src/shared/api`, sin reescribir fuentes durante el check.                                                                                               |
| Dependencias             | Auditoría completa cero vulnerabilidades; `npm outdated` solo mantiene TypeScript7 fuera del rango compatible. Peer oficial de typescript-eslint exige `<6.1.0`; se conserva TS6.0.3, sin betas ni nuevas dependencias.                      |
| Persistencia y alcance   | Solo migración aditiva `1796400000000_league`, aplicada en PostgreSQL aislado `5546/fcmatch_phase4_test`. Repetir Up no aplica cambios. Personal5550/demo5560 y sus APIs/almacenamientos no se migran, escriben ni reinician por esta tarea. |
| Regresión                | Ciclo de partidos/evidencias/seguridad/sesiones/notificaciones/torneos previo incluido en el control completo, con resultados confirmados y auditoría inmutables.                                                                            |

Comando del check desde Backend, con Node local 26.14.0 y npm12.2.3 en PATH:

```text
node .local/phase4-acceptance-run.mjs run ../.tools/node-v26.14.0-win-x64/node_modules/npm/bin/npm-cli.js run check
```

Evidencia privada ignorada: `.local/phase6-complete-check.log`, `.local/phase6-generated-idempotence.log`, `.local/phase6-session-lock-fixed.log`, `.local/phase6-core-check.log` y `.local/phase6-catalog-check.log`. Los intentos fallidos anteriores se conservan como historia, no como verificaciones exitosas. El último check completo sustituye los intentos previos fallidos. Windows/PostgreSQL/SeaweedFS y sesiones reales verificados; no se atribuye ejecución remota CI/Linux, Cloudflare R2 real ni validación móvil nativa.

### Commits por etapa

| Commit local | Contenido                                                                               |
| ------------ | --------------------------------------------------------------------------------------- |
| `ee94f87`    | Inicio desde último Fase 5 local `62fb3d3` y consulta de reglas.                        |
| `e1b83eb`    | Siete parches estables de dependencias, sin paquetes nuevos.                            |
| `53fd832`    | Migración aditiva, persistencia, calendario circular, tablas y cuadro con plazas fijas. |
| `e3ef423`    | Servicio transaccional, API, notificaciones, contrato y pruebas PG.                     |
| `f8802ab`    | Corrección de deadlock sesión/FK y seis recorridos HTTP reales.                         |

El registro final de entrega y la precisión sobre motivos históricos se incorporan en un commit documental posterior, sin cambios funcionales tras el check completo.

### Operación posterior

- Frontend, AdminWeb y prototipo independiente permanecen fuera de esta tarea. Guía y OpenAPI preparados para integración posterior autorizada, sin distribución de fuentes entre repositorios.
- Las ampliaciones aprobadas están en el DERCAS Backend; sincronizar Contexto/documentos de otros repositorios queda pendiente por la prohibición expresa de modificarlos aquí.
- Antes de activar código en personal/demo/despliegue, obtener autorización operativa, respaldar y aplicar las migraciones pendientes. No usar los datos sintéticos de pruebas como datos personales o demo.
- Ramas sin publicación ni fusión. Esperar autorización para cualquier publicación, integración de clientes o Fase 7.
