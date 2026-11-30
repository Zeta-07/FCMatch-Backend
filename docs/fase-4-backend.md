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
