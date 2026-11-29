# Fase 1, Etapa 7 — Bloque B: recorridos funcionales reales

**Aceptación del propietario — 21/11/2026:** las verificaciones locales de los Bloques A–E quedan aceptadas en sus respectivos alcances, incluida la corrección mínima LF/OpenAPI. S7-D-001 continúa abierto, con severidad alta; las auditorías completas permanecen fallidas. La revisión de la excepción está prevista para el 24/11/2026, sin renovación automática. No existe conformidad técnica completa ni se autoriza publicación, integración o cierre definitivo de la Fase 1. Los estados y resultados anteriores se conservan como historial. La autorización posterior se limita a las notas documentales y los ocho commits locales en `feature/etapa-7-validacion`, sin push, PR, fusiones ni modificaciones de `main` o `develop`.

**Aprobación posterior:** el propietario aprobó expresamente el Bloque B y sus cuatro aceptaciones reales, RF-01 a RF-06 y la permanencia de S7-B-001 corregido. Autorizó únicamente iniciar Bloque C; no autorizó publicación, integración, Bloque D ni Fase 2. La ejecución de C se documenta por separado en `fase-1-etapa-7-bloque-c.md`. Las menciones de revisión pendiente de este informe conservan el estado histórico de la entrega anterior.

Fecha: 16/11/2026. **Estado vigente: recorridos completos del Bloque B satisfactorios en Web y móvil, pendientes de revisión del propietario.** El propietario aprobó la corrección local de S7-B-001 y autorizó reanudar únicamente Bloque B, sin publicación. No se inicia Bloque C ni se declara completada la Fase 1. Los apartados1–6 conservan el historial de la ejecución inicial detenida; el apartado7 documenta la corrección y su validación previa. Los resultados vigentes de la reanudación están en el apartado8.

## 1. Entorno y ejecución

- Candidato sin cambios funcionales: Backend718ba9c y Frontend873a328; AdminWeb no participa en estos recorridos de identidad.
- Se reutilizó exclusivamente la base `fcmatch_s7a_20261116_8bcf287d_test` y el rol aislado preparado en Bloque A. TEST_DATABASE_URL se cargó en memoria desde el archivo privado ignorado, sin imprimirla ni modificar .env.
- Servicios: API real del arnés en3006, PostgreSQL18.6 en5433, SMTP efímero real en loopback y SeaweedFS4.53 en8333. No se interceptaron respuestas por datos ficticios en los recorridos.
- Los navegadores son contextos efímeros, sin perfil personal, traces, HAR, vídeo, capturas o estado de autenticación persistido. Tokens/correos se conservan exclusivamente en memoria del arnés.
- La ejecución Web se inició primero con max-failures=1; móvil se programó después y no se inició al detenerse Web. No se repitieron baterías completas.
- Un intento inicial no llegó a ejecutar casos: el servidor de pruebas agotó120s al heredar el entorno dotenv del backend. Se corrigió la sonda local para no propagar variables/credenciales de Backend al proceso Frontend; el arnés sigue leyendo su propio .env con TEST_DATABASE_URL aislada. Arranque posterior correcto. No se atribuye la causa a una variable única ni a código de producción.

## 2. Resultados reales observados

| Criterio de Bloque B                                        | Web                                                                                                                                                                       | Móvil navegador |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Registro por interfaz y verificación con SMTP real          | Comprobado; usuario persistido inicialmente sin verificar, correo recibido por SMTP y verificación persistida                                                             | No ejecutado    |
| Denegar cuenta no verificada                                | Comprobado: UI permanece en acceso, login401 y cero familias de sesión activas en PostgreSQL                                                                              | No ejecutado    |
| Login, recarga y renovación                                 | Comprobado: perfil visible tras recarga, access renovado y generación refresh consumida en BD, manteniendo una familia activa                                             | No ejecutado    |
| Identificador público numérico y datos propios              | Perfil propio con ID de8dígitos; API pública devuelve identidad compatible, sin mostrar UUID anterior en Mi perfil                                                        | No ejecutado    |
| Edición persistida de liga                                  | Recorrido inicial FALLA: mensaje de éxito, pero liga en BD null. Diagnóstico posterior demuestra guardado correcto con carga terminada y pérdida de edición durante carga | No ejecutado    |
| Cambio real de username y conflicto insensible a mayúsculas | Complemento preparado, no alcanzado por la detención                                                                                                                      | No ejecutado    |
| Avatar: subida/lectura persistida/sustitución/eliminación   | Complemento preparado, no alcanzado                                                                                                                                       | No ejecutado    |
| Búsqueda, paginación, retorno y UUID                        | Complemento preparado, no alcanzado; no se reutiliza evidencia de Etapa6 como una ejecución nueva                                                                         | No ejecutado    |
| Cambio de correo y confirmación                             | No alcanzado                                                                                                                                                              | No ejecutado    |
| Recuperación y cambio de contraseña                         | No ejecutados tras la detención                                                                                                                                           | No ejecutado    |
| Logout actual/global y contextos independientes             | Complemento preparado, no alcanzado                                                                                                                                       | No ejecutado    |

Recuento: una aceptación Web fallida; la segunda aceptación existente de recuperación no se ejecutó. Una comprobación diagnóstica dirigida Web pasó porque **reprodujo el defecto esperado**, no porque aprobara el comportamiento. Móvil: cero casos ejecutados. No se presenta2/2, aceptación integral, seguridad aprobada ni resultado satisfactorio de Bloque B.

## 3. Defecto S7-B-001

**Clasificación:** defecto funcional de severidad media, bloqueante para aceptar RF-03 y cerrar Bloque B por pérdida silenciosa de la edición antes de guardar. No se ha demostrado una vulnerabilidad de seguridad ni pérdida de datos anteriores del usuario.

**Evidencia inicial:** el formulario recibió Liga de prueba, mostró Cambios guardados y la consulta directa a fcmatch.users devolvió league_name=null. Esta comprobación de persistencia no existía en el recorrido anterior, que se limitaba al mensaje.

**Diagnóstico acotado, con servicios reales:**

1. Crear y verificar una cuenta sintética por UI/SMTP e iniciar sesión.
2. Entrar en Editar perfil, esperar la respuesta own y el fin del spinner; guardar Liga persistida.
3. Confirmar que el PATCH lleva leagueName correcto, la API lo devuelve y PostgreSQL persiste el mismo valor. Este caso demuestra que el guardado completado después de cargar sí funciona.
4. Volver a Mi perfil y entrar de nuevo en Editar perfil. Retener temporalmente la entrega de la respuesta GET /users/me, obtenida con route.fetch de la API real, sin cambiar su status, cuerpo ni origen de datos. No se usa mock de perfil.
5. Mientras la respuesta sigue pendiente, comprobar que el campo y Guardar cambios están habilitados; escribir Edicion durante carga y comprobar que aparece en el campo.
6. Liberar la respuesta real: el campo vuelve a Liga persistida sin intervención del usuario. Guardar produce Cambios guardados y la base conserva Liga persistida, no la edición nueva.

**Causa confirmada en fuentes compartidas:** `FCMatch-Frontend/web/src/app/features/identity/account-form-page.ts` (y copia móvil idéntica): load establece loading y después reemplaza this.model con los datos remotos; los campos y el botón solo consideran busy, no loading. El perfil de sesión previo permite mostrar el formulario antes de terminar own. La llegada tardía sobrescribe el borrador. No se modificó ese archivo.

El fallo está demostrado dinámicamente en Web. Móvil comparte esa fuente, pero su impacto dinámico aún no se afirma como probado.

**Propuesta pendiente de autorización:** impedir edición y guardado mientras el formulario carga (incluida protección del manejador), conservar los estados de error/reintento y comprobar las reentradas de páginas cacheadas de Ionic. Añadir regresión que exija comportamiento seguro ante respuesta tardía en ambos clientes. La prueba diagnóstica actual describe el fallo y deberá convertirse en regresión del comportamiento correcto cuando se autorice la corrección. No aplicar el parche ni continuar los recorridos completos sin la decisión del propietario.

## 4. Pruebas complementadas, todavía no aprobadas en conjunto

Se amplió exclusivamente `FCMatch-Frontend/client-tooling/identity-real.spec.ts` y sus copias web/e2e y mobile/e2e, manteniendo los dos recorridos existentes y añadiendo diagnóstico dirigido. No se añadieron dependencias ni endpoints de observación a la API. Las observaciones SQL usan el rol aislado y la dependencia pg del checkout Backend mediante el runner explícito de pruebas; no son imports entre aplicaciones productivas.

Complementos:

- Consultas a BD para verificación de correo, liga, username, ID inmutable, estado de avatar y familias/generaciones de sesión.
- Username realmente modificado, conflicto de mayúsculas y relectura tras reload.
- Avatar mostrado y leído como bytes desde URL firmada real; comparación de contenido/clave tras reload, sustitución con otra imagen sintética y rechazo de las URLs antiguas después de borrar objetos.
  -25 usuarios sintéticos de búsqueda preparados para probar paginación real, cursor y retorno por flecha/navegador sin nuevas consultas y con scroll conservado. Esa creación no se alcanzó en la pasada fallida.
- Contextos independientes para distinguir logout actual/global y revocación por cambio/reset de contraseña; no alcanzados todavía.

Estos complementos no ejecutados requieren validación tras resolver el bloqueo; pasar lint no demuestra su aceptación. El formato, ESLint de las dos copias E2E y sincronización de las fuentes se comprobaron sin repetir checks/builds completos de aplicaciones intactas.

## 5. Limpieza y conservación de datos

Tras la aceptación fallida y tras el diagnóstico:

- El arnés confirmó limpieza de sus cuentas sintéticas. En la base aislada quedaron cero usuarios, sesiones, action_tokens, login_attempts y avatar_objects.
- No se reseteó la secuencia del ID público de la base aislada: los IDs consumidos por los fixtures no se reciclan.
- Recuentos/digests de las bases fcmatch, fcmatch_test y la base de reproducción del Bloque A, incluidas sus secuencias, coinciden antes y después de cada ejecución.
- El bucket test conserva exactamente su objeto previo (clave/tamaño/ETag sin cambios). No se borró ningún objeto ajeno ni se escribieron avatares en esta pasada.
- Se restauró exactamente public/config.json de ambos clientes; la API de revisión sigue configurada en3000. No se cambió .env.
- Los procesos efímeros del arnés y servidor de pruebas se cerraron. Servicios previos PostgreSQL/SMTP/SeaweedFS/API de desarrollo se conservan; no se crean servicios productivos nuevos.

Evidencias ignoradas por Git: Backend `.local/reports/stage7-block-b.json`, `stage7-block-b-web.log`, `stage7-block-b-diagnostic.json` y `stage7-block-b-diagnostic-web.log`. La sonda local `.local/stage7-block-b-run.mjs` fija el destino de prueba, separa entornos, ejecuta clientes secuencialmente, restaura configuración y comprueba preservación de datos/objetos. No imprimir el archivo privado de conexión ni adjuntar secretos a documentación.

## 6. Estado Git y puerta de avance

Backend y Frontend están en ramas locales feature/etapa-7-validacion para informes y pruebas, respectivamente. AdminWeb permanece intacta en develop. No hay cambios productivos, dependencias/migraciones nuevas, commits, push, PR nuevos o fusiones.

**Estado de la ejecución inicial: Bloque B no aceptado.** En ese momento el diagnóstico requería autorización para corregir el formulario compartido y después reanudar las aceptaciones Web/móvil. La corrección fue autorizada posteriormente y se documenta a continuación; reanudar los recorridos completos sigue pendiente. No se inicia Bloque C, Fase2 ni se modifica main. La aprobación del Bloque A permanece vigente.

## 7. Corrección autorizada S7-B-001 y verificación dirigida

El propietario autorizó una corrección mínima en Web y móvil, incluyendo la guardia de guardado, respuestas tardías, error/reintento y confirmación real del PATCH. No autorizó publicar, fusionar ni continuar el resto de aceptaciones. Se conservan los commits base Backend718ba9c y Frontend873a328; las pruebas siguientes corresponden a ese Frontend **más el parche local no comprometido**, no al SHA sin cambios.

### Implementación

Única fuente productiva modificada: Frontend `web/src/app/features/identity/account-form-page.ts`, distribuida a su copia móvil. No hay cambio de API, Backend, SQL, migraciones, dependencias, rutas, temas, logos o estilos.

- Nuevo estado interno ready: solo se activa tras recibir own y asignar el modelo inicial. Los campos y acciones mutantes quedan bloqueados mientras carga, falta preparación o hay una operación pendiente. Incluye Guardar, archivo/cambiar foto y quitar foto; Cancelar y la navegación mantienen su patrón existente.
- save comprueba disponibilidad antes de validar y otra vez antes de emitir la mutación. Una invocación programática durante carga/error no envía PATCH ni programa un guardado posterior.
- Una carga repetida o un ionViewWillEnter duplicado no reconsulta cuando existe un borrador preparado. Al abandonar se invalida la versión de visita antes de terminar la transición Ionic, se limpia la preparación y se descartan respuestas antiguas. Se comprueba también la revisión de sesión.
- Respuestas de carga y acciones abandonadas no actualizan modelo, perfil de sesión, error, éxito ni busy/loading de una visita nueva.
- El fallo de carga conserva el mensaje español y Reintentar; no habilita edición o guardado de datos incompletos.
- Cambios guardados se muestra solo después del PATCH confirmado y coherente con username/liga enviados y con el borrador vigente. Respuesta divergente produce un error claro sin éxito; error HTTP conserva el borrador sin confirmación. Un nuevo input borra el éxito anterior.
- Las otras variantes del mismo componente conservan comportamiento y diseño, con la misma protección de preparación inicial y descarte de acciones obsoletas.

Decisión local: Frontend DT-017. Se mantiene el mecanismo de Signal Forms existente; no se añade lógica de negocio o autorización al cliente.

### Pruebas dirigidas controladas

`client-tooling/identity.spec.ts` añade cinco escenarios por tema, distribuidos a ambos clientes:

1. Carga inicial retrasada: campos/guardar/avatar bloqueados, llamada directa a save sin PATCH, carga completa antes de habilitar; load/entrada repetidos preservan borrador; éxito solo después de respuesta y se retira al seguir editando.
2. Carga fallida y reintento: sin datos editables ni guardado programático; recuperación correcta; PATCH503 conserva borrador y no muestra éxito.
3. GET de una visita abandonada no sobrescribe el borrador ni modifica el estado de una nueva visita.
4. PATCH200 con contenido divergente no confirma los cambios ni reemplaza el borrador.
5. PATCH de visita abandonada no muestra éxito ni reemplaza la edición nueva.

Selección ejecutada: esos10 casos más9 regresiones de edición/correo/contraseña, apariencia y ancho del editor. **Web19/19 y móvil19/19**, ambos temas; sin fallos. Son pruebas controladas de UI/transporte, no aceptación de servicios reales.

### Regresión real acotada al defecto

El diagnóstico anterior se convirtió en `S7-B-001: regresión real de carga inicial y guardado de perfil`, ejecutado secuencialmente una vez por cliente con el mismo arnés y base aislada del Bloque A. Solo registra/verifica/inicia sesión en una cuenta sintética para llegar al formulario; no ejecuta los otros recorridos pendientes.

**Web1/1 y móvil1/1, correctas.** En ambos:

- Guardado inicial completado tras la carga: el contenido del PATCH y la respuesta coinciden con PostgreSQL.
- Nueva entrada con GET real retrasado mediante passthrough, sin sustituir su cuerpo: campo y botón deshabilitados, submit DOM programático no emite PATCH y BD conserva lo anterior.
- Tras liberar la respuesta real se habilita la edición; el valor nuevo se guarda y permanece en interfaz y PostgreSQL después de reload.

Evidencia: Backend `.local/reports/stage7-block-b-s7-fix.json` y logs `stage7-block-b-s7-fix-{web,mobile}.log`, ignorados por Git. La sonda local se invoca con --s7-fix para seleccionar exclusivamente esta regresión. Los resultados iniciales fallidos y el diagnóstico anterior se conservan en sus archivos separados.

### Calidad y preservación

- Lint, estilo de colores, formato y TypeScript estricto de aplicación pasan en ambos clientes; builds Angular y comprobación estricta de plantillas correctos.
- También se comprobaron estáticamente los dos archivos E2E de cada cliente. TypeScript6 requiere --ignoreConfig al proporcionar archivos explícitos. Web no instala @types/node en su raíz: para esa comprobación adicional puntual se usaron únicamente los tipos Node ya instalados en Backend mediante --typeRoots, sin añadir dependencias/configuración ni imports productivos. Móvil resolvió sus tipos existentes directamente.
- El primer format:check detectó CRLF de core.autocrlf en archivos intactos tras el checkout. Se normalizaron solo finales de línea de textos cuyo contenido normalizado era idéntico a HEAD; no se cambió Git config ni se generaron cambios versionados ajenos al parche. Formato final y sync-design/sync-identity pasan.
- Advertencias previas de bundle inicial y NG0913 permanecen visibles. El módulo lazy del formulario crece por las guardias; no se alteran budgets para esconderlo.
- Tras cada regresión real quedaron0 filas en las cinco tablas de la base aislada. Las otras tres bases y secuencias, y el objeto previo del bucket test, permanecen idénticos antes/después. No se reinició la secuencia propia ni se reciclaron IDs de fixtures.
- Configuración pública restituida a API3000; procesos efímeros cerrados. No hay pruebas nativas, CI remoto nuevo ni baterías completas repetidas.

**S7-B-001: corregido y verificado localmente, pendiente de revisión del propietario y publicación futura. Bloque B integral sigue incompleto. Detenerse y esperar autorización para reanudar sus recorridos; no Bloque C/Fase2/main.**

## 8. Reanudación autorizada y resultados completos del Bloque B

### Autorización y entrega comprobada

El propietario aprobó expresamente S7-B-001 y sus verificaciones y autorizó reanudar los recorridos pendientes con ese código, conservando corrección y regresiones. Se ejecutaron únicamente las dos aceptaciones completas existentes por cliente, primero Web y después móvil, contra la API real, PostgreSQL, SMTP efímero local y SeaweedFS. No se realizaron cambios adicionales en fuentes productivas ni en las pruebas versionadas durante esta reanudación.

Bases de código: Backend718ba9c y Frontend873a328 más el parche local de S7-B-001 aprobado, sin commit. La sonda verificó antes de ejecutar que el formulario conservaba SHA-256905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775. La copia móvil y las fuentes/pruebas compartidas se verifican con sync-identity; no se descartó ni sobrescribió ninguna regresión.

La opción local --resume excluye el diagnóstico histórico y la regresión real específica S7-B-001, ya aprobada en ambos clientes. No se repitieron las19 pruebas dirigidas por cliente, los builds, el Bloque A o las baterías completas de módulos intactos. Registro y acceso se ejecutan dentro de cada recorrido como precondiciones reales necesarias sobre cuentas nuevas, no como una repetición independiente de sus baterías anteriores. Recuperación respetó el cooldown real de correo de60s, sin alterar relojes ni límites.

### Resultados de ejecución

| Cliente                        | Recorridos completos seleccionados                                                          | Resultado                      | Duración de Playwright |
| ------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------ | ---------------------- |
| Web Cliente, puerto4300        | Identidad/perfil/avatar/búsqueda/correo/sesiones/contraseña y recuperación/restablecimiento | **2/2 correctos**, cero fallos | Aproximadamente1,9min  |
| Móvil en navegador, puerto4301 | Mismos recorridos reales, ejecutados después de cerrar Web                                  | **2/2 correctos**, cero fallos | Aproximadamente1,9min  |

Estos son cuatro casos integrales, no cuatro comprobaciones aisladas: contienen las aserciones de interfaz, respuesta API, PostgreSQL y lectura de objetos descritas abajo. La regresión dedicada anterior1/1 por cliente y las19/19 dirigidas por cliente mantienen su evidencia separada; no se contabilizan como nuevas ejecuciones de este paso. AdminWeb no recibe recorridos de identidad de usuario final ni se adelantan funciones de Fase10.

### Matriz RF-01 a RF-06 — evidencia en ambos clientes

| Requisito                                    | Evidencia real observada                                                                                                                                                                                                                                                                                                     | Resultado |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| RF-01 Registro e inicio de sesión            | Registro UI persiste usuario; login de cuenta no verificada401 y cero familias activas; tras verificar, acceso correcto y perfil visible                                                                                                                                                                                     | Cumplido  |
| RF-02 Verificación y recuperación por correo | SMTP local entrega enlaces recibidos en memoria; verificación persiste fecha; recuperación/restablecimiento cambia hash, revoca sesión independiente y no inicia sesión automáticamente; acceso posterior con nueva contraseña                                                                                               | Cumplido  |
| RF-03 Perfil, unicidad, ID, liga y avatar    | Liga guardada coincide con BD; conflicto de username en mayúsculas409 sin cambiar el anterior; cambio real de username persiste tras reload y conserva ID público. Avatar se muestra, se lee como bytes reales, persiste tras recarga, se sustituye por otro contenido/clave y se elimina; diario técnico y perfil coinciden | Cumplido  |
| RF-04 Búsqueda y perfil público              | Búsqueda unificada por username e ID, etiqueta Tú,26 resultados en dos páginas20+6, cursor de consulta enviada, regreso por flecha y navegador conserva resultados/borrador/scroll<=5px sin refetch. Invitado accede por número y UUID público anterior sin mostrar correo privado ni UUID en la interfaz nueva              | Cumplido  |
| RF-05 Cambio de correo verificado            | Dirección anterior permanece en UI/BD y destino todavía no figura como correo del usuario antes de confirmar. Tras enlace SMTP y confirmación, cambia el correo en la misma identidad y el anterior deja de ser su dirección                                                                                                 | Cumplido  |
| RF-06 Cierre actual/global                   | Tres contextos independientes generan tres familias. Logout de uno invalida su access previo, deja dos familias y los otros accesos siguen operativos. Logout global deja cero familias activas, rechaza access previos y fuerza acceso al recargar el contexto independiente; pestaña hermana también sale                  | Cumplido  |

Comprobaciones funcionales transversales ejecutadas:

- Recargar sesión renueva el access y deja una generación refresh consumida en PostgreSQL, sin crear una segunda familia por esa recarga.
- Cambio de contraseña exige la actual en el recorrido, cambia el hash y revoca familias/access de otro contexto; el nuevo acceso funciona con la nueva contraseña.
- Recuperación realiza la misma comprobación de cambio de hash, cero raíces activas y access previo rechazado desde un contexto que estaba autenticado.
- Cookies refresh observadas como HttpOnly/SameSiteStrict y Path restringido; almacenamiento del navegador sin claves de tokens persistidos (solo preferencia de tema permitida). No se afirma con estas aserciones una auditoría integral de seguridad, reservada a Bloque C.

### Evidencia reforzada de avatares y búsqueda

La aceptación no se limita a Foto actualizada ni a HTTP200. Obtiene el avatar desde la API, comprueba que su URL firmada corresponde a la clave activa en users/diario, descarga bytes reales de SeaweedFS y verifica imagen cargada en UI. Tras reload conserva clave y digest de contenido. La sustitución usa una segunda imagen sintética de dimensiones diferentes: cambian clave y digest, y la URL del objeto retirado devuelve404. Tras quitar foto, users.avatar_key y avatar en API quedan null, desaparece la acción de quitar y la URL retirada devuelve404.

Para probar paginación sin registrar26 cuentas por UI, cada recorrido prepara25 usuarios sintéticos adicionales exclusivamente en la base aislada, con la contraseña ya hasheada de su propia cuenta de prueba. Se eliminan por sus IDs exactos al finalizar; no son cuentas reales ni se presentan como25 registros UI. Las solicitudes de búsqueda y el cursor se observan sin interceptar sus respuestas. El perfil público también se abre en contexto invitado independiente y mediante UUID legado.

### Confirmación de S7-B-001

La corrección y todas sus pruebas permanecen intactas y aprobadas. En los recorridos completos la edición de liga antes fallida ahora se confirma con UI, API y PostgreSQL; la edición real de username y su recarga también pasan. No reapareció sobrescritura ni éxito falso. El SHA del formulario conserva exactamente el valor del parche aprobado y la copia móvil es idéntica. La prueba específica de carga retrasada no se volvió a ejecutar innecesariamente.

### Limpieza y estado final

- Tras cada cliente, users, sessions, action_tokens, login_attempts y avatar_objects de la base aislada quedaron en0. El arnés y las aserciones posteriores confirmaron la limpieza; solo se eliminaron fixtures de esta ejecución.
- Las bases anteriores fcmatch/fcmatch_test y la base de reproducción del Bloque A conservan sus recuentos/digests y estados de secuencias. La secuencia de la base aislada avanzó por sus cuentas sintéticas y no se reinició ni se reciclaron IDs.
- El bucket de prueba vuelve a su único objeto anterior, con la misma clave/tamaño/ETag; no quedan avatares de esta ejecución. No se leyó ni eliminó el contenido del objeto ajeno.
- Configuración pública de ambos clientes restaurada a API3000; .env y credenciales intactos. API3006 y servidores4300/4301 cerrados; servicios de desarrollo anteriores conservados.
- Sin screenshots, traces, HAR, vídeos, cookies o tokens exportados. Las evidencias locales sanitizadas quedan ignoradas por Git.

### Evidencias y puerta de avance

Ejecución local: desde Backend, Node con .env y `.local/stage7-block-b-run.mjs --resume`. La conexión de prueba se carga únicamente en memoria desde el archivo privado del Bloque A; no copiarla a comandos públicos, documentación o Engram.

Archivos ignorados: `.local/reports/stage7-block-b-resume.json`, `stage7-block-b-resume-web.log` y `stage7-block-b-resume-mobile.log`. El JSON registra ambos exitCode0, limpieza verdadera, cuentas finales0, integridad de datos/objetos anteriores y hash del parche. Los informes iniciales fallidos y del diagnóstico/corrección se conservan separados.

**Defectos abiertos de aceptación funcional del Bloque B: ninguno conocido tras esta ejecución.** S7-B-001 corregido, verificado y aprobado localmente por el propietario; pendiente únicamente de una publicación futura autorizada. Observaciones ya conocidas: NG0913/bundles, R2/SMTP externos, validación nativa, dependencias/protección de develop, sin ampliar alcance para resolverlas aquí.

**Criterios funcionales del Bloque B cumplidos en Web y móvil navegador. Pendiente revisión del propietario.** No quedan casos funcionales seleccionados pendientes en este bloque; la revisión de seguridad ampliada y restantes bloques de Etapa7 no se sustituyen ni se consideran ejecutados. No hay commits, push o fusiones; main, Bloque C y Fase2 no se modifican/inician. Detenerse aquí.
