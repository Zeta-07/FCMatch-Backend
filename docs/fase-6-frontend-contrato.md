# Liga — contrato preparado para integración posterior

Fuente de verdad: [`openapi.yaml`](openapi.yaml), tipos Backend en `src/shared/api/types.gen.ts`. Este bloque no distribuye código ni autoriza modificar los clientes.

## Configuración e inicio

Se reutilizan creación/edición e inicio de torneo existentes. Para Liga: `format: league`, `maxParticipants` entre 8 y 20 y `advanceMode: free|rounds`. El inicio exige al menos 8 inscritos activos y no necesita llenar el cupo; `startDate` sigue siendo informativa. No hay siembra manual para Liga: las eliminatorias se ordenan por clasificación Backend.

## Lecturas

| Recurso            | Miembro autenticado                   | Espectador con capability                        |
| ------------------ | ------------------------------------- | ------------------------------------------------ |
| Tabla              | `/api/v1/tournaments/{id}/standings`  | `/api/v1/tournaments/spectate/{code}/standings`  |
| Calendario regular | `/api/v1/tournaments/{id}/schedule`   | `/api/v1/tournaments/spectate/{code}/schedule`   |
| Cuadro y partidos  | Rutas existentes `bracket`, `matches` | Rutas capability existentes `bracket`, `matches` |

Tabla y calendario no aceptan query. `matches` mantiene paginación/filtros y añade `phase=regular|knockout`; `round` admite 1–20 y se interpreta dentro de la fase filtrada. Conviene enviar ambos filtros para distinguir jornada regular y ronda eliminatoria. Sin filtro de fase se conserva el listado conjunto.

`StandingsView` incluye:

- `stageId`, `qualificationSlots` y `lottery`: null antes del inicio.
- `rows`: posición y usuario público, PJ/PG/PE/PP, goles a favor/en contra, diferencia y puntos. No calcular ni reordenar en cliente.
- `qualifiedPublicIds`: null mientras sigue la regular; array definitivo al resolverla (puede estar vacío). Las plazas originales no se recalculan por retiros.
- `lottery`: algoritmo `sha256-v1`, semilla y orden público comprometidos al inicio. Solo decide cuando agotan los criterios deportivos; el cliente nunca vuelve a sortear.
- `completionReason`: null mientras no se resuelva; valores terminales descritos abajo.

`ScheduleView.rounds` contiene `number`, `restingPublicIds` y `matches`. Un descanso no es partido, W.O. ni resultado. Los cancelados regulares no aparecen; se conservan en historia/auditoría Backend. El espectador recibe únicamente partidos confirmados, sin evidencias, reportes ni datos privados.

`MatchView` conserva sus campos y añade `stage` y `round`; `tieId` es null en regular y `leg` vale 1. En eliminatorias se conservan ida, vuelta y adicionales de Fase 5. Usar `status` y las acciones autorizadas por Backend; la tabla/calendario no conceden permisos de mutación. Los endpoints y payloads de reporte (una evidencia nueva), edición/versiones, confirmación, disputa, resolución y resultado directo no cambian.

## Resolución y casos reducidos

El cuadro se genera automáticamente al terminar la regular; no requiere validación manual de siembra. Se reutilizan los pases directos, ida/vuelta, adicionales y W.O. existentes. El cuadro puede tener plazas estructuralmente vacías: no representarlas como derrotas o retiros.

`completionReason` también está en `Bracket`:

- `final_resolved`: final eliminatoria resuelta (incluido W.O.).
- `sole_eligible_player`: campeón único sin partidos eliminatorios; campeón público disponible, subcampeón null.
- `no_eligible_players`: finalizado sin campeón ni subcampeón; ambos null.

No inferir que todo torneo finalizado tiene cuadro o campeón. Dos elegibles disputan directamente la final; uno/cero no generan partidos ni resultados ficticios. La tabla regular se congela al resolver la clasificación: los retiros en eliminatorias aplican W.O. sin alterar esa historia.

Los torneos históricos finalizados antes de esta migración pueden conservar `completionReason: null`; no se reescribe su historia para rellenarlo. El estado y el campeón existentes siguen siendo la referencia para esos registros.

## Integración y operación

- Mantener la vista general única del torneo; no crear «Mis partidos» ni otra sección de historial.
- Conservar temas, componentes Ionic, permisos visuales y ciclo de evidencias Fase 5. Este contrato no define un rediseño.
- Las notificaciones nuevas usan los tipos/rutas existentes: fase, jornada, partido y resultados. No hay correo ni push de competición.
- Grupos, estadísticas y resumen final completo siguen fuera de esta entrega.
- Antes de ejecutar el Backend nuevo en personal/demo/despliegue se requiere autorización operativa, respaldo y migración aditiva. Este bloque solo ha usado el entorno aislado de pruebas.
