# Fase 1, Etapa 7 — Bloque C: seguridad, abuso y concurrencia

**Aceptación del propietario — 21/11/2026:** las verificaciones locales de los Bloques A–E quedan aceptadas en sus respectivos alcances, incluida la corrección mínima LF/OpenAPI. S7-D-001 continúa abierto, con severidad alta; las auditorías completas permanecen fallidas. La revisión de la excepción está prevista para el 24/11/2026, sin renovación automática. No existe conformidad técnica completa ni se autoriza publicación, integración o cierre definitivo de la Fase 1. Los estados y resultados anteriores se conservan como historial. La autorización posterior se limita a las notas documentales y los ocho commits locales en `feature/etapa-7-validacion`, sin push, PR, fusiones ni modificaciones de `main` o `develop`.

**Aprobación posterior:** el propietario aprobó el Bloque C y autorizó únicamente Bloque D. Las cifras de auditoría siguientes corresponden a la consulta del16/11/2026. El17/11/2026 se detectó durante D un aviso de dependencias que esa consulta no reportaba; se documenta como S7-D-001 en `fase-1-etapa-7-bloque-d.md`, sin reescribir la evidencia histórica de C.

Fecha: 16/11/2026. Alcance: identidad RF-01 a RF-06, API Express/PostgreSQL, Web y móvil **en navegador**, SMTP local y SeaweedFS. Bloques A/B y corrección S7-B-001 aprobados por el propietario. Solo Bloque C autorizado, sin commits, publicación, fusiones, Bloque D o Fase 2.

**Estado: verificaciones locales del Bloque C satisfactorias, pendientes de revisión del propietario. Sin nuevos defectos bloqueantes comprobados.** No se avanza al Bloque D ni se declara cerrada la Fase 1.

## 1. Resumen de hallazgos comprobados

| Severidad | Vulnerabilidades comprobadas hasta esta revisión |
| --------- | -----------------------------------------------: |
| Crítica   |                                                0 |
| Alta      |                                                0 |
| Media     |                                                0 |
| Baja      |                                                0 |

La ausencia de hallazgos no certifica ausencia de vulnerabilidades. Se separan pruebas controladas, integraciones reales y límites no comprobados. No se aplican parches de producción durante la revisión.

## 2. Candidato, aislamiento y método

- Backend `718ba9c`, Frontend `873a328`, AdminWeb `ef6c863`. Se conservan los cambios locales aprobados del Bloque B; no se afirma que sus fuentes estén ya publicadas.
- El formulario Web/móvil mantiene SHA-256 `905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775`; la sonda lo comprueba antes de escribir fixtures. No se toca la corrección ni sus regresiones.
- Base aislada del Bloque A; `TEST_DATABASE_URL` se inyecta solo en memoria. `DATABASE_URL` permanece distinta para respetar las guardias de las suites. Ningún test usa por defecto las bases anteriores.
- Suites de integración secuenciales, migraciones existentes idempotentes y fixtures con IDs/correos propios, secretos sintéticos aleatorios, SMTP efímero y objetos aleatorios del bucket test. Las inyecciones de fallos son deliberadas y se identifican como tales.
- La sonda local toma digests/recuentos de cinco tablas y estados de secuencias de las tres bases no utilizadas, más inventario clave/tamaño/ETag de los objetos anteriores. No exporta registros personales ni credenciales.
- Se reutilizan `node:test`/Supertest y Playwright existentes, perfiles efímeros y únicamente URLs locales. No se añaden dependencias, servicios, migraciones ni funciones.

## 3. Dependencias y exposición versionada

`npm audit --json`: **0 vulnerabilidades reportadas en las cuatro aplicaciones** (Backend, Web, móvil y AdminWeb). Esto refleja el registro consultado y sus avisos conocidos, no un análisis completo de las dependencias o de su cadena de suministro. Node `26.13.0`, npm `12.2.2`.

`npm outdated --json` confirma actualizaciones disponibles, incluidas las excepciones históricas de Angular/TypeScript. Se registra la desviación respecto del objetivo de últimas versiones; no se actualizan paquetes dentro de esta validación del candidato aprobado ni se equipara una versión pendiente a una vulnerabilidad. No se alteran manifiestos o lockfiles.

Revisión de exposición sobre archivos versionados de los tres repositorios: 217 Backend, 160 Frontend y 49 AdminWeb inventariados; patrones dirigidos a claves privadas, tokens de proveedores, DSN con contraseña y archivos privados versionados. Cuatro candidatos en Backend, todos descartados tras lectura:

- `.env.example`: marcador de sustitución, no credencial operativa.
- `.github/workflows/ci.yml`: contraseña pública deliberada del PostgreSQL efímero de CI, no de un servicio desplegado.
- Dos referencias de la skill de revisión: ejemplos de patrones de búsqueda, no claves reales.

No se detectaron secretos reales en esos patrones. No se escaneó el historial completo de Git ni se afirma una detección exhaustiva por entropía. Los archivos privados `.env`/credenciales locales se usan solo por las herramientas existentes y no se reproducen en evidencias.

## 4. Navegador: cobertura ampliada y límites

Se añadieron **cuatro pruebas canónicas controladas**, copiadas con `sync-identity` a Web/móvil, para lagunas no cubiertas por las anteriores:

1. Ocho llamadas simultáneas a `Session.token()` sobre access expirado comparten un solo refresh y obtienen el mismo resultado.
2. Dos pestañas con Web Locks reales y transporte interceptado serializan las renovaciones (máximo un refresh en vuelo); no persisten tokens en local/sessionStorage. Cada pestaña renueva su access en memoria: no se exige una única petición total entre pestañas.
3. Sin Web Locks se rechaza la renovación sin enviar refresh, se permite login explícito y tras recargar se requiere acceso de nuevo. Es una limitación funcional deliberada, no un fallback inseguro ni una garantía de compatibilidad nativa.
4. Un refresh entregado después de invalidar la sesión no restaura autenticación/perfil ni permite reintentar automáticamente.

Se reutilizan además cuatro casos existentes: renovación fallida sin reintento, retirada de datos tras401, enlace con secreto retirado antes de configurar/navegar y sin confirmación GET, y escape de texto de perfil público sin Bearer.

Primera selección: **Web8/8 y móvil8/8**, sin fallos. El caso entre pestañas se refuerza para comprobar que la segunda pestaña ya pidió el lock antes de liberar la primera, evitando una falsa aprobación por navegación casualmente secuencial. La instrumentación solo cuenta llamadas al Web Lock; no sustituye su implementación ni altera el código productivo.

La versión reforzada pasó **1/1 en Web y1/1 en móvil**. Su primer intento Web produjo `Execution context was destroyed` porque el sondeo empezaba mientras navegaba la segunda pestaña; el arnés se corrigió esperando la carga de ese documento antes de evaluar el contador, manteniendo retenido el primer refresh. No fue un rechazo de la garantía de Web Locks ni se modificó el cliente para hacer pasar la prueba. Se conservan el log fallido y los resultados posteriores separados. La selección tiene8 escenarios distintos por cliente, no9; la última ejecución repite solo el escenario reforzado.

Estas pruebas no son un navegador conectado a la API real: comprueban el código cliente con respuestas controladas. La integración real del backend comprueba por separado replay tras respuesta perdida, rotación concurrente y revocaciones; el Bloque B aprobado ya probó renovación y cierres reales entre contextos. No se presenta la combinación como una nueva aceptación real de refresh simultáneo entre pestañas.

## 5. Revisión de flujos y fronteras de confianza

- Autorización de perfil: DTO estricto, origen/CSRF/Bearer y servicio que obtiene el usuario de la sesión, no de un ID enviado por el cliente. Escrituras restringidas a `/users/me`; no hay ruta de modificación de un perfil público arbitrario.
- JWT: `jose`, algoritmo permitido HS256, issuer/audience/origin, typ y claims obligatorios, vida máxima15min y límite absoluto de familia. La autorización vuelve a consultar usuario/familia y revocación, no confía únicamente en la firma.
- Contraseñas: Argon2id,64MiB,3 iteraciones, paralelismo1 y salida32bytes; salts aleatorios y verificación ficticia para usuario inexistente. Límites de concurrencia sin cola ilimitada.
- Refresh: hashes en BD, bloqueo de usuario/familia, consumo condicional y sucesor único. Reutilización revoca la familia de forma durable sin revertir esa revocación mediante una excepción dentro de la transacción.
- Lecturas privadas y respuestas públicas se proyectan explícitamente. El correo propio es legítimo en `/users/me`; no debe confundirse con una exposición del correo de otra persona. IDs públicos no son credenciales.
- URL de avatar: capacidad temporal firmada de5min para foto pública; no expone una credencial secreta permanente. El path incluye necesariamente una clave aleatoria y la query incluye firma/identificador técnico del firmante; la garantía no es ocultar todo path sino impedir acceso no firmado/caducado/alterado y nunca enviar la clave secreta S3.
- Errores se normalizan sin trazas/DTO/token. Logs productivos inspeccionados: arranque/estado genérico de PostgreSQL y categoría+correlación aleatoria para SMTP; no registran destinatario, token o excepción original. Pruebas de fallos SMTP verifican esta propiedad, no logs de infraestructura externa.
- Cliente: access, CSRF y enlaces de acción solo en memoria; refresh HttpOnly. Interceptor limita el envío de Bearer a API y operaciones protegidas, comprueba revisión de sesión al entregar respuestas y no reintenta mutaciones. Preferencia de tema es la única escritura localStorage productiva encontrada.
- Consultas inspeccionadas usan valores parametrizados; las interpolaciones SQL de lock interno no proceden de HTTP. No se encontraron sinks productivos `eval`, ejecución de comandos o `innerHTML`/bypass de Angular en los flujos revisados.

## 6. Resultados por categoría

| Categoría          | Casos ejecutados y observaciones                                                                                                                                                                                                                                                                                                                        | Resultado / confianza                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Autenticación      | No verificado, correo inexistente y contraseña incorrecta comparten401; no crean sesiones. JWT alterado, firma distinta, issuer, audience/contexto, origen, HS384/none, vencimiento y vida>15min rechazados en pruebas unitarias. Integración rechaza Bearer inválido y sesiones vencidas/revocadas                                                     | Satisfactorio; alta en escenarios probados                                         |
| Autorización       | Público sin correo/hash/id interno; propio exige sesión; cambio de correo solo por titular. Nuevo caso real intenta PATCH/PUT/DELETE sobre ruta ajena,7 campos prohibidos y redirección por query:404/422, ambos perfiles intactos                                                                                                                      | Satisfactorio; alta                                                                |
| CSRF/CORS          | Ausencia, firma/prueba alterada, cookie duplicada, expiración y contexto web/móvil aislados; otra familia, Origin/Bearer ausentes no producen efectos. CORS403 en origen ajeno; atributos Secure bajo configuración HTTPS probados unitariamente, no despliegue TLS real                                                                                | Satisfactorio; alta, con límite de despliegue                                      |
| Sesiones           | Rotación, mismo límite absoluto, dos refresh simultáneos sin dos éxitos, replay durable, respuesta perdida sin reutilización válida, logout idempotente/actual/global, expiración/aleatorio sin afectar familia ajena y access anterior rechazado                                                                                                       | Satisfactorio; alta                                                                |
| Navegador          | Single-flight, lock entre pestañas, falta de Web Locks, fallo sin retry, respuesta tardía invalidada,401 retira datos. Transporte controlado; Web Locks reales. No es aceptación real multitab nueva                                                                                                                                                    | Satisfactorio; alta para cliente controlado                                        |
| Contraseñas/tokens | Argon2id real/salts/exactitud Unicode y límite de concurrencia; hashes/TTL/consumo único/finalidad; confirmaciones/reset hermanos concurrentes; cambio/reset revocan sesiones y tokens pendientes. Nuevo caso real de email-change vencido/revocado/finalidad incorrecta/inexistente devuelve el mismo400, no cambia correo ni consume token            | Satisfactorio; alta                                                                |
| Privacidad         | Proyecciones propias/públicas, no refresh en JSON, no tokens persistidos en navegador, errores y logs SMTP sanitizados, enlace retirado antes de solicitudes y perfil público escapado. Patrones de secretos revisados sin hallazgos reales                                                                                                             | Satisfactorio; alta en flujos probados, media para revisión estática no exhaustiva |
| Abuso              | Rate limit general, límite IP/identidad de registro/login/recuperación, cooldown, bloqueo temporal, reintento tras ventana, respuestas anti-enumeración y Retry-After en429. X-Forwarded-For no evita límite en composición actual                                                                                                                      | Satisfactorio; alta; no prueba de carga/distribución                               |
| Concurrencia       | Registro por correo/username, edición username, confirmación de correo, reset/cambio de contraseña, refresh vs logout-all/reset, sustitución de avatares, revocación durante upload y publicación tras reserva vencida                                                                                                                                  | Satisfactorio; alta en intercalaciones ensayadas                                   |
| Almacenamiento     | MIME real/decodificación/recodificación, tamaños y límites, SVG/falso/truncado/animado inválidos, multipart extra y CSRF. S3 privado, anónimo/firma alterada/vencida403, aislamiento de bucket, path traversal y borrado idempotente. Fallos inyectados put/put-after/sign/remove/SQL, rollback y compensación conservan anterior o diario reintentable | Satisfactorio; alta local; no certifica R2                                         |

Los ensayos de expiración y algunas ventanas/counters se preparan con timestamps/contadores sintéticos exclusivamente en los fixtures o relojes unitarios; no esperan15min/24h/30d reales ni cambian el reloj del sistema. Los fallos de SMTP/SQL/S3 son inducidos sobre integraciones locales reales, no incidentes espontáneos de producción. Las pruebas concurrentes cubren intercalaciones concretas, no todos los órdenes posibles.

## 7. Inventario de ejecución

| Selección                                | Archivo(s)                                                                              | Correctas / seleccionadas |
| ---------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------: |
| Unitarias, HTTP controlado y contrato    | `tests/{app,registration,sessions,storage,identity-contract}.test.ts`                   |                     32/32 |
| Registro real                            | `tests/integration/registration.test.ts`                                                |                     13/13 |
| Sesiones reales                          | `tests/integration/sessions.test.ts`                                                    |                     21/21 |
| Perfiles/avatar/correo reales existentes | `tests/integration/profiles.test.ts`, antes de añadir las dos lagunas                   |                     17/17 |
| S3 real                                  | `tests/integration/storage.test.ts`                                                     |                       1/1 |
| Lagunas API dirigidas                    | Dos casos `S7-C:` nuevos del archivo de perfiles, selección `--test-name-pattern=S7-C:` |                       2/2 |
| UI/transportes dirigidos Web             | `e2e/identity.spec.ts`, cuatro casos anteriores y cuatro nuevos                         |                       8/8 |
| UI/transportes dirigidos móvil           | Misma selección distribuida                                                             |                       8/8 |
| Refuerzo final de contención multitab    | Solo ese escenario, Web y móvil                                                         |           1/1 por cliente |

**Backend:86/86 pruebas seleccionadas, de las que54 son de integración real. Navegador:8 escenarios distintos por cliente, más una repetición dirigida por cliente del refuerzo final.** No se suman Bloques A/B o S7-B-001 anteriores como ejecución nueva. No se calcula porcentaje de líneas/ramas: cobertura aquí significa matriz de amenazas/casos y revisión de flujos, no instrumentación de cobertura ni garantía absoluta.

Adiciones versionadas únicamente de pruebas: dos casos Backend en `profiles.test.ts` y cuatro canónicos Frontend en `client-tooling/identity.spec.ts` con sus dos copias. Se conservan las regresiones previas y no se cambia ninguna fuente productiva. El nuevo fixture de correo usa hashes y SQL parametrizado, IDs exactos y limpieza compartida; no añade esquema o funciones.

Calidad:

- Backend: lint, TypeScript estricto, build y formato del test modificado correctos. Una comprobación inicial señaló un array sin tipo explícito en el test nuevo; se anotó `unknown[]` sin cambiar su comportamiento y la comprobación final pasó. No fue un defecto productivo.
- Web/móvil: lint completo, formato completo, tipos de aplicación/E2E y builds correctos sobre las cuatro pruebas nuevas. Tras fortalecer el único test multitab se repitieron ese caso, lint y tipos de los tests, y se verificó la sincronización final; no se recompiló otra vez código productivo idéntico. La desincronización transitoria entre canónico y copias durante ese refuerzo se resolvió con la distribución existente, no sobrescribiendo el código de la corrección.
- Se conservan advertencias conocidas de bundle/NG0913; no se relajan presupuestos ni se cambian imágenes/temas.

## 8. Preservación y evidencias

Ambas ejecuciones Backend (principal y lagunas) terminaron PASS. Después de cada suite, las cinco tablas de identidad de la base aislada volvieron a0 filas. Las tres bases no usadas conservan digests/recuentos y valores/estado de secuencias; el bucket vuelve a su único objeto anterior con misma clave/tamaño/ETag. La secuencia propia de aceptación avanzó legítimamente, sin reiniciarse. Ningún objeto previo se descargó o borró.

Comprobación final: configuración pública Web/móvil sigue en API3000; puertos3006/4300/4301 cerrados. API3000 responde health correcto con PostgreSQL conectado; PostgreSQL5433, SMTP1025 y SeaweedFS8333 conservan sus listeners previos. AdminWeb permanece limpio; los HEAD de los tres repositorios y el índice sin cambios preparados permanecen intactos. Sync de identidad/diseño y diff-check correctos. Las dependencias, los temas y los dos formularios aprobados no se alteraron.

No se incorporan DSN, claves, tokens, cookies ni imágenes personales en el informe. La revisión usa capturas textuales sanitizadas; no se exportan estados de navegador, HAR, traces o vídeo. Archivos auxiliares y logs permanecen ignorados bajo Backend `.local/`:

- `stage7-block-c-run.mjs`: principal; `--gaps` selecciona exclusivamente los dos casos nuevos y repite las guardias de aislamiento/preservación.
- `reports/stage7-block-c-backend.json`, logs `stage7-block-c-{unit,registration,sessions,profiles,storage}.log`.
- `reports/stage7-block-c-gaps.json`, `stage7-block-c-profiles-gaps.log`.
- `reports/stage7-block-c-browser-{web,mobile}.log`, `stage7-block-c-refined-web.log` (fallo de arnés) y `stage7-block-c-refined-v2-{web,mobile}.log` (satisfactorios).
- `reports/stage7-block-c-quality-*`, `stage7-block-c-audit-*`, `stage7-block-c-outdated-*` y `stage7-block-c-tracked-exposure.json`.
- `reports/stage7-block-c-summary.json`: resumen sanitizado de recuentos, preservación, hashes aprobados, auditorías y configuración pública final.

## 9. Riesgos residuales y exclusiones

No se encontraron nuevas vulnerabilidades explotables comprobadas ni defectos bloqueantes en el alcance ensayado. No hay parche de seguridad pendiente de autorización por un hallazgo nuevo. Se mantienen **seis observaciones/límites informativos**, no seis vulnerabilidades:

1. **Servicios de producción/TLS:** R2 y SMTP externos, IAM/red, proxy, cookies Secure efectivas en HTTPS, logs/retención del proveedor y configuración desplegada no se certifican con SeaweedFS/SMTP local. Confianza alta en el comportamiento local, no evaluada en producción.
2. **Móvil nativo:** almacenamiento seguro Capacitor, Android/iOS, keychain/keystore, WebViews y builds nativos siguen pendientes de su fase; móvil aquí significa navegador. AdminWeb solo infraestructura/tema/modelos, no una identidad administrativa implementada.
3. **Compatibilidad de coordinación:** sin Web Locks se exige login explícito tras recargar y no se renueva automáticamente; BroadcastChannel ausente u otros motores de navegador no se ejercitaron aquí. No se añadió fallback que arriesgue replay.
4. **Capacidad y despliegue distribuido:** no se hizo DoS, prueba de carga o análisis estadístico de tiempos. Los contadores SQL son durables, pero limitadores HTTP de memoria y límites de procesamiento no equivalen a protección global entre múltiples réplicas. No se autoriza añadir infraestructura para solucionarlo en este bloque.
5. **Dependencias/gobierno:** actualizaciones disponibles y excepciones Angular/TypeScript continúan registradas; audit0 no prueba cadena de suministro segura. Protección de develop y advertencias visuales/bundle conocidas no se modifican aquí.
6. **Exhaustividad:** sin revisión de historial completo de Git, pentest externo o cobertura exhaustiva de ramas/intercalaciones. La contención multitab añadida es transporte controlado, no una nueva prueba E2E con refresh simultáneo en API real. Los módulos de torneos/resultados/permisos futuros no forman parte de Fase1 y no se declaran auditados.

**Puerta de avance: Bloque C verificado localmente y detenido para revisión del propietario.** Sin commits, push, fusiones o cambios en main; no Bloque D/Fase2. S7-B-001 y sus evidencias permanecen intactos.
