# AdminWeb Etapa 4 — preparación operativa (sintética) y pendientes

**Fecha:** 29/12/2026 · **Estado:** documentación operativa de Etapa 4 actualizada tras la remediación de auditoría (`AUD4-01`–`AUD4-12`); no activa moderación real, atención real ni usuarios reales.

Este documento acompaña a las decisiones D4-1 a D4-5 y al plan técnico aprobado. No inventa direcciones de soporte, responsables, horarios, plazos, términos, tiempos de respuesta ni datos oficiales: todo lo que depende de una aprobación del propietario queda marcado como **pendiente**. La captura (`ADMIN_RETENTION_CAPTURE_ENABLED`) y la concesión de acceso (`ADMIN_RETENTION_ACCESS_ENABLED`) permanecen apagadas por defecto y solo pueden habilitarse en entornos sintéticos (`NODE_ENV=test`) con TTL y registro de purgas explícitos.

## 1. Alcance y límites

- Conserva únicamente la copia privada del objeto exacto ya aceptado y almacenado (`avatar` o `match_evidence`) denunciado por RF-08C. No conserva originales de cámara, variantes, todas las imágenes de un partido/perfil ni copias retrospectivas.
- No habilita exportaciones, descargas masivas, adjuntos nuevos, seguimiento público, CRUD deportivo, sanciones automáticas ni una bandeja de soporte nueva.
- La copia no concede rol de organizador, colaborador ni tercero deportivo. No altera permisos, visibilidad ni plazos deportivos (Etapa 3 intacta) y no modifica RF-07 ni la futura Fase 9.
- El original sigue su ciclo ordinario (reemplazo/retirada de avatar, finalización/limpieza de evidencias); el borrado ordinario nunca queda bloqueado por la retención y prevalece si no existe margen aprobado.

## 2. Responsabilidades y datos oficiales pendientes

| Elemento                                                   | Estado en Etapa 4                                                                                                                                                                  |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Propietario administrador                                  | Único rol autorizado; aprovisionado/recovery exclusivamente por CLI interactiva TTY existente (`admin:provision`, `admin:recover`).                                                |
| Operador de recepción/revisión y suplencias                | **Pendiente de designación oficial.** No hay responsables, horarios ni cobertura inventados.                                                                                       |
| Vía alternativa para situaciones graves/urgentes           | **Pendiente de aprobación.** El entorno contiene únicamente el precedente técnico `SUPPORT_CONTACT_EMAIL` (opcional, vacío por defecto); no se publica ni se activa atención real. |
| Términos de uso y política de privacidad                   | **Pendientes.** No se publican textos provisionales.                                                                                                                               |
| Plazos de retención reales, respaldos y registro de purgas | **Pendientes (D4-2/D4-4).** Solo existen plazos sintéticos configurados y aislados; no hay valores productivos por defecto.                                                        |
| Correo oficial de soporte                                  | El contrato contempla `SUPPORT_CONTACT_EMAIL`; su dirección oficial **no está definida** en el repositorio.                                                                        |

## 3. Procedimientos preparados (solo sintéticos hasta aprobación)

### 3.1 Recepción y revisión de una denuncia RF-08C

1. La recepción ocurre por la API (`POST /api/v1/reports`) con categorías y límites vigentes; no depende de R2 ni del interruptor de captura. El trabajador durable copia en segundo plano; un fallo de almacenamiento no cambia la respuesta de recepción.
2. El propietario accede al expediente (`/denuncias/:id`) y revisa la tarjeta «Evidencia denunciada». Los estados visibles son:
   - **Conservación pendiente**: intención registrada y copia aún no verificada.
   - **Disponible**: copia verificada byte a byte, vigente y con intento reconciliado.
   - **No se pudo conservar**: origen ausente/cambiado/no verificable, captura desactivada o copia fallida tras reconciliar destinos.
   - **Eliminación pendiente**: vencimiento alcanzado o copia desaparecida fuera del flujo; acceso ya denegado.
   - **Eliminada**: ausencia de todos los destinos confirmada y escrituras tardías controladas mediante tombstone condicional.
   - **No disponible temporalmente**: fallo de carga/consulta sin ocultar el contexto del expediente.
3. «Ver imagen» solo aparece si el Backend informa `canAccess`, la copia está disponible y la concesión está habilitada. Cada clic explícito exige reautenticación reciente; si caduca, el panel abre el modal de reautenticación y **no reintenta automáticamente**: el propietario debe pulsar de nuevo «Ver imagen».
4. La concesión registra en auditoría `admin_evidence_access_granted` (actor, caso, ID opaco, instante, resultado y vigencias) **antes** de responder, revalida la vigencia utilizable antes del `COMMIT` y tras el `COMMIT`, y aplica un límite dedicado de solicitudes (`30 req / 60 s`, `Retry-After: 60`, `429 RATE_LIMITED`). El evento acredita la concesión, no que la imagen se haya visto o descargado. La URL firmada solo permite `GET`, dura como máximo 60 s (mínimo utilizable ≥ 1 s) y se acota por sesión efectiva, reautenticación y retención restantes; la respuesta incluye `ttlSeconds` entero aditivo para que el visor local no dependa del reloj del navegador.
5. La imagen se muestra en un visor Ionic temporal en el mismo contexto, bajo CSP estricta de documento (`src/index.html` + `scripts/configure-csp.mjs` con origen explícito en `PUBLIC_EVIDENCE_STORAGE_ORIGIN`, sin comodines ni `unsafe-eval`) y `<meta name="referrer" content="no-referrer">`, sin miniaturas, sin precarga ni analítica; al cerrar, expirar, cambiar de caso, salir de la vista o revocarse la sesión se limpian URL, imagen, overlay, temporizador de foco y peticiones. Una respuesta tardía no reabre el visor.

### 3.2 Verificación sin revelar identidad del denunciante

- El expediente y la auditoría exponen solo la referencia opaca `reporterRef` (HMAC), nunca correo, UUID, username ni perfil del denunciante.
- No se solicitan ni copian datos personales del denunciante fuera de la plataforma. Cualquier contacto o verificación adicional debe limitarse a los datos mínimos aprobados y registrarse sin copiar evidencia ni enlaces firmados. **Los límites concretos de datos y el canal de registro oficial quedan pendientes de aprobación.**
- Las pruebas sintéticas usan identidades ficticias y UUID aleatorios; no se usan datos personales reales.

### 3.3 Registro de contactos y evidencia

- No registrar URLs firmadas, claves de objeto, bucket, ETag, contenido de imágenes ni motivos privados en avisos, listas, historial o auditoría visible. Las referencias técnicas privadas viven solo en el registro operativo interno de retención y en el registro externo de purgas (fuera de la auditoría visible).
- Cualquier procedimiento futuro de soporte debe evitar copiar evidencia a correo, tickets o almacenamiento externo no aprobado. **El procedimiento y los textos oficiales están pendientes de aprobación.**

### 3.4 Ejercicio de escritorio: purga y restauración (sintético)

Validado en `tests/integration/admin-stage4-evidence.test.ts` y en el E2E real (`FCMatch-AdminWeb/e2e-real/admin-etapa4-real.spec.ts`):

1. **Respaldo previo:** snapshot de BD y almacenamiento anterior a la purga, con la copia disponible.
2. **Purga verificada y orden WAL sin bloqueos prolongados:** al vencer `expires_at` se deniega el acceso de inmediato y se pasa a `purge_pending`. El trabajador reconcilia **todas** las claves del inventario (incluidas reservadas/ambiguas), preserva tombstones válidos existentes sin borrarlos, borra copias presentes, escribe un tombstone condicional (`IfNoneMatch: *`, reintentando también ante `409 ConditionalRequestConflict`) y verifica su presencia. La escritura al registro externo encadenado y su checkpoint autenticado ocurre **fuera** de transacciones PostgreSQL (orden WAL: almacenamiento -> journal + checkpoint -> transacción corta en BD con bloqueo global `evidence -> job` y verificación atómica de `0` intentos sin cercar antes de `purged`).
3. **Control de escrituras tardías:** cualquier escritura condicional tardía falla por la preexistencia del tombstone; si una escritura aparece antes de fijarlo, el ciclo borra de nuevo y repite la verificación. Un timeout, 403, 404 aislado o lease/generación vencidos no cierran la purga ni mutan estados terminales. Un intento marcado `fenced` no puede reactivarse ni recibir nuevos intentos tras abandonar `pending`.
4. **Restauración fail-closed con checkpoint HMAC y anclaje independiente:** levantar el respaldo sin tráfico con captura y concesión apagadas. El registro de purgas y su checkpoint autenticado (`.checkpoint.json`, firmado con HMAC-SHA256 derivado de `ADMIN_RECOVERY_SECRET` y actualizado atómicamente vía archivo temporal + `fsync` + `rename` bajo bloqueo interproceso `.lock`) **no se restauran con la BD**; se conservan fuera y se contrastan contra un **anclaje externo independiente obligatorio** (`ADMIN_RETENTION_EXPECTED_MIN_SEQ` y `ADMIN_RETENTION_EXPECTED_HEAD_HASH`). Después se ejecuta la recuperación sintética (`AdminEvidenceService.reconcileAfterRestore(expectedAnchor)` o `npm run retention:recover` en entorno `_test`/`_e2e`), que:
   - exige anclaje esperado (`anchor_required` si falta) y valida la cadena de hashes SHA-256, el checkpoint HMAC, la ausencia de archivo vacío o truncamiento limpio de cola (`truncated_against_checkpoint`), la vigencia frente al anclaje (`checkpoint_obsolete` / `checkpoint_head_mismatch`) y la coherencia contra las marcas ya persistidas en BD (`journal_behind_db`);
   - vuelve a fijar/preservar tombstones en todas las claves afectadas y concilia todos los intentos;
   - aplica las marcas de evidencia purgada y verifica que no quede ninguna copia accesible;
   - ante cualquier ambigüedad o fallo de verificación, cierra el acceso de forma persistente pasando las copias accesibles a `purge_pending` (batch) y **no** las anuncia como purgadas.
5. **RF-07:** una denuncia no detiene los 7 días de eliminación de cuenta ni altera ese flujo. La eliminación de cuenta y la retención administrativa siguen caminos separados.
6. **Script operativo:** `npm run retention:recover` valida bases `_test`/`_e2e` en loopback con captura y concesión apagadas, falla cerrado ante ausencia de anclaje (`anchor_required`) o checkpoint obsoleto (`checkpoint_obsolete`) y devuelve `ok: true` únicamente cuando el registro, el checkpoint HMAC y el anclaje coinciden.

### 3.5 Recuperación de propietario

Se mantiene el procedimiento existente `npm run admin:recover` (TTY interactivo). No se añaden recuperaciones por correo ni enlaces públicos.

### 3.6 Canal alternativo para situaciones graves o urgentes

No se ha ejecutado un ejercicio del canal alternativo porque no existe un canal, dirección ni responsable oficial aprobado en el repositorio. Queda **pendiente de aprobación y validación** antes de usuarios reales; no se publican textos provisionales ni se inventan datos de contacto.

## 4. Configuración sintética

Variables de entorno (`.env.example` documenta valores vacíos/apagados):

- `ADMIN_RETENTION_CAPTURE_ENABLED=false` (por defecto).
- `ADMIN_RETENTION_ACCESS_ENABLED=false` (por defecto).
- `ADMIN_RETENTION_TTL_SECONDS` (obligatorio y explícito solo si captura está habilitada; rango 1–2592000 s en entorno `test`).
- `ADMIN_RETENTION_JOURNAL_PATH` (obligatorio al habilitar captura o acceso; archivo append-only con cadena de hashes SHA-256 y bloqueo interproceso `.lock`).
- `ADMIN_RETENTION_CHECKPOINT_PATH` (opcional; ruta del checkpoint autenticado HMAC-SHA256 independiente; por defecto `<ADMIN_RETENTION_JOURNAL_PATH>.checkpoint.json`).
- `ADMIN_RETENTION_EXPECTED_MIN_SEQ` y `ADMIN_RETENTION_EXPECTED_HEAD_HASH` (parámetros de anclaje independiente obligatorios al ejecutar `npm run retention:recover` tras restaurar un respaldo).
- `PUBLIC_EVIDENCE_STORAGE_ORIGIN` (en `FCMatch-AdminWeb`; origen exacto `https://` o loopback `http://`, sin comodines ni rutas, autorizado dinámicamente en `img-src`/`connect-src` de la CSP efectiva de documento generada por `scripts/configure-csp.mjs`).
- `ADMIN_RETENTION_CONFIG_VERSION` (por defecto `synthetic-v1`).
- `ADMIN_RETENTION_BUCKET` (opcional; vacío reutiliza el bucket privado configurado; prefijo dedicado `admin-retained/`).

Cualquier intento de habilitar captura o acceso fuera de `NODE_ENV=test`, sin almacenamiento privado o sin TTL/registro explícitos falla al arrancar. El trabajador durable y las purgas se inician con la API y **no** dependen de los dos interruptores: siguen reconciliando y purgando aunque ambos estén apagados.

## 5. Vínculo con Fase 9 (eliminación de cuenta) y pendientes antes de usuarios reales

- **No implementado aquí:** solicitud/correo/cancelación/worker de eliminación, retiro/transferencia durante 7 días ni tratamiento social de Fase 9. Etapa 4 no modifica `users`, `sessions`, `action_tokens` ni `safety_reports` por la retención.
- **Punto de integración futuro:** cuando Fase 9 elimine/anonimice cuentas deberá:
  - decidir la conservación, desvinculación o redacción de referencias personales en expedientes, avisos, auditoría, snapshots y copias retenidas;
  - pasar por la coordinación de borrado (`DeletionCoordinator`) para objetos de avatar/evidencia;
  - conservar resultados históricos y «Usuario eliminado» según DERCAS;
  - no deshabilitar de rutina los triggers/guards de `safety_reports` ni los historiales inmutables.
- **Pendientes explícitos antes de moderación/altas reales (D4-2, D4-4, D4-5):**
  1. Aprobar política definitiva de retención y excepciones: anclas y plazos de copia, snapshots, motivos, referencias personales, auditoría, registro de purgas y respaldos; autorizadores, límites, casos abiertos, borrado anticipado y cambios de política.
  2. Aprobar desvinculación/redacción, retención de referencias y datos personales, plazos de respaldo, soporte operativo del registro de purgas y responsable; coordinar con Fase 9.
  3. Designar soporte oficial, operador/cobertura, procedimiento de verificación y revisión, vía alternativa urgente, términos y privacidad; resolver `AUD3-I1` (moderación de `username` ofensivos) y formalizar por separado `AUD3-I2`.
  4. Validar contra R2 real y topología HTTPS/orígenes/cookies/correo en un entorno autorizado; la certificación con SeaweedFS local no acredita R2 productivo.
  5. Validación nativa Android/iOS (Fase 11) y dirección de correo oficial de soporte.
