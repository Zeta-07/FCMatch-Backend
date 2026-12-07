# Guía consolidada para DeepSeek — Backend A1–A4

## Alcance y fuentes

Integración **posterior autorizada** en `FCMatch-Frontend/mobile` y `web`. Esta entrega solo cambia Backend: no autoriza modificar clientes, migrar personal/demo, publicar, fusionar ni iniciar Fase 8. Conservar Angular + Ionic, navegación propia de cada cliente, prototipo/identidad/logo y temas existentes. No rediseñar ni crear otro backend.

Fuente de verdad: `docs/openapi.yaml`, `src/shared/api/{index.ts,types.gen.ts}`, DERCAS Backend y decisiones. Regenerar/copiar el contrato en cada aplicación por una tarea autorizada; no importar código por rutas relativas entre repositorios. API única `/api/v1`; JWT/CSRF y privacidad como antes. Revisar el [informe final](entrega-backend-fases-5-7.md) antes de activar otro entorno.

## Los ocho ajustes

### 1. Participación e historial independientes del rol (A1)

`TournamentMember.participationStatus`: `none | unknown | active | withdrawn | expelled | disqualified`. Mostrar jugadores retirados incluso si `isParticipant=false` y `status=active` por conservar rol administrativo. No inferir participación desde partidos ni desde ser organizador/colaborador. Solo `active` cuenta como jugador activo/cupo; usar también el contador Backend. `none` indica nueva membresía nunca inscrita; `unknown` es pasado legado irrecuperable, no prueba de participación o de ausencia. La reinscripción conserva el mismo ID e historial y vuelve a active. No borrar del roster por una baja.

### 2. Colaboradores solo desde jugadores activos (A1)

Ruta existente `PUT /tournaments/{id}/members/{memberId}/collaborator`, cuerpo `{enabled:true|false}`. Para una **nueva** asignación ofrecer únicamente jugadores activos; Backend decide y puede devolver 409. Un colaborador que luego se retira conserva permisos. `enabled=true` sobre un permiso existente es idempotente; revocar sigue siendo explícito. Tras revocarlo a un retirado, no reasignar sin reinscripción activa. No filtrar colaboradores históricos fuera de Gestión ni revocarlos automáticamente.

### 3. Auditoría de bajas del torneo (A2)

Cada baja exitosa registra responsable, afectado, categoría, explicación privada si existe, fecha y consecuencias reales. No construir auditoría en el cliente ni inventar marcadores. No se añade una ruta nueva de consulta de auditoría de torneo. Las auditorías de partido/estado y los confirmados continúan inmutables.

### 4. Avisos privados y deduplicados de bajas (A2)

Nuevo `Notification.type=participation_ended`, destino `{kind:"tournament",id,section:"overview"}`. Aviso genérico, sin motivo, actor, afectado o disputa en el payload. Abrir vista del torneo y releer miembros según permisos; no deducir quién salió desde la notificación. No difundir ni fabricar avisos adicionales en cliente. Backend avisa al jugador que causa baja y a rivales activos directamente afectados. Mantener campana, lectura, borrado y tombstones existentes; no correo/push.

### 5. Expulsión con explicación y confirmación (A2)

```http
POST /api/v1/tournaments/{id}/members/{memberId}/removal
Content-Type: application/json

{"reason":"expelled","explanation":"Incumplimiento de las normas del torneo","confirm":true}
```

`reason` sigue siendo `withdrawn | expelled | disqualified`. Para expelled se exige explicación de 1–500 caracteres después de trim, sin controles; para las otras categorías es opcional con los mismos límites. Mantener confirmación explícita (no `false` ni omisión). 422 para datos inválidos, 403 por permisos, 409 por estado. No reutilizar otra categoría para evitar explicar. La explicación no aparece en respuestas de membresía ni notificaciones públicas. Bajas solo Abierto/En curso, sin alterar permisos o sanciones previas. Reintento aplicado → 409 sin duplicados; reinscribir y retirar otra vez sí es otra acción.

### 6. Borrador completo y publicación explícita compatible (A3)

POST/PATCH de torneo aceptan `publication?:"draft"|"open"`.

```json
{
  "name": "Copa preparada",
  "format": "groups",
  "maxParticipants": 16,
  "advanceMode": "free",
  "publication": "draft"
}
```

Guardar borrador no publica aunque esté completo; el modo explícito queda persistido. Ediciones posteriores sin `publication` tampoco lo publican. Para publicar: `PATCH /tournaments/{id}` con `{"publication":"open"}`. No existe ruta `/publish`. Solo owner/sesión/CSRF; configuración completa y válida, sin empezar la competición ni volver después a Borrador. No permitir inscripción/inicio/enlace público del borrador. Fecha sigue informativa; inicio mantiene mínimo/rangos de jugadores.

Compatibilidad intencional: clientes antiguos que nunca envían el campo conservan apertura automática al completar borradores legados. Por eso el nuevo flujo **debe enviar draft** al guardar sin publicar. Guiarse por `status` Backend, no por completitud local; no hay campo interno de modo en el JSON. Separar «Guardar borrador», «Publicar» e «Iniciar».

### 7. MATCH_BLOCKED no es conflicto de versión (A3)

HTTP 409 `MATCH_BLOCKED`: partido todavía bloqueado por dependencias previas. Mostrar el mensaje Backend en español y permitir consultas autorizadas. No ocultar detalle/evidencias/auditoría por ese código, ni forzar habilitación o reintentar automáticamente reportes. Releer estado tras cambios/avisos y esperar a Backend. `MATCH_STATE_CONFLICT` permanece para versión obsoleta/otros estados, 403 para falta de permiso/conflicto de interés. Mantener manejo uniforme `{error:{code,message,details}}`, validación de DTO y estado del torneo.

### 8. Grupos → KO automático (A4, sustituye aprobación manual)

Al completarse toda la regular (confirmados/cancelados válidos), Backend congela tablas y top2 y crea KO en la misma transacción. **Eliminar botones, modal, requisito y llamadas de validar/aprobar siembra**, para todos los roles. No generar ni ordenar cruces en cliente. Releer Grupos, cuadro y partidos tras la última confirmación/baja o aviso de fase. No requiere push ni navegación forzada: mantener al usuario en su vista con datos actuales.

Conservar las reglas aprobadas: mínimo número de grupos 3/4, tablas y minitablas Fase 6, ratios exactos entre grupos, primeros prioritarios en byes, cruces deterministas y auditables, ida/vuelta/adicional, sin terceros de reemplazo. Dos elegibles → final automática; uno/cero → finalizado sin KO y motivo (`sole_eligible_player`/`no_eligible_players`). No asumir que todo finalizado tiene campeón o partidos eliminatorios. Tras crear KO, las bajas usan W.O. sin recalcular el cuadro.

Los casos sin cuadro de 0/1 elegibles se evalúan **al cerrar la regular o recuperar un pendiente antes de crear KO**. Si una baja secuencial ya dejó dos y completó la regular, la final puede haberse creado automáticamente: otra baja posterior aplica W.O. y conserva esa historia, no vuelve atrás para borrar el cuadro.

`GroupStageView` mantiene forma y enums. `validatedAt` es un campo legado de transición/aprobación histórica, **no** prueba de aprobación humana actual. `awaiting_validation` puede aparecer temporalmente en torneos previos: mostrar estado informativo y refrescar, sin pedir acción al organizador. El job `groups_advancement` los recupera por lotes cada 30 s usando snapshots y elegibles actuales. No reactivar cancelados/finalizados.

La ruta antigua `POST /tournaments/{id}/groups/validate-seeding` es deprecated: conserva autenticación/CSRF/owner/DTO, pero devuelve la vista sin cambios si ya avanzó y puede recuperar un pendiente válido. No usar en código nuevo ni tomar su 409 como una aprobación pendiente. Backend emite una auditoría de sistema y un aviso agrupado por usuario/fase; no replicarlos en cliente.

## Migraciones y activación (solo tras autorización operativa)

Orden acumulado después de la línea base Fases 5–6:

| Migración                                        | Propósito                                                  |
| ------------------------------------------------ | ---------------------------------------------------------- |
| `1796400001000_groups.cjs`                       | Grupos/membresías/snapshots y vínculo de partido al grupo. |
| `1796400002000_group_assignment_identity.cjs`    | Inmutabilidad de identidad de asignaciones.                |
| `1796480000000_member_participation.cjs`         | Estado e historial de participación A1.                    |
| `1796480001000_member_removal_notifications.cjs` | Evento privado de baja A2 y destinos permitidos.           |
| `1796480002000_tournament_publication_mode.cjs`  | Modo de publicación explícito/legado A3.                   |
| `1796480003000_automatic_group_transition.cjs`   | Actor de sistema en transición y recuperación A4.          |

No ejecutar SQL competitivo en migraciones ni editar migraciones ya aplicadas. Antes de activar otro entorno: aprobación, respaldo, revisar pendientes con el runner existente, aplicar UP, activar el único Backend y verificar scheduler. La migración A4 no mueve datos de negocio por sí sola: el job y el flujo vivo realizan la transición bajo locks. No ejecutar scripts de reset, Down, seed/demo ni comandos de prueba contra personal/demo. Esta tarea solo ha autorizado `_test`.

## Cambios requeridos y aceptación posterior en móvil y Web

- Actualizar contrato/tipos en cada app por separado; conservar modelos idénticos, rutas y navegación propias.
- Adaptar roster/Gestión a participationStatus y permisos conservados; selector de colaboradores solo activos, sin eliminar legados.
- Modal de expulsión con texto limitado y confirmación; manejo específico de 409/422, sin datos privados en avisos.
- Incorporar tipo genérico de aviso de baja y refresco autorizado del torneo.
- Separar guardado/publicación/inicio y enviar intención explícita en el nuevo flujo.
- Manejar MATCH_BLOCKED con mensaje comprensible sin bloquear lecturas ni sobrescribir versiones.
- Retirar aprobación manual de Grupos; renderizar KO automático y estado legado transitorio sin bloqueos UX.
- Validar ambos temas, Ionic nativo, identidad pública estable, móvil/Web responsivos y permisos de espectadores sin evidencias privadas.
- Probar flujo completo y reintentos sin duplicados, no asumir estadísticas/resumen de Fase 8 ni añadir secciones «Mis partidos»/«Historial» separadas.

No hacer push, PR, fusiones o cambios fuera de la autorización de integración que se reciba después.
