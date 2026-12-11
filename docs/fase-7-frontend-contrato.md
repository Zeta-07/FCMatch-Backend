# Grupos — contrato para integración posterior

Actualizado a A4 (06/12/2026): transición automática, sin aprobación del organizador. Guía consolidada de los ocho ajustes para DeepSeek: [guia-integracion-deepseek-a1-a4.md](guia-integracion-deepseek-a1-a4.md).

Fuente: [`openapi.yaml`](openapi.yaml), tipos generados Backend `src/shared/api/types.gen.ts`. Esta entrega no distribuye código ni autoriza cambios en clientes, AdminWeb o prototipo.

## Configuración y preparación

Se reutilizan creación/edición de torneos: `format: groups`, `maxParticipants` 8–32, `advanceMode: free|rounds`, fecha informativa. No se añaden campos configurables. Iniciar requiere al menos ocho participantes activos y no exige llenar el cupo.

La asignación usa el menor número de grupos, `ceil(inscritos/4)`, equilibrados entre 3 y 4. El organizador puede sortear o reemplazar manualmente toda la distribución antes de iniciar. La edición referencia los `memberIds` de la lista de miembros existente, nunca IDs internos de usuario. Cada participante activo debe figurar exactamente una vez; no se admiten espectadores/colaboradores que no participen, ausentes, duplicados ni otros tamaños.

| Método y ruta bajo `/api/v1`                     | Uso                                                                                                          |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `GET /tournaments/{id}/groups`                   | Miembro autenticado: preparación, tablas por grupo y propuesta de siembra.                                   |
| `GET /tournaments/spectate/{code}/groups`        | Lectura por capability, sin información privada.                                                             |
| `POST /tournaments/{id}/groups/draw`             | Organizador, JSON `{version}`: sortear antes de iniciar.                                                     |
| `PUT /tournaments/{id}/groups`                   | Organizador, JSON `{version, groups: [{memberIds: [...]}]}`: reemplazar distribución.                        |
| `POST /tournaments/{id}/groups/validate-seeding` | **Obsoleto**: compatibilidad de clientes anteriores; no usar en clientes nuevos ni presentar como requisito. |

Todas estas rutas rechazan query. Las mutaciones requieren sesión y CSRF válidos; no admiten campos adicionales. Devuelven `GroupStageView`. Con preparación inexistente, `version` vale 0; usar siempre la versión de la última lectura. Ante 409, releer y revisar: no confirmar automáticamente una propuesta nueva que el usuario no vio.

Iniciar sin preparación previa realiza el sorteo y calendario automáticamente en la transacción de inicio. Si ya se prepararon grupos y luego cambió la inscripción, `needsRedistribution` avisa que deben corregirse; el inicio no cambia silenciosamente la distribución.

## Lecturas y fases

`GroupStageView` contiene `version`, `status`, `needsRedistribution`, plazas de clasificación/cuadro, grupos con sus participantes públicos y tablas, lotería persistida, `closedAt`, `validatedAt`, propuesta de siembra y motivo de finalización. Los estados de esta proyección son `unprepared`, `prepared`, `regular`, `awaiting_validation`, `knockout`, `finished`, `cancelled`; **no sustituyen** el estado general del torneo.

- Tablas dentro de cada grupo: puntos y desempates originales de Fase 6, sin promedios.
- Comparación entre grupos: primero el puesto de grupo para byes, después puntos/PJ, DG/PJ y GF/PJ computables, finalmente sorteo persistido. Backend usa racionales exactos y no redondea para decidir. Con cero computables las métricas son cero; no dividir entre cero en la presentación.
- `seeding.qualifiers` conserva los clasificados congelados y sus contadores; `eligible` indica que no han dejado de participar. El retirado no se reemplaza por un tercero.
- `seeding.firstRound` muestra el plan calculado, con null para plazas vacías; `sameGroupPairs` y `samePositionPairs` indican excepciones inevitables según las preferencias y byes fijados. No calcular ni reordenar cruces en cliente.
- El plan se genera automáticamente de forma determinista y se conserva como historia; retiros posteriores se reflejan en el cuadro mediante W.O. `validatedAt` es un campo legado de fecha de transición, no prueba de aprobación humana.

El calendario regular existente `/tournaments/{id}/schedule` y su ruta capability sirven también para Grupos. Tiene tres jornadas globales; los grupos de tres incluyen descansos explícitos. `MatchView` añade `groupId` nullable. El listado existente admite `group=<UUID>` además de `phase=regular|knockout`, jornada, participante, estado y paginación. `groupId` identifica los partidos regulares; en eliminatorias es null.

El calendario público solo muestra confirmados y descansos, y ninguna lectura pública incluye evidencias, reportes, disputas ni correo. Se reutilizan detalle de partido, una evidencia nueva, versiones de reporte, confirmación, disputa, resolución y permisos Fase 5.

## Cierre y transición automática (A4)

Al completar todos los partidos regulares válidos se congelan tablas y top2 de cada grupo y aparece el cuadro automáticamente en la misma transacción. No hay botón de validar/aprobar siembra. Se conservan las restricciones anteriores sobre editar grupos/siembra antes de iniciar.

Con dos elegibles se genera únicamente la final; con más se usa el cuadro previsto. Uno/cero finalizan automáticamente sin cuadro ni partidos ficticios, con `sole_eligible_player` y `no_eligible_players`. Una final resuelta usa `final_resolved`. No inferir que todo finalizado tiene campeón o partidos eliminatorios.

Los retiros durante regular excluyen de su tabla los resultados contra el retirado y cancelan pendientes; se conservan confirmados y auditoría. Tras cerrar grupos no hay terceros de reemplazo ni recálculo. Los `awaiting_validation` anteriores se recuperan automáticamente con los elegibles actuales, conservando el snapshot; una vez generado el cuadro, las bajas aplican W.O. Las eliminatorias mantienen ida/vuelta y adicionales.

## Integración y operación

- Mantener la vista general única de torneo; no crear secciones «Mis partidos» ni un historial separado.
- Usar identidad visual/Ionic de los clientes existentes. Este contrato no define un rediseño ni sustituye el prototipo independiente.
- Tras confirmar el último resultado o recibir aviso de fase, volver a consultar Grupos/cuadro/partidos. `awaiting_validation` queda solo como estado legado transitorio pendiente de recuperación (cada 30 s), sin acción manual. No hay correo ni push ni refresco de UI implementado por esta tarea Backend.
- No incluye estadísticas ni resumen final de Fase 8.
- Antes de activar el Backend nuevo en personal/demo/despliegue se requieren autorización operativa, respaldo y migraciones pendientes. Solo se han autorizado pruebas aisladas en este bloque.

## Estado de entrega — 05/12/2026

### A3: guardar borrador, publicar y tratar MATCH_BLOCKED

POST/PATCH de Torneos añaden `publication?: "draft" | "open"`:

```json
{
  "name": "Copa preparada",
  "format": "groups",
  "maxParticipants": 16,
  "advanceMode": "free",
  "publication": "draft"
}
```

Puede estar completamente configurado y seguir siendo Borrador. Al guardar explícitamente, el modo queda persistido: omitir `publication` en ediciones posteriores **no** abre inscripciones, aunque se complete la configuración. Para publicar se usa la ruta existente `PATCH /api/v1/tournaments/{id}` con `{"publication":"open"}`. Solo el organizador, con sesión/CSRF válidos; exige configuración completa y válida, y no equivale a iniciar. No permite pasar de Abierto a Borrador ni publicar torneos ya iniciados/terminales.

La respuesta sigue siendo el mismo `TournamentView/Detail`, sin un campo interno de modo. Guiarse por `status` devuelto. Mantener acciones «Guardar borrador» y «Publicar» distintas; no enviar open desde un guardado normal. Un borrador no se puede consultar por enlace público, unir ni iniciar. Se conserva la validación de jugadores mínimos para el inicio y el carácter informativo de la fecha.

**Compatibilidad:** los clientes anteriores que nunca envían `publication` conservan la apertura automática al completar borradores legados. El nuevo cliente debe enviar draft al optar por guardar sin publicar, incluso sobre un borrador legado. Una vez adoptado el modo explícito, los PATCH legados sin campo tampoco lo publican accidentalmente. No se crea una ruta `/publish` ni se cambia ningún cliente en esta tarea.

Mutaciones de partidos autorizadas en torneo en curso pueden devolver:

```json
{
  "error": {
    "code": "MATCH_BLOCKED",
    "message": "Este partido todavía está bloqueado. Deben completarse y confirmarse los partidos previos que lo habilitan. Puedes consultar su información mientras esperas.",
    "details": []
  }
}
```

HTTP 409 `MATCH_BLOCKED` no es un conflicto de versión: mostrar el mensaje y permitir consultar detalle, evidencias y auditoría según permisos. No ocultar el partido ni intentar forzar avances; volver a consultar el estado y esperar que Backend lo habilite. `MATCH_STATE_CONFLICT` permanece para versión obsoleta, confirmado u otros estados incompatibles; un 403 sigue significando falta de permiso/conflicto de interés. La validación de sesión, DTO y estado del torneo mantiene su precedencia. No reintentar automáticamente reportes, confirmar ni sobrescribir una versión por recibir 409.

Migración A3: `1796480002000_tournament_publication_mode.cjs`, exclusivamente probada en `_test`. MATCH_BLOCKED no necesita migrar estados. OpenAPI y tipos se actualizan solo en Backend; personal/demo, clientes y A4 siguen fuera de alcance.

### A2: expulsiones explicadas y avisos de baja

Ruta existente `POST /api/v1/tournaments/{id}/members/{memberId}/removal`, con sesión/CSRF y permisos sin cambios, solo en Abierto o En curso:

```json
{
  "reason": "expelled",
  "explanation": "Incumplimiento de las normas del torneo",
  "confirm": true
}
```

Para `expelled`, `explanation` es obligatoria: texto de 1–500 caracteres después de recortar espacios, sin caracteres de control. Vacío, solo espacios, ausente, más de 500 o confirmación distinta de true → 422. `withdrawn` y `disqualified` conservan la categoría y confirmación; la explicación es opcional, pero si se envía respeta los mismos límites. Un cliente anterior que expulse sin explicación debe adaptarse a este requisito. Mantener confirmación explícita en la interfaz; no autoconfirmar ni enviar una categoría distinta para eludir el motivo.

La respuesta sigue siendo `TournamentMember`, incluido `participationStatus` de A1. No devuelve la explicación privada. La auditoría de torneo registra actor, afectado, motivo, fecha y consecuencias; no se añade aquí una ruta de consulta ni se integra ningún cliente. No reconstruir ni borrar historial a partir del aviso.

Nuevo tipo de notificación interna `participation_ended`: destino `{kind:"tournament", id, section:"overview"}`. Presentar un aviso genérico de cambio de participación y volver a consultar miembros/vista del torneo con permisos actuales. No inferir quién salió ni la explicación desde el evento: por privacidad solo contiene el destino. El aviso llega al jugador que causa baja y a sus rivales activos directamente afectados, sin difusión general. Los avisos existentes de partidos/fases se conservan.

Auditoría y avisos son transaccionales y deduplicados. Repetir una baja aplicada → 409 sin nuevos eventos; una reinscripción válida y otra baja sí son acciones distintas. Una notificación ya leída/eliminada no reaparece por replay. No usar correo ni push. Resultados confirmados, clasificaciones cerradas, W.O. y permisos administrativos del retirado voluntariamente mantienen sus reglas actuales.

Migración A2: `1796480001000_member_removal_notifications.cjs`, solo aplicada en pruebas aisladas. OpenAPI y tipos se actualizan en Backend; adaptar/distribuir a Frontend o AdminWeb y activar personal/demo requiere autorización posterior.

### Ajuste posterior: participación y colaboradores

`TournamentMember` añade `participationStatus` (solo lectura): `none` (nunca inscrito desde la creación), `unknown` (legado sin historia suficiente), `active`, `withdrawn`, `expelled`, `disqualified`. Usar este campo para presentar al jugador retirado, no sus partidos ni su rol. Un organizador/colaborador retirado puede mantener `status=active`, `isParticipant=false` y permisos administrativos. No ocupa cupo. No interpretar `unknown` como participación activa ni afirmar que nunca participó. Una reinscripción válida cambia el estado a active; Backend conserva el historial de transiciones.

`PUT /tournaments/{id}/members/{memberId}/collaborator` mantiene payload `{enabled:boolean}`: nueva asignación solo a jugadores activos (409 en caso contrario); permiso existente idempotente y revocación explícita siguen permitidos tras el retiro voluntario. No se revocan colaboradores históricos automáticamente. Los tipos se regeneran solo en Backend; la integración en clientes sigue fuera de esta tarea. Migración aditiva del ajuste: `1796480000000_member_participation.cjs`, únicamente probada en entorno aislado.

Línea base `36c4bd3` verificada anteriormente: 259/259 unitarias/contrato y 204/204 integraciones, incluidas 50 PG y 6 HTTP de Grupos. Estos totales no son una nueva ejecución tras el ajuste de participación. El ajuste se verifica solo con controles focales; la batería integral sigue pendiente por instrucción expresa. Ver [informe y límites](fase-7-backend.md).

Las migraciones de este bloque son `1796400001000_groups.cjs` y `1796400002000_group_assignment_identity.cjs`. Los tipos generados permanecen solo en Backend; su distribución e integración en Frontend requieren una tarea posterior autorizada. No interpretar esta guía como autorización para migrar personal/demo ni iniciar Fase 8.
