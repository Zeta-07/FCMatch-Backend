# DERCAS – Plataforma web y móvil para la gestión y organización de torneos de FC Mobile

> Enmienda autorizada por el propietario — 02/12/2026, Backend antes de publicar Fase 5:
> nuevas cargas y sustituciones de reporte requieren **exactamente una** imagen PNG/JPEG/WebP estática.
> Las lecturas históricas conservan hasta dos evidencias y sus formatos originales.
> Nuevos avatares y evidencias se almacenan únicamente como WebP optimizado;
> avatar cuadrado <=512 px (calidad 80), evidencia completa <=1920 px (calidad 90), sin ampliar.
> Recorte de avatar opcional validado en backend; el editor de cliente se incorporó posteriormente en la adaptación aprobada.
> Esta enmienda sustituye exclusivamente la cantidad y formatos de carga de §6.3;
> no cambia permisos, auditoría, disputas, plazos ni retención. Especificación y
> transición de clientes: `FCMatch-Backend/docs/imagenes-webp-fase-5.md` (ruta desde el workspace).
> R4 (14/12/2026) sincroniza esta enmienda y las decisiones A1–A4 en los tres repositorios y Contexto.
>
> Enmienda Fase 3 autorizada por el propietario — 20/12/2026 (Etapa 0, antes de implementar):
> unifica en Fase 3 **RF-08** (amistades, solicitudes y perfiles públicos con relación), **RF-09** (invitaciones personales a torneos), **bloqueo y desbloqueo bilateral de usuarios** (`RF-08B`, retirado de §1.3) y **recepción segura de denuncias de seguridad** (`RF-08C`, módulo `safety` separado de `matches`, con gestión administrativa diferida a Fase 10). Fija la navegación definitiva de Web y móvil en cuatro destinos (**Torneos · Amigos · Avisos · Perfil**), integrando `Buscar` en `Amigos` y `Ajustes` en `Perfil`, y eliminando la campana separada en Web. Confirma las cinco categorías definitivas de denuncia del prototipo aprobado (`prototipo-fase-3/`), límites configurables de denuncias (`10/hora`, `30/día`, duplicados sin consumo de cuota) y persistencia en Fase 3 de metadatos, `content_version` y snapshots textuales sin copias adicionales de imágenes en R2 ni TTL todavía. No altera las reglas deportivas existentes ni habilita usuarios reales sin moderación operativa, vía alternativa urgente, política de retención, términos y privacidad.

Documento de Especificación de Requisitos, Condiciones y Alcance del Sistema. Versión 1.1 – 04/11/2026 (incorpora la WebAdmin, la Web Cliente como aplicación propia y los estándares de interfaz e identidad visual). Fuentes: «registro\_acuerdos\_proyecto\_fc\_mobile.md» y «Arquitectura y decisiones técnicas confirmadas». Este documento es la referencia para elaborar el AGENTS.md.

## 1. Introducción

### 1.1 Propósito y problema

La plataforma permite crear, organizar, administrar y consultar torneos de FC Mobile. Sustituye la organización manual por grupos de WhatsApp, capturas y registros dispersos, que dificulta el seguimiento de participantes, partidos, resultados y clasificaciones. La Web Cliente, la aplicación móvil y la WebAdmin comparten backend, API y datos.

### 1.2 Alcance de la versión 1

- Solo FC Mobile. Resultados registrados manualmente con capturas como evidencia.
- Tres formatos: Liga, Eliminación directa pura y Grupos + eliminación directa.
- Cuentas, perfiles públicos, amigos, invitaciones personales, bloqueo y desbloqueo de usuarios, recepción segura de denuncias de seguridad (gestión administrativa en Fase 10), notificaciones internas y estadísticas.
- Administración y gestión del sistema mediante la **WebAdmin**, de uso exclusivo del propietario de la plataforma (funciones concretas por definir; incluirá la gestión de denuncias en Fase 10).
- Restricción operativa: no se admitirán usuarios reales hasta disponer de moderación operativa, vía alternativa para situaciones graves, política de retención de contenido denunciado, términos de uso y política de privacidad.

### 1.3 Fuera de alcance

Otros videojuegos, campeonatos de fútbol real, reservas de canchas, pagos o premios, integración automática con FC Mobile, rangos de FC Mobile, notificaciones por correo o push de torneo, fechas y horarios por partido, catálogo público de torneos, contraevidencia en disputas, chat/mensajería libre entre usuarios y sanciones automáticas por denuncias.

### 1.4 Glosario

- **Moderador:** organizador o colaborador.
- **Administrador de plataforma:** propietario del sistema; rol global que opera solo desde la WebAdmin.
- **Web Cliente:** aplicación web para los usuarios finales. No es la WebAdmin.
- **WebAdmin:** panel de administración y gestión del sistema (`FCMatch-AdminWeb`).
- **Bye:** pase directo en eliminatorias; no es un retiro.
- **W.O.:** avance por retiro o descalificación del rival.
- **Serie:** cruce eliminatorio a ida y vuelta.
- **Jornada:** conjunto de partidos de una ronda de la fase regular.

## 2. Arquitectura y tecnología (decisiones confirmadas)

- **Cliente-servidor** con tres clientes (Web Cliente, WebAdmin y app móvil) y **una única API REST compartida** que centraliza lógica de negocio, autenticación, validaciones y datos. Prohibido crear backends separados.
- **Backend Modular + Capas** (sustituye la mención previa a «Clean Architecture»). Módulos: `users`, `tournaments`, `matches`, `friends`, `notifications`, `statistics` y `safety` (coordinación de bloqueos y recepción segura de denuncias, separado de `matches`). Cada módulo: Controladores (HTTP) → Servicios (lógica y reglas) → Repositorios (acceso a BD). Los controladores no acceden a la BD; los repositorios no contienen reglas de negocio. Sin dependencias circulares entre módulos.

| Componente | Tecnología |
| --- | --- |
| Web Cliente | Angular + Ionic |
| WebAdmin | Angular + Ionic |
| Móvil | Angular + Ionic + Capacitor (componentes nativos de Ionic) |
| Lenguaje frontend | TypeScript |
| Backend | Node.js + Express |
| Base de datos | PostgreSQL |
| Evidencias | Cloudflare R2 |
| Autenticación | JWT |
| Herramientas | VS Code, Git/GitHub, Thunder Client |

Todos los cálculos de torneo (calendarios, tablas, cuadros, desempates) se hacen en el backend; los clientes solo presentan.

### 2.1 Interfaz e identidad visual (estándar de desarrollo)

- **Web Cliente, WebAdmin y app móvil:** Angular + Ionic, priorizando los componentes nativos de Ionic. Comparten un sistema de diseño con componentes reutilizables, estilos responsivos y temas oscuro y claro, manteniendo sus propias rutas, navegación y responsabilidades.
- **Capacitor:** se utiliza para las funciones y compilaciones móviles.
- Todas las aplicaciones mantienen los colores corporativos y la identidad visual definidos para el proyecto, para garantizar consistencia en el diseño y la experiencia de usuario en todas las plataformas.
- Logos oficiales por tema: `Logo.png` en claro y `Logo-modo-oscuro.png` en oscuro, incluidos favicons. PNG originales intactos, completos y proporcionales, sin transformar ni referenciar rutas absolutas en producto.
- Arena Elite aprobado: fondo oscuro `#18212D`, superficie `#253141`, elevada `#2C3A4D`, texto `#F1F5F9`; verde `#00FF87`. En claro: fondo `#F3F4F6`, superficie `#FFFFFF`, texto `#111827`, verde `#059669` y acción accesible `#047857`. Manrope Variable para interfaz y Barlow Condensed para titulares/cifras deportivos, fuentes locales. `themes.scss` idéntico en los tres clientes es el único lugar de literales de color en producto; `DESIGN.md` describe el sistema compartido. Oscuro predeterminado, `data-theme="dark|light"`, preferencia persistente aplicada antes del render.
- La Web Cliente y la app móvil conviven en el repositorio del frontend, en carpetas separadas (`web/` y `mobile/`), como aplicaciones independientes.

## 3. Roles y permisos

| Acción | Organizador | Colaborador | Participante | Espectador |
| --- | --- | --- | --- | --- |
| Configurar, iniciar y cancelar torneo | Sí | No | No | No |
| Asignar o retirar colaboradores | Sí | No | No | No |
| Revisar y modificar grupos y siembra antes de iniciar | Sí | No | No | No |
| Expulsar, descalificar, gestionar retiros | Sí | Apoyo | Solicita su retiro | No |
| Registrar resultado directamente | Sí | Sí | No | No |
| Revisar evidencias y resolver disputas | Sí | Sí | No | No |
| Reportar, confirmar o disputar partidos propios | Si participa | Si participa | Sí | No |
| Ver evidencias | Todas | Todas | Solo las de sus partidos | No |
| Ver tablas, llaves, resultados confirmados | Sí | Sí | Sí | Sí (con enlace) |

- Los permisos son **por torneo**; se verifican en el backend en cada operación.
- Precisión A1 autorizada 05/12/2026: se persisten el estado y las transiciones de participación independientemente del rol administrativo. Un organizador o colaborador que se retira voluntariamente sigue administrando, pero no es jugador activo ni ocupa cupo; se identifica como retirado incluso sin partidos asignados. Nuevas asignaciones de colaboradores solo a jugadores activos. El retiro posterior no revoca el permiso ni borra membresías históricas; colaboradores existentes no se revocan automáticamente. `unknown` legado no se interpreta como retiro.
- Un moderador también puede participar. Si reporta su partido no puede confirmarlo (lo confirma su rival). En disputas de un partido donde juega un moderador, decide otro moderador.
- Si los dos jugadores son los únicos moderadores, el organizador designa a un **tercero de confianza temporal**, con permiso exclusivo de ver evidencias y resolver esa disputa.
- Los colaboradores comparten un único perfil operativo y no pueden cambiar estructura o reglas, gestionar colaboradores, ni cancelar o eliminar el torneo.
- **Administrador de plataforma:** rol global (no por torneo) que opera solo desde la WebAdmin y se orienta a la administración y gestión del sistema. Sus funciones y permisos concretos están pendientes de definir; se verifican en el backend en cada operación.

## 4. Requisitos funcionales

### 4.1 Cuentas y perfiles (módulo `users`)

- **RF-01** Registro e inicio de sesión con correo y contraseña; la cuenta es obligatoria para participar.
- **RF-02** Verificación del correo en el registro; recuperación de contraseña por correo.
- **RF-03** Perfil: nombre de usuario obligatorio, único y editable si está disponible; ID de usuario único autogenerado; nombre de liga opcional; foto opcional (JPG, JPEG, PNG, WebP, máx. 5 MB). El correo es privado y nunca se muestra.
- **RF-04** Búsqueda de usuarios por nombre de usuario; el perfil público muestra usuario, liga, foto, estadísticas generales e historial.
- **RF-05** Cambio de correo con verificación de la nueva dirección antes de aplicarlo.
- **RF-06** Cierre de sesión en el dispositivo actual y en todos los dispositivos (invalida refresh tokens).
- **RF-07** Eliminación de cuenta con confirmación por contraseña y correo, espera de 7 días y posibilidad de cancelar iniciando sesión. Un participante puede eliminar su cuenta con partidos pendientes (se aplica retiro). Un organizador debe transferir antes sus torneos activos. Al ejecutarse se eliminan los datos personales y se conservan los resultados necesarios, mostrando «Usuario eliminado».

### 4.2 Amigos, invitaciones y seguridad social (módulos `friends`, `tournaments` y `safety`)

- **RF-08** Enviar, aceptar o rechazar solicitudes de amistad; cancelar solicitudes enviadas pendientes. La amistad existe únicamente después de aceptar. Las solicitudes cruzadas no se autoaceptan (se muestra la recibida para responder). Lista privada **«Mis amigos»** del propietario y eliminación de amistad (desamistad no invalida invitaciones previas ni altera participación, roles o resultados). Sin caducidad temporal; protección antiabuso configurable en Backend (`10/hora`, `40/día`, máximo `100` enviadas pendientes, espera de `24 h` tras rechazo y `10 min` tras cancelación propia).
- **RF-09** Solo el **organizador actual** invita amigos a un torneo abierto con cupo y revoca invitaciones pendientes (no los colaboradores). El invitado acepta o rechaza; abrir o actualizar nunca reserva cupo ni acepta automáticamente. Sin cupo, la invitación permanece pendiente y reintentable mientras el torneo siga abierto y se impiden nuevas invitaciones. Unirse por código o enlace no acepta automáticamente invitaciones ni genera aviso de aceptación; si un invitado ya inscrito acepta manualmente una invitación pendiente, no duplica membresía y notifica una sola vez al organizador actual. La transferencia conserva invitaciones pendientes, valida bloqueos contra organizador original y actual, y notifica la aceptación únicamente al organizador actual. Al cerrarse inscripciones, cancelarse o finalizarse el torneo, las invitaciones pendientes se invalidan sin nuevos avisos sociales. Antiabuso configurable en Backend: `20/hora` y `80/día` por organizador, y `24 h` de espera tras rechazo o revocación.
- **RF-08B (Bloqueo y desbloqueo de usuarios)** Gestión privada en **Perfil → Ajustes → Usuarios bloqueados**. Registro direccional con efectos bilaterales: elimina la amistad, invalida solicitudes e invitaciones personales pendientes entre ambas cuentas (incluyendo transferencias frente a organizador original y actual), impide nuevas en ambos sentidos y no notifica al bloqueado. Excluye bilateralmente en búsquedas y restringe el perfil ajeno con estado neutro («Este perfil no está disponible») sin revelar quién bloqueó. El Backend proyecta avatar genérico sin entregar URL firmada de imagen oculta. Conserva intactos nombres, roles, participación, resultados, clasificaciones, cuadros y evidencias deportivas autorizadas. Desbloquear retira solo el bloqueo propio y no restaura relaciones previas. Sin sistema independiente de ocultación individual de contenido.
- **RF-08C (Denuncias de seguridad)** Terminología estricta: **Denunciar** (seguridad), **Reportar resultado** (marcador deportivo) y **Disputar** (desacuerdo sobre resultado). Objetos denunciables según permisos verificados en Backend: usuario/perfil/avatar, nombre o descripción de torneo y evidencia deportiva autorizada. Catálogo definitivo de cinco categorías: `Acoso, discriminación o amenazas`; `Contenido sexual o riesgo para menores`; `Suplantación o vulneración de privacidad`; `Contenido violento u ofensivo`; `Spam u otros motivos`. Detalle adicional opcional (máx. 500 caracteres), sin adjuntos adicionales, sin sanciones automáticas ni pantalla pública de seguimiento; la identidad del denunciante se protege frente al denunciado y frente a organizadores. Deduplicación por `denunciante + objeto + content_version`. Frecuencia configurable en Backend: `10/hora` y `30/día` por cuenta autenticada; los duplicados devuelven conflicto sin consumir cuota. En Fase 3 se persisten metadatos inmutables, `content_version` y snapshots textuales en PostgreSQL **sin copias adicionales de imágenes en R2 ni TTL todavía** (sin alterar el borrado ordinario de imágenes; limitación asumida: las imágenes eliminadas por el ciclo ordinario no serán recuperables hasta definir la política de retención). Antes de habilitar usuarios reales o moderación real son obligatorios: política y plazos de retención, vía alternativa para situaciones graves/urgentes, moderación operativa, términos de uso y política de privacidad. La gestión administrativa de denuncias corresponde a Fase 10.

### 4.3 Torneos (módulo `tournaments`)

- **RF-10** Crear torneo con: nombre (obligatorio), descripción (opcional), imagen/insignia (genérica por defecto), formato, cantidad de participantes dentro del rango del formato y modalidad de avance (Ritmo Libre o Por Jornadas; solo Liga y Grupos). La fecha de inicio informativa permanece en contrato/datos históricos, pero se retiró únicamente del formulario aprobado: los clientes no envían `startDate`. No se elimina del Backend ni condiciona el inicio. No hay más configuración competitiva.
- **RF-11** Cada torneo tiene enlace de invitación y código único. Al abrirlo se muestra confirmación para unirse; si hay cupo queda inscrito. Al completarse el cupo se bloquean inscripciones y quien tenga el enlace entra como espectador.
- **RF-12** El organizador gestiona participantes (lista, expulsión, retiro, descalificación) y colaboradores, y revisa grupos y siembra antes de iniciar.
- **RF-13** El organizador puede iniciar en cualquier momento si se cumple el mínimo del formato; la fecha configurada es informativa y no lo impide. No se puede iniciar fuera del rango.
- **RF-14** Cancelación por el organizador, incluso iniciado el torneo, con advertencia y confirmación.
- **RF-15** Finalización automática al completarse todos los partidos; se declara campeón sin aprobación manual.
- **RF-16** Resumen final (campeón, subcampeón, clasificación, estadísticas, reconocimientos, resultados destacados y cuadro en formatos eliminatorios) que cualquier integrante puede compartir.
- **RF-17** Vista general única del torneo, estilo liga deportiva, con filtros por participante, jornada/fase, estado y otros. No hay secciones «Mis partidos» ni «Historial».

### 4.4 Partidos y resultados (módulo `matches`)

Ver sección 6.

### 4.5 Notificaciones (módulo `notifications`)

- **RF-18** Solo dentro de la plataforma: acceso unificado **Avisos** con contador de no leídas (integrado en la navegación Web sin campana separada y en la pestaña Avisos en móvil), historial, marcar una o todas como leídas, eliminar las leídas sin alterar solicitudes, invitaciones ni otros recursos subyacentes, y apertura del recurso autorizado al pulsar.
- **RF-19** Destinatarios: nuevo partido → sus dos participantes; resultado reportado → el rival y los moderadores; confirmación o disputa → participantes implicados y moderadores que deban intervenir; nueva jornada o fase → participantes afectados; recepción de solicitud de amistad o invitación a torneo → destinatario; aceptación de solicitud de amistad → emisor original; aceptación de invitación a torneo → únicamente el organizador actual. No se generan avisos en rechazos, cancelaciones, revocaciones, eliminación de amistades ni bloqueos. Los avisos históricos se conservan sin acciones inválidas.
- **RF-20** Nadie recibe información privada de disputas ajenas. Se evita saturar a moderadores con avisos de generación de partidos (un aviso agrupado por inicio de fase).

**Precisión R1 autorizada — 12/12/2026:** una retirada voluntaria ejecutada por el propio jugador no genera una notificación para ese mismo actor. Conserva la auditoría y todos los avisos a los demás destinatarios afectados según A2; expulsiones y descalificaciones mantienen sus destinatarios. Los avisos históricos no se borran. La consulta de un aviso identifica su evento auditado exacto y al destinatario autenticado: solo el afectado y la organización actualmente autorizada pueden consultar una explicación privada; un rival recibe únicamente el contexto no privado. No se exige explicación para retirarse. El diálogo distingue las categorías, omite explicación y nota de privacidad cuando no hay texto autorizado y ofrece «Ver torneo» sin alterar roles ni navegación.

### 4.6 Estadísticas (módulo `statistics`)

- **RF-21** Por torneo: máximo goleador, mejor defensa (menos goles recibidos), campeón, subcampeón. Sin métricas adicionales.
- **RF-22** En el perfil: torneos disputados y ganados, partidos jugados, ganados, empatados y perdidos, porcentaje de victorias, goles marcados y recibidos, diferencia de goles.
- **RF-23** Solo los torneos **Finalizados** cuentan en las estadísticas de torneos; los cancelados no. Los partidos confirmados de quien se retira conservan su aporte a sus estadísticas personales, aunque no cuenten para la tabla.

## 5. Reglas de los formatos de torneo

### 5.1 Liga (8–20 participantes)

- Fase regular: tabla única, todos contra todos, una vez por pareja, repartida en jornadas (método del círculo; con número impar descansa uno por jornada).
- Clasifican 4 (8–12 participantes) u 8 (13–20).
- Eliminatorias: semifinales y final (4) o cuartos, semifinales y final (8), todas a ida y vuelta.
- Emparejamiento: 1.º vs último, 2.º vs penúltimo, etc.

#### Ampliación aprobada por el propietario — 04/12/2026 (Fase 6 Backend)

- Las 4 u 8 plazas se fijan según los participantes al iniciar la Liga y no se recalculan por retiros o descalificaciones. Los retirados y descalificados no clasifican.
- Con menos elegibles que plazas se conservan las plazas y se asignan pases directos a los mejores clasificados utilizando el motor eliminatorio compartido. Excepción: con dos elegibles se disputa directamente la final a ida y vuelta; con uno se declara campeón sin generar partidos ni resultados; con ninguno se finaliza sin campeón, registrando el motivo.
- Se conservan todos los resultados confirmados, el historial y la auditoría.
- En el criterio de enfrentamientos directos, tres o más empatados se ordenan mediante minitabla de puntos, diferencia de goles y goles a favor. Si queda un empate parcial, se recalcula solo entre quienes continúan empatados. Si el subconjunto no se reduce, no se repite indefinidamente: se usa el sorteo determinista persistido y auditable cuando los criterios deportivos no resuelven el empate. Se mantiene el orden general de criterios de la sección 5.4.

Ampliación Backend aprobada, sincronizada documentalmente en R4; no modifica resultados ni auditorías históricas.

### 5.2 Eliminación directa pura (8–64)

- Cuadro de eliminación directa; si no es potencia de dos se asignan *byes* automáticamente a las mejores siembras.
- El organizador define la siembra (orden manual o aleatoria; aleatoria por defecto).
- Todas las rondas, incluida la final, a ida y vuelta. Quien tiene *bye* avanza sin jugar.

### 5.3 Grupos + eliminación directa (8–32)

- Reparto aleatorio en grupos de 3 o 4, con diferencia de tamaño mínima (nunca grupos menores de 3). El organizador puede modificarlos antes de iniciar.
- Todos contra todos dentro del grupo; clasifican los 2 primeros de cada grupo.
- Los clasificados se ordenan por los criterios aprobados de grupo y normalización entre grupos. Al cerrar todos los grupos se congela la clasificación y se genera el cuadro automáticamente (A4), sin validación manual del organizador.
- Si no se completa un cuadro de 4, 8 o 16, se asignan *byes*.
- Primera ronda: primeros contra segundos de otros grupos, evitando choques del mismo grupo cuando sea matemáticamente posible.
- Eliminatorias a ida y vuelta, incluida la final.

#### Ampliación aprobada por el propietario — 04/12/2026 (Fase 7 Backend)

- Se utiliza el menor número de grupos compatible con tamaños 3–4: para 8–32 inscritos, `ceil(inscritos / 4)`, con diferencia máxima de un participante. Clasifican hasta dos elegibles por grupo; no se trasladan plazas de un grupo a otro.
- Dentro de cada grupo se conservan los puntos y criterios de tabla originales y la minitabla/sorteo aprobados en Fase 6. Para comparar clasificados entre grupos, se usan puntos por partido computable, diferencia de goles por partido computable y goles a favor por partido computable, en ese orden. No se cuentan los partidos excluidos por retiro. Las comparaciones son racionales exactas, sin redondeos; con cero partidos computables los tres valores son cero, sin inventar encuentros.
- Los primeros tienen prioridad para los pases directos; dentro de cada puesto se aplican los criterios normalizados y luego el sorteo persistido. La asignación a la primera ronda evita el mismo grupo cuando sea posible y prefiere puestos opuestos; admite cruces entre puestos iguales cuando no puedan cumplirse todas las preferencias. El resultado es determinista y se audita al generar el cuadro automáticamente (A4).
- Al terminar todos los grupos se congelan tablas y clasificados. A4 sustituye la validación manual aprobada anteriormente por generación automática y atómica del cuadro. Un retiro o descalificación posterior no promueve terceros ni recalcula la tabla cerrada; con cuadro generado aplica W.O.
- Se conserva el tamaño de cuadro previsto al iniciar según los dos clasificados por grupo (4, 8 o 16), con pases directos por vacantes. Con dos elegibles se disputa la final automáticamente; con uno se declara campeón sin partidos eliminatorios y con ninguno se finaliza sin campeón, registrando el motivo. No se generan cuadros inexistentes.
- Resultados confirmados, historia y auditoría permanecen inmutables. Los retiros durante eliminatorias se resuelven por W.O. como en Fases 5–6.

Ampliación Backend aprobada, sincronizada documentalmente en R4; A4 sustituye exclusivamente la aprobación manual posterior a los grupos.

### 5.4 Reglas comunes

- **Serie a ida y vuelta:** gana quien tenga mayor marcador global (suma de goles de ambos partidos, sin regla de gol de visitante). Si empatan se juega **un partido adicional** que no admite empate; si fuese empate se repite hasta haber ganador.
- **Tabla de la fase regular:** victoria 3 puntos, empate 1, derrota 0. Desempate: puntos, diferencia de goles, goles a favor, resultado entre los empatados y, como último recurso, sorteo determinista registrado.
- *Byes* no son retiros.

### 5.5 Modalidades de avance (Liga y Grupos, fase regular)

- **Ritmo Libre:** se genera toda la programación al iniciar; el siguiente partido de un participante se habilita cuando su partido anterior está confirmado, sin depender de otros jugadores.
- **Por Jornadas:** la jornada siguiente se habilita solo cuando todos los partidos de la actual están disputados, reportados y confirmados.
- **Eliminatorias (todos los formatos):** una ronda se habilita cuando se resolvieron los cruces que la alimentan; en cada serie, la vuelta se habilita al confirmar la ida y el partido adicional al confirmar ambos y persistir el empate.
- No hay fechas, horarios ni plazo máximo por partido: un partido permanece pendiente hasta ser jugado, reportado y confirmado.

### 5.6 Estados del torneo

**Borrador** (configuración parcial o completa sin publicar) → **Abierto** (inscripciones) → **En curso** (al iniciar) → **Finalizado** (automático). **Cancelado** lo establece solo el organizador.

Precisión A3 autorizada 05/12/2026: el organizador puede guardar con `publication=draft` y publicar explícitamente con `publication=open`, conservando la configuración válida necesaria para publicar e iniciar. La intención de publicación es una operación de ciclo de vida, no otra regla configurable de competición. En modo explícito, completar o editar un borrador no abre inscripciones. Por compatibilidad, clientes que nunca envían este campo mantienen la apertura automática anterior al completar sus borradores legados. Una vez adoptado el modo explícito, se persiste y no se vuelve implícitamente al legado; un torneo abierto no vuelve a borrador. Sin inscripción, vista pública o inicio de borradores, ni relajación del mínimo para iniciar. Publicar no inicia la competición. `MATCH_BLOCKED` distingue el rechazo de operaciones autorizadas sobre un partido bloqueado sin cambiar permisos ni impedir consultas autorizadas.

### 5.7 Retiro, expulsión y descalificación

- Precisión A2 autorizada 05/12/2026: toda baja exitosa en Abierto o En curso registra auditoría de torneo con responsable, afectado, categoría, explicación cuando corresponda, fecha y consecuencias reales. Expulsar (`expelled`) requiere explicación de 1–500 caracteres tras recortar espacios y confirmación explícita; retiro y descalificación conservan sus reglas y admiten explicación opcional. Se notifica dentro de la misma transacción al afectado y a rivales activos directamente afectados, sin motivos ni datos privados en el aviso, con la excepción R1 de no avisar al propio actor de su retiro voluntario (§4.5). Se preservan resultados confirmados, auditorías por partido e historial de participación A1. No se habilitan bajas en Borrador, Finalizado ni Cancelado.

- **Liga y fase de grupos:** los partidos jugados permanecen en el historial; sus resultados y puntos dejan de contar para la tabla; los pendientes se cancelan y desaparecen del calendario; no se crean marcadores ni puntos ficticios.
- **Eliminatorias:** el rival avanza por W.O.; los partidos jugados conservan su resultado real; no se inventan marcadores.
- Si el retiro ocurre durante las eliminatorias de cualquier formato, se aplica la regla de W.O.

## 6. Partidos, evidencias y disputas

### 6.1 Generación

Al iniciar el torneo se generan automáticamente todas las jornadas y partidos de la fase regular (Grupos: calendario de cada grupo). El cuadro eliminatorio se genera al iniciar (eliminación directa) o al completarse la fase regular (Liga/Grupos), sin aprobación manual (A4).

Precisión A4 autorizada 06/12/2026: el último resultado o baja que complete todos los grupos confirma/cancela los pendientes según las reglas vigentes, congela clasificación y genera eliminatorias en una misma transacción con auditoría de sistema y notificaciones deduplicadas. La recuperación periódica `groups_advancement` procesa torneos anteriores en `awaiting_validation` bajo lock del torneo y revalida fase completa, formato, estado y elegibilidad; no reconstruye tablas congeladas ni promueve terceros. Cancelados/finalizados no se reactivan. El endpoint antiguo de validación queda obsoleto e idempotente por compatibilidad, no es requisito ni aprobación. Migración de estructura exclusivamente; no se ejecuta lógica competitiva sobre personal/demo al migrar.

### 6.2 Estados del partido

`bloqueado` → `pendiente` → `reportado` → `confirmado`; ramas `en_disputa` (desde reportado), `cancelado` (retiro) y `wo`. Un partido `confirmado` es inmutable.

### 6.3 Reporte

- Cualquiera de los dos participantes puede reportar marcador con **exactamente una imagen obligatoria** (JPG/JPEG, PNG o WebP estática; sin video), también al editar. Los reportes históricos conservan sus dos evidencias si las tenían. Las nuevas imágenes se almacenan optimizadas como WebP según la enmienda del 02/12/2026.
- Las evidencias son visibles solo para los dos participantes y los moderadores autorizados; nunca para espectadores ni otros participantes.
- El rival recibe notificación y puede **confirmar** o **disputar** (indicando un motivo breve).
- Si no actúa en **24 horas** desde el reporte, el resultado se confirma automáticamente.
- Quien reportó puede editar mientras el rival no haya actuado; la edición actualiza la notificación y reinicia el plazo de 24 horas.
- Moderadores pueden registrar o corregir un resultado directamente (sin evidencia obligatoria) mientras el partido no esté confirmado; un registro directo queda confirmado de inmediato.

### 6.4 Disputa

Un moderador distinto de los jugadores revisa las evidencias y decide el marcador final, que queda confirmado y bloqueado. Si ambos jugadores son los únicos moderadores se aplica el tercero temporal (sección 3).

### 6.5 Confirmación y bloqueo

Un resultado confirmado queda bloqueado de forma permanente; ni organizador ni colaboradores pueden modificarlo.

### 6.6 Auditoría

Toda acción sobre resultados (reporte, edición, confirmación, disputa, resolución, cambio administrativo) registra quién, qué y cuándo. La auditoría se conserva aunque se eliminen las imágenes.

### 6.7 Evidencias en Cloudflare R2

- Bucket **privado**; el acceso se da mediante URL firmadas de corta duración, emitidas tras verificar permisos en el backend.
- Se validan tipo MIME real, tamaño y cantidad en el backend; los nombres de objeto son aleatorios.
- Se conservan mientras el torneo esté En curso o Cancelado y se eliminan automáticamente al pasar a **Finalizado**.

## 7. Seguridad y autenticación

La autenticación y autorización viven en el backend y las comparten la Web Cliente, la WebAdmin y la app móvil.

- **Contraseñas:** nunca en texto plano; hash con **Argon2id** y parámetros adecuados.
- **JWT:** access token de vida corta más **refresh tokens** con rotación, almacenados solo como hash en BD y vinculados a una sesión/dispositivo. Reutilización de un refresh token revocado invalida la familia de sesión.
- **Almacenamiento de tokens:** web con cookie HttpOnly + Secure + SameSite para el refresh token y access token en memoria; móvil en almacenamiento seguro del dispositivo (Capacitor). Nunca en logs, mensajes de error ni localStorage.
- **Fuerza bruta:** límite de intentos fallidos con bloqueo temporal gestionado de forma segura, sin revelar si el correo existe.
- **Rate limiting** en login, registro y recuperación de contraseña, y límites generales en la API.
- **Validación y sanitización** de todas las entradas con esquemas (p. ej. Zod/Joi); consultas parametrizadas.
- **Autorización por rol** en cada operación protegida (propietario, colaborador, participante, espectador) comprobada en el backend.
- **HTTPS** obligatorio en entornos desplegados, cabeceras de seguridad (helmet) y CORS restringido a los orígenes propios.
- **Recuperación de contraseña y verificación/cambio de correo:** enlaces o códigos temporales de un solo uso, guardados como hash, con expiración y protección contra reutilización. Cambiar la contraseña revoca las sesiones.
- **Eliminación de cuenta:** flujo de 7 días descrito en RF-07.
- Secretos solo por variables de entorno; nunca en el repositorio.

## 8. Requisitos no funcionales

Se documentan como objetivos razonables, sin restricciones arbitrarias.

- **Rendimiento:** las consultas frecuentes (vista general, tablas, cuadro) responden con fluidez; listados paginados y con índices.
- **Compatibilidad:** web en navegadores modernos actuales y diseño responsivo; móvil en Android e iOS mediante Capacitor.
- **Disponibilidad:** operación continua razonable; las tareas programadas son idempotentes para tolerar reinicios.
- **Usabilidad:** vista de torneo clara, acciones disponibles solo cuando proceden, mensajes de error comprensibles en español.
- **Mantenibilidad:** módulos desacoplados, código en TypeScript, validaciones centralizadas y pruebas unitarias de las reglas de negocio críticas.
- **Integridad:** operaciones multi-tabla en transacciones (generación de calendario, confirmación, retiro).
- **Concurrencia:** confirmaciones y resoluciones protegidas contra doble ejecución (bloqueo optimista o restricciones de BD).
- **Idioma:** interfaz en español; fechas almacenadas en UTC y mostradas en la zona del usuario.
- **Privacidad:** correo y evidencias nunca públicos; datos personales eliminados al borrar la cuenta.

## 9. Diseño técnico propuesto

Elaborado aplicando buenas prácticas; el agente puede ajustarlo sin contradecir las secciones 2 a 8.

### 9.1 Modelo de datos (PostgreSQL)

Identificadores UUID, marcas `created_at/updated_at` en UTC, claves foráneas con restricciones e índices en columnas de consulta.

| Tabla | Contenido clave |
| --- | --- |
| `users` | id, public\_id único, username único (insensible a mayúsculas), email único, password\_hash, league\_name, avatar\_key, email\_verified\_at, deletion\_requested\_at |
| `sessions` | id, user\_id, refresh\_token\_hash, family\_id, device, expires\_at, revoked\_at |
| `action_tokens` | user\_id, tipo (verificar correo, recuperar contraseña, cambio de correo), token\_hash, new\_email, expires\_at, used\_at |
| `login_attempts` | clave (correo/IP), intentos, locked\_until |
| `friend_requests` | sender\_id, recipient\_id, pareja canónica, estado (pending/accepted/rejected/cancelled/invalidated), motivo de invalidación, fechas; índice único parcial por pareja en `pending` |
| `friendships` | pareja canónica (user\_low\_id, user\_high\_id), origin\_request\_id, estado (active/removed), removed\_by, fechas; índice único parcial por pareja en `active` |
| `user_blocks` | blocker\_id, blocked\_id (direccional, único por par, efectos bilaterales) |
| `tournaments` | nombre, descripción, formato, max\_participants, advance\_mode, start\_date, estado, publication\_mode, organizer\_id, invite\_code único |
| `tournament_members` | tournament\_id, user\_id, rol (participante/colaborador), estado (activo/retirado/expulsado/descalificado), participation\_status, seed; único (torneo, usuario) |
| `tournament_invitations` | tournament\_id, inviter\_user\_id, invitee\_user\_id, estado (pending/accepted/rejected/revoked/invalidated), motivo de invalidación, fechas; único parcial en `pending` |
| `safety_reports` | reporter\_user\_id, reported\_user\_id, target\_type, target\_id, content\_version, category (5 categorías aprobadas), detail (<=500), context\_snapshot textual, status; único `(reporter_user_id, target_type, target_id, content_version)` |
| `stages`, `groups`, `group_members`, `rounds` | fases (regular/eliminatoria), grupos, jornadas y rondas |
| `ties` | serie ida/vuelta: participantes, ganador, estado |
| `matches` | stage/round/group, tie\_id, leg (ida/vuelta/extra), home\_id, away\_id, estado, marcador confirmado, confirmed\_at |
| `match_reports` | match\_id, reportado por, marcador, estado, auto\_confirm\_at |
| `evidence_files` | report\_id, r2\_key, tipo, tamaño, deleted\_at |
| `disputes` | match\_id, abierta por, motivo, resuelta por, resolución |
| `audit_log` | entidad, acción, actor, datos previos/nuevos, fecha |
| `notifications` | user\_id, tipo, referencia, leída, fecha |
| `moderation_delegations` | disputa, tercero designado, vigencia |

Restricciones destacadas: marcador no negativo, un partido por emparejamiento y vuelta, un solo reporte activo por partido, ningún usuario inscrito dos veces, nunca más participantes que `max_participants`, y partido `confirmado` inmutable (reforzado en servicio y con trigger). Las estadísticas se calculan sobre partidos confirmados de torneos finalizados.

### 9.2 API REST (prefijo `/api/v1`)

Respuestas JSON, errores con formato `{ error: { code, message, details } }`, códigos HTTP correctos, paginación por cursor o página.

| Módulo | Endpoints principales |
| --- | --- |
| auth/users | `POST /auth/register, /login, /refresh, /logout, /logout-all, /verify-email, /forgot-password, /reset-password`; `GET/PATCH /users/me`; `POST /users/me/email-change`; `POST/DELETE /users/me/deletion`; `GET /users?search=`; `GET /users/:publicId` |
| friends | `GET /friends`; `GET /friends/requests`; `GET /friends/requests/:id`; `POST /friends/requests`; `POST /friends/requests/:id/accept, /reject, /cancel`; `DELETE /friends/:publicId` |
| safety | `GET /blocks`; `POST /blocks`; `DELETE /blocks/:publicId`; `POST /reports` |
| tournaments | `POST/GET /tournaments/:id`; `PATCH /tournaments/:id`; `POST /tournaments/:id/start, /cancel`; `GET /tournaments/join/:code`; `POST /tournaments/:id/join`; `GET /tournaments/:id/members`; `GET /tournaments/:id/removal`, `GET /tournaments/:id/removal-notices/:notificationId`, `GET /tournaments/:id/members/:memberId/removal`; `GET /invitations`, `GET /invitations/:id`, `POST /invitations/:id/accept, /reject`; `GET /tournaments/:id/invitations`, `GET /tournaments/:id/invitations/eligible-friends`, `POST /tournaments/:id/invitations`, `POST /tournaments/:id/invitations/:invitationId/revoke`; gestión de colaboradores, expulsión, retiro y transferencia; edición de grupos y siembra; `GET /tournaments/:id/overview, /standings, /bracket, /stats, /summary` |
| matches | `GET /tournaments/:id/matches` (filtros); `POST /matches/:id/report`; `PATCH /matches/:id/report`; `POST /matches/:id/confirm, /dispute`; `POST /matches/:id/resolve`; `PUT /matches/:id/result` (moderador); `GET /matches/:id/evidence`; `GET /matches/:id/audit` |
| notifications | `GET /notifications`; `PATCH /notifications/:id/read`; `POST /notifications/read-all`; `DELETE /notifications/read` |
| statistics | `GET /users/:publicId/stats, /history` |

### 9.3 Estructura de carpetas

- **Backend:** `src/modules/<modulo>/{controller,service,repository,dto,routes}`; `src/shared/{middleware,errors,config,db,storage,utils}`; `src/jobs/`; `migrations/`; `tests/`.
- **Web Cliente y WebAdmin (Angular + Ionic):** `src/app/{core,shared,features/<modulo>}` con servicios HTTP, guards e interceptores (JWT, errores).
- **Móvil (Angular + Ionic + Capacitor):** misma separación. Los tres clientes reutilizan modelos, cliente API y sistema de diseño (componentes y estilos responsivos), manteniendo repositorios y aplicaciones independientes.

### 9.4 Pantallas y navegación

- **Públicas:** inicio de sesión, registro, recuperar contraseña, verificar correo, unirse por enlace/código, vista de espectador.
- **Autenticadas:** inicio (mis torneos, subvista Invitaciones recibidas y acceso por código), crear torneo, vista general del torneo (pestañas: resumen, partidos con filtros, tablas/grupos, cuadro, estadísticas, participantes, gestión según rol con invitaciones personales para el organizador actual), detalle de partido (reportar resultado, confirmar, disputar, evidencias y acción separada de denuncia), hub Amigos (`Mis amigos`, `Solicitudes` recibidas/enviadas y `Buscar usuarios`), perfil público/ajeno/restringido e historial, Avisos y Ajustes dentro de Perfil (cuenta, tema, sesiones, eliminar cuenta y `Usuarios bloqueados`).
- **WebAdmin:** pantallas de administración y gestión del sistema (incluida la gestión de denuncias en Fase 10), solo para el administrador de plataforma (funciones concretas pendientes de definir).
- **Navegación definitiva aprobada (Enmienda Fase 3 — 20/12/2026):** Web y móvil comparten cuatro destinos principales en orden idéntico: **Torneos · Amigos · Avisos · Perfil**. En Web se elimina la campana separada (Avisos muestra el contador de no leídas); `Buscar usuarios` se integra dentro de `Amigos`; `Ajustes` (y su subvista `Usuarios bloqueados`) se integra dentro de `Perfil`; `Invitaciones recibidas` vive bajo `Torneos`. *(Nota de transición: el árbol publicado en R4 conserva la navegación anterior hasta completarse la implementación de Fase 3).* AdminWeb conserva navegación propia.

### 9.5 Tareas programadas

- Confirmación automática de reportes con plazo vencido de 24 horas.
- Ejecución de eliminaciones de cuenta tras 7 días.
- Eliminación de evidencias en R2 al pasar un torneo a Finalizado.
- Limpieza de tokens y bloqueos expirados.
- Recuperación de transición automática de grupos (`groups_advancement`), con las condiciones de §6.1.

Todas son idempotentes y registran su ejecución.

## 10. Decisiones de diseño asumidas

Se documentan para que el agente las respete y el usuario pueda corregirlas:

1. A3: Borrador pasa a Abierto por intención explícita de publicación. La apertura automática al completar configuración se conserva únicamente como compatibilidad del modo legado (ver 5.6).
2. La edición de un reporte reinicia el plazo de 24 horas.
3. Los registros directos de moderadores no exigen evidencia y quedan confirmados de inmediato; solo pueden corregirse mientras no estén confirmados.
4. Criterios de desempate más allá de puntos, diferencia y goles a favor (resultado directo y sorteo registrado).
5. Siembra de eliminación directa: manual o aleatoria, aleatoria por defecto.
6. El partido adicional de desempate no admite empate.
7. La transferencia de un torneo se hace a un colaborador o participante existente.
8. Al eliminar una cuenta se muestra «Usuario eliminado» en datos históricos.
9. Las disputas requieren un motivo breve; no hay contraevidencia adicional.
10. La Web Cliente y la app móvil (Angular + Ionic) viven en el mismo repositorio del frontend, en carpetas separadas. Junto a WebAdmin comparten el sistema de diseño, componentes reutilizables y estilos responsivos, conservando rutas, navegación y responsabilidades propias. Capacitor se utiliza para funciones y compilaciones móviles.
11. Las funciones concretas de la WebAdmin se definirán más adelante (incluyendo la gestión administrativa de denuncias en Fase 10); hasta entonces solo se conserva su base técnica y contrato compartido.
12. Enmienda Fase 3 (20/12/2026): RF-08, RF-09, bloqueo bilateral y recepción segura de denuncias se planifican e implementan en Fase 3 tomando `prototipo-fase-3/` como referencia visual y funcional aprobada (5 categorías de denuncia, 10/h y 30/d sin cuota en duplicados, metadatos + `content_version` + snapshots textuales sin copias R2 ni TTL todavía). Limitación explícita: imágenes eliminadas por el ciclo ordinario no son recuperables hasta definir política de retención; no se habilitan usuarios reales sin política de retención, vía alternativa urgente, moderación operativa, términos y privacidad.

## 11. Revisión de consistencia

- «Clean Architecture» del registro queda reemplazada por **Modular + Capas**.
- «Corregir resultados» del organizador se aplica solo a resultados no confirmados, coherente con el bloqueo permanente.
- Por defecto no hay plazo máximo para jugar; solo el reporte tiene plazo (24 h).
- Un participante retirado conserva estadísticas personales aunque sus resultados no cuenten en la tabla.
- La v1.1 incorpora al administrador de plataforma (antes fuera de alcance) y la Web Cliente como aplicación propia.
- La enmienda de Fase 3 (20/12/2026) incorpora el bloqueo bilateral de usuarios (retirado de §1.3) y la recepción segura de denuncias (módulo `safety`), unifica la navegación de Web y móvil a cuatro destinos sin campana separada en Web y conserva intactas todas las reglas deportivas existentes.
- No hay contradicciones críticas de negocio pendientes; siguen pendientes de definición las operaciones concretas de WebAdmin (Fase 10), la política/plazos de retención de copias de imágenes denunciadas, la vía alternativa para casos graves, los términos/privacidad previos a usuarios reales y el tratamiento social durante la eliminación de cuenta de Fase 9.

## 12. Instrucciones para el agente de desarrollo

1. Respetar íntegramente este documento; no cambiar decisiones confirmadas.
2. Implementar toda regla de negocio y permiso en el backend; los clientes nunca son la fuente de verdad.
3. Mantener la arquitectura Modular + Capas y la API única compartida.
4. No pedir al usuario decisiones técnicas ya resueltas; decidir los detalles menores con buenas prácticas y documentarlos.
5. Consultar al usuario solo ante un bloqueo crítico de negocio.
6. Escribir pruebas para formatos de torneo, desempates, W.O., ciclo de vida de partidos y permisos.
7. Mantener migraciones versionadas, validación de entradas y manejo uniforme de errores.
8. No agregar funcionalidades fuera del alcance de la sección 1.3.
9. Cumplir los estándares de interfaz e identidad visual de la sección 2.1.

## 13. Refinamiento aprobado y límites de cierre R4 — 14/12/2026

- R1: organizador visible una sola vez en Jugadores sin alterar roster/cupos; Grupo sin prefijo duplicado; diálogos y acciones desplazables en poca altura/texto ampliado; objetivos táctiles de 44 px sin ampliar iconos.
- R1.1: precisión de avisos de bajas de §4.5, auditoría exacta y permisos actuales; sin borrar avisos históricos.
- R2: cabecera Web compacta, título único y acciones agrupadas de Avisos; cabecera móvil común y vuelta interna por `back`/`historyBack`, sin proyección condicional del botón. Se conserva el retorno con consulta/página/scroll de Búsqueda y sección del torneo.
- R3/R3.1 (`d9f2ea5`): estados de Partidos visibles y un panel Ionic de filtros Jugador/Jornada o ronda con borrador, Aplicar/Limpiar/Cancelar, contador y resumen; filtros/página/scroll por torneo en memoria de sesión. Los dos `ion-select` conservan popover con clase acotada y `--max-height: min(19rem, calc(100dvh - 2rem))`, unas 5–6 opciones y scroll nativo, sin buscador ni paginación de opciones.
- Evidencia histórica: informes `FCMatch-Frontend/docs/refinamiento-r1-2026-12-11.md`, `refinamiento-r1-1-notificaciones-bajas-2026-12-12.md`, `refinamiento-r2-cabecera-notificaciones-2026-12-12.md`, `refinamiento-r2-movil-cabeceras-2026-12-13.md` y `refinamiento-r3-filtros-2026-12-13.md`. No se reescriben resultados ni se atribuyen nuevas pruebas a R4.
- R4 concilia documentación, no implementa funciones ni autoriza fases 8–11, administración no definida, pagos, requisitos legales, staging, builds nativos o publicación. Staging/SSE/tiendas conservan exclusivamente la planificación ya aprobada del plan del workspace; requieren su autorización correspondiente. La definición de operaciones de AdminWeb y la discrepancia de acceso móvil a Buscar siguen pendientes; no se inventa su solución.
