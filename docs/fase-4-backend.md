# Fase 4 — Backend de torneos

## Alcance y autorización — 30/11/2026

El propietario aprueba el plan integrado de Fases 4–7 con entregas separadas Backend → Frontend. Esta entrega implementa exclusivamente Backend de Fase 4 y permite commits locales por etapa. Prohibidos push, PR y fusiones sin nueva autorización. No declara Fase 4 cerrada ni inicia interfaces, partidos, calendarios, resultados o motores de Fases 5–7.

Fase 3 y RF-09 (invitaciones directas a amigos aceptados) quedan expresamente pendientes. La inscripción se realiza mediante código/enlace con confirmación explícita. No se sustituye la amistad por invitaciones a desconocidos. SeaweedFS continúa como S3 privado de desarrollo; la validación con Cloudflare R2 real queda pendiente para producción.

## Recuperación

Rama local `feature/fase-4-torneos-backend`, creada sobre el cierre de Fase 2. Las fases cerradas, Arena Elite y los repositorios Frontend/AdminWeb se preservan. Perfiles privados, dumps y evidencias permanecen ignorados, nunca en commits.

Etapas: herramientas compatibles; persistencia y dominio; API/contrato; pruebas y verificación final. Los resultados efectivos, límites y commits se incorporarán aquí al terminar cada etapa; este registro no acredita controles todavía no ejecutados.

## Herramientas

El PATH global usa Node 24.19.0/npm 11.17.0; no se modifican instalaciones globales. Se verifica el índice oficial de Node: 26.14.0 LTS publicado el 30/11, y el registro npm: 12.2.3 estable. Instalación local de Node verificada contra SHASUMS256 oficial, sin detener los servicios existentes. Actualizaciones compatibles: AWS SDK S3/presigner 3.1181.0, Redocly 2.86.0, jose 6.2.19, nodemailer 10.6.2 y smtp-server 3.21.8. Sin dependencias nuevas. TypeScript conserva 6.0.3: `typescript-eslint` vigente exige `>=4.8.4 <6.1.0`, incompatible con 7.0.2; no se instala una versión incompatible ni prerelease. CI Backend alinea únicamente su versión de Node; conserva controles y servicios.

## Requisitos pendientes

- Frontend de Fase 4 y aceptación funcional/visual del propietario.
- Fase 3 y RF-09, sin implementación simulada.
- Inicio competitivo, retiros durante competición, calendario, siembra y grupos editables, partidos y sus notificaciones: Fases 5–7.
- Estadísticas e historial/resumen final: Fase 8; eliminación completa de cuenta: Fase 9.
- Cloudflare R2 real y validación nativa: preparación de producción/Fase 11.

## Punto de recuperación 1 — herramientas

Commit local `0081e46` (`chore: actualizar herramientas y dependencias compatibles`): seis actualizaciones compatibles, lock, Node mínimo y Node de CI. Node local 26.14.0/npm 12.2.3 comprobados, `skills:check` verifica las nueve skills, build de producción correcto y auditoría completa con umbral low sin vulnerabilidades. La regresión de negocio se centraliza sobre el candidato integrado posterior, no se atribuye a este commit una ejecución aún no realizada.

Al comenzar, los puertos de desarrollo y pruebas no tenían servicios activos; la conexión de solo lectura a desarrollo devolvió ECONNREFUSED. Se reanuda únicamente el clúster existente de pruebas en 5544 y su SeaweedFS aislado. No se arranca, migra ni modifica el dataset persistente 5550 ni el original archivado. La migración nueva se valida en pruebas; su aplicación en desarrollo queda pendiente de respaldo coherente y procedimiento de continuidad.

## Punto de recuperación 2 — persistencia y dominio

Migración aditiva `1796054400000_tournaments.cjs`: `tournaments`, `tournament_members`, índices, FK diferida de organizador a miembro, cupo protegido en BD y restricciones de configuración. No se modifica ninguna de las siete migraciones previas; no se crean tablas vacías de partidos/fases/grupos. Los UUID y la membresía estable constituyen la base compartida; la moderación es independiente de la participación.

Servicio y repositorio separados, autorización mediante `SessionsService.authorized` y su misma transacción, bloqueo del torneo para cada mutación y recuento actualizado después del bloqueo. Organizador inicialmente miembro no jugador; decide inscribirse mediante el mismo flujo que cualquier participante. Los listados son privados y paginados. La vista pública exige código aleatorio de 192 bits y no expone códigos adicionales, correos, propietarios privados ni evidencias. Sin catálogo público.

Configuración incompleta produce borrador; válida abre automáticamente, sin comprobar la fecha informativa. Insignias incorporadas `generic`, `shield`, `trophy`, con genérica por defecto; no se añade un servicio nuevo de imágenes ni URLs arbitrarias. El formato puede cambiar antes del inicio si la configuración resultante y los cupos siguen siendo válidos. Un organizador/colaborador puede dejar de jugar conservando su función; un participante retirado puede reinscribirse antes del inicio si hay cupo. Expulsión/descalificación no se eluden reinscribiéndose. Transferencia solo a miembro activo participante o colaborador; revoca inmediatamente las facultades exclusivas del organizador anterior. Operaciones con efectos competitivos siguen pendientes.

Verificación de esta etapa: migración Up e idempotencia en BD aislada, health PostgreSQL/UTC y SMTP existentes **2/2 correctas**, build y ESLint de producción correctos. Baseline de preservación fuera de Git: 2499 archivos de PostgreSQL/almacenamiento persistentes, sin arrancarlos. La aceptación de negocio y la regresión completa se ejecutan al integrar la API.

Checkpoint de persistencia y dominio: `fa93f23` (`feat: persistir torneos y centralizar reglas de inscripcion`).

## API lista para consumidores

Todas las rutas tienen prefijo `/api/v1`; respuestas directas de torneo/miembro y páginas `{ items, page, limit, total }`. Código de ingreso de 32 caracteres base64url. `joinLink` es una ruta relativa del futuro cliente, no una operación HTTP de inscripción. Los estados/formatos internos se presentan en español en el Frontend posterior, sin calcular reglas allí.

| Operación                                             | Acceso y comportamiento                                                                                                     |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /tournaments`                               | Mis torneos paginados / crear borrador o abierto (201).                                                                     |
| `GET /tournaments/join/:code`                         | Vista de confirmación pública por código, sin inscripción.                                                                  |
| `GET /tournaments/spectate/:code`                     | Metadatos públicos de espectador; sin contenido competitivo ficticio.                                                       |
| `GET/PATCH /tournaments/:id`                          | Lectura de miembros; configuración solo organizador antes del inicio.                                                       |
| `GET /tournaments/:id/members`                        | Miembros paginados con identidad pública y capacidades separadas; sin correo.                                               |
| `POST /tournaments/:id/join`                          | `{ code }`; devuelve `outcome: joined` y miembro, o `spectator` sin crear inscripción si está lleno. Repetición no duplica. |
| `PUT /tournaments/:id/members/:memberId/collaborator` | `{ enabled }`; solo organizador, miembro activo.                                                                            |
| `POST /tournaments/:id/members/:memberId/removal`     | `{ reason, confirm: true }`; retiro propio o expulsión/descalificación por organizador.                                     |
| `POST /tournaments/:id/transfer`                      | `{ memberId, confirm: true }`; nuevo organizador integrante activo participante/colaborador.                                |
| `POST /tournaments/:id/cancel`                        | `{ confirm: true }`; solo organizador, borrador/abierto.                                                                    |
| `POST /tournaments/:id/start`                         | Reservada: propietario de abierto recibe 409 `COMPETITION_NOT_AVAILABLE`; ningún efecto competitivo.                        |

Las mutaciones reutilizan access Bearer, Origin, cookies y prueba CSRF ligados a sesión. GET privados requieren Bearer y Origin, GET públicos no requieren sesión. Autorización de recurso y sesión vuelven a verificarse dentro de la transacción; no basta ocultar botones. Todos los destinos de torneos, incluidos errores anteriores a enrutamiento, tienen `no-store`/`no-referrer`.

OpenAPI conserva las operaciones/componentes anteriores y añade 13 operaciones; `startTournament` figura `planned`, no como competición implementada. Dos generaciones consecutivas de los modelos Backend producen los mismos hashes. No se distribuyen aún archivos a Frontend/AdminWeb. Lint OpenAPI válido con seis advertencias explícitas: cinco ambigüedades sintácticas entre `/join/{code}` y `/{id}/...` (UUID/código y orden de rutas las distinguen en ejecución) y falta deliberada de 2xx en el inicio no disponible. No se inventa un éxito ni se desactivan reglas para ocultarlas.

## Pruebas y revisión

Se añaden 11 unitarias y 12 integraciones reales, con fixtures propias y limpieza en la misma transacción de FK diferida. Cubren campos/límites de tres formatos, borrador/apertura, inscripción explícita del organizador, privacidad, permisos, transferencia, retiro/reingreso, expulsión, cancelación, ausencia de inicio competitivo, carreras por último cupo y por reducción de capacidad, restricciones directas y rollback. La aserción del catálogo de tablas se amplía exactamente con las dos tablas nuevas, sin retirar restricciones ni aserciones anteriores.

Primera ejecución focal: 22/23. El fallo fue un supuesto incorrecto del nuevo fake: esperaba solo la lectura con lock, pero el servicio vuelve a leer tras obtenerlo para evitar un recuento obsoleto. Se exige ahora la secuencia exacta de seis pares `get:lock/get`, manteniendo el rechazo de cualquier escritura; el caso focal corregido pasa 1/1 sin cambios de producción. El primer check integrado se detuvo en el arnés de contrato: trataba `parameters` compartidos de OpenAPI como una operación sin ID/CSRF. Se recorren únicamente los verbos HTTP válidos, conservando el inventario exacto y todas las aserciones de seguridad. Los siete tests del contrato corregidos pasan 7/7. La regresión integrada final se registra abajo, separada de estos intentos.

Revisión de seguridad acotada a módulo nuevo, composición, migración y contrato: **0 hallazgos confirmados críticos/altos/medios/bajos**, sin garantía de ausencia global. Confianza alta en las fronteras examinadas: DTO strict, SQL parametrizado, permisos en servicios, sesión/CSRF heredados, identidad derivada del actor y no del body, código criptográfico, capacidad bajo lock, proyección sin PII, consultas públicas solo por capability y errores sanitizados. No hay entrada que seleccione destinatarios, URLs de carga externas, credenciales hardcodeadas ni transporte de notificaciones nuevo. No se modifican mecanismos de identidad, almacenamiento o notificaciones de fases cerradas.

Checkpoint API/contrato: `0a90e04` (`feat: exponer API y contrato de torneos de fase 4`). Incluye los catálogos de contrato/tablas previos ampliados, sin alterar las aserciones de identidad/notificaciones.

## Verificación final del Backend

| Control                                                   | Resultado efectivo                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`, Node 26.14.0/npm 12.2.3 y perfil aislado | Correcto; código de salida 0.                                                                                                               |
| Unitarias/HTTP/contrato/skills/configuración              | **83/83**, sin fallos, omitidas ni canceladas.                                                                                              |
| Integración real PostgreSQL, SMTP y SeaweedFS             | **93/93**, sin fallos, omitidas ni canceladas; 148,953 s.                                                                                   |
| TypeScript, ESLint, Prettier, build                       | Correctos, dentro del mismo check.                                                                                                          |
| Lint OpenAPI y modelos                                    | Contrato válido; seis advertencias descritas, generación determinista comprobada.                                                           |
| Auditoría completa incluidas devDependencies, umbral low  | **0 vulnerabilidades**.                                                                                                                     |
| Instalación limpia como CI                                | `npm ci --ignore-scripts` correcto en destino ignorado nuevo, lock idéntico, sharp/Argon2 cargan con Node 26.14.0; sin repetir suites allí. |
| Preservación de desarrollo                                | **2499/2499 archivos SHA-256 idénticos** antes/después, PostgreSQL y almacenamiento persistentes sin arrancar ni migrar.                    |
| Migraciones anteriores y otros repositorios               | Siete migraciones previas intactas; Frontend/AdminWeb sin cambios y árboles limpios.                                                        |

Las 23 pruebas nuevas forman parte de esas cifras finales, no se suman otra vez. La comprobación focal de infraestructura 2/2 y el caso corregido 1/1 son evidencias auxiliares, no incrementos del total. Los intentos previos fallidos se conservan en evidencias locales ignoradas. El check final corresponde al candidato corregido y no acredita CI remota ni Android/iOS/R2 real.

Evidencias privadas excluidas de Git: `.local/fase4-final-check.log` (intento previo), `.local/fase4-final-check-corrected.log` (check final), `.local/fase4-files-{before,after}.json` y `.local/fase4-ci-install/`. Nunca publicar manifiestos privados, credenciales ni datasets.

## Estado de entrega y siguiente autorización

Backend Fase 4 implementado y verificado localmente; contrato preparado para el bloque Frontend posterior. **Fase 4 no cerrada**. La nueva migración no se aplica al dataset persistente hasta seguir respaldo coherente y procedimiento de continuidad; no se inicia el servidor nuevo sobre un dataset no migrado como si estuviera listo para uso personal. Fase 3/RF-09, R2 de producción, motores posteriores y sus eventos permanecen pendientes. Sin eventos deportivos ficticios en la bandeja.

Solo commits locales en la rama de trabajo. Sin push, PR, fusiones, cambios de UI o inicio de Fases 5–7. Tras entregar el informe se detiene la ejecución y se espera al propietario.

## Actualización operativa autorizada — 01/12/2026

El propietario aprueba este Backend y autoriza el bloque Frontend condicionado al respaldo/operación. El [bloque B operativo](fase-4-bloque-b-operacion.md) acredita respaldo físico offline y restauración real, corrección final con cross-spawn oficial 7.1.2 sin adaptador local, auditorías cero y recuperación no destructiva de pruebas en nuevo clúster 5546 (93/93 integraciones). Se aplica únicamente la migración personal de torneos **7→8**, conservando todos los datos anteriores; API3004 y servicios quedan activos para el coordinador. Las condiciones pendientes de migración/apagado de los apartados anteriores describen el estado histórico al 30/11, no el vigente. [Continuidad y perfiles actuales](continuidad-datos-desarrollo.md). Sin cierre de Fase 4 ni ampliación competitiva.
