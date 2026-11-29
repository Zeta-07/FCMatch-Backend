# Fase 1, Etapa 7 — Bloque D: clientes, accesibilidad y regresiones

**Cierre formal autorizado por el propietario — 26/11/2026:** S7-D-001 queda **cerrado por retirada oficial de GHSA-fc5q-39xc-vjpf, sin parche local**, con cinco auditorías completas archivadas aprobadas (cero avisos, exit 0, incluyendo dev) y 32/32 artefactos íntegros. Véase [cierre del 26/11/2026](cierre-s7-d-001-2026-11-26.md). `picomatch@4.0.7` permanece sin cambios; la severidad alta es antecedente histórico, no una rebaja silenciosa ni un hallazgo abierto actual. La excepción aprobada el 17/11 y su revisión del 24/11 se conservan sin renovación. El texto siguiente y las auditorías fallidas del 17/11 se mantienen como historial; sus estados abiertos y criterio de parche no son el dictamen actual, que responde a esta vía alternativa expresamente aprobada. No se cierran Fase 1/Fase 2 ni se concede conformidad integral o permiso de producción/publicación/integración. Sin cambios de dependencias/locks/umbrales/workflows ni commits, push, PR o merge.

**Aceptación del propietario — 21/11/2026:** las verificaciones locales de los Bloques A–E quedan aceptadas en sus respectivos alcances, incluida la corrección mínima LF/OpenAPI. S7-D-001 continúa abierto, con severidad alta; las auditorías completas permanecen fallidas. La revisión de la excepción está prevista para el 24/11/2026, sin renovación automática. No existe conformidad técnica completa ni se autoriza publicación, integración o cierre definitivo de la Fase 1. Los estados y resultados anteriores se conservan como historial. La autorización posterior se limita a las notas documentales y los ocho commits locales en `feature/etapa-7-validacion`, sin push, PR, fusiones ni modificaciones de `main` o `develop`.

**Aprobación posterior, 18/11/2026:** el propietario aprueba los resultados funcionales y de accesibilidad local de D con reserva expresa por S7-D-001, sin conformidad técnica completa o cierre definitivo de Fase1, y autoriza únicamente Bloque E. El informe `fase-1-etapa-7-bloque-e.md` registra esa revisión. Se conservan a continuación los resultados y estados históricos de D; sus solicitudes de revisión quedan satisfechas solo en ese alcance local condicionado.

Fecha: 17/11/2026. **Comprobaciones funcionales locales pendientes de D finalizadas; informe consolidado pendiente de revisión del propietario.** S7-D-002 corregido y aceptado expresamente por el propietario, con regresiones finales satisfactorias en ambos temas. Los siete casos pendientes pasan. **S7-D-001 sigue abierto/alta y las auditorías completas siguen fallidas**: no se declara cierre técnico completo, CI satisfactorio, producción autorizada o Fase1 completada. Sin commits, push, fusiones o Bloque E. Los apartados1–9 conservan el historial de las sucesivas detenciones y autorizaciones; el **apartado10** es el resultado consolidado vigente.

## 1. Resumen y alcance

| Tipo de hallazgo                                                         | Resultado                  |
| ------------------------------------------------------------------------ | -------------------------- |
| Defecto funcional bloqueante comprobado en los clientes ensayados        | 0                          |
| Aviso de dependencia de severidad alta que bloquea el control de calidad | **1 aviso raíz: S7-D-001** |
| Explotación de ese aviso en la API demostrada                            | No                         |
| Cambios de producción aplicados                                          | 0                          |

Se verifican Web Cliente y móvil **en Chromium de escritorio con tamaños móviles**, no aplicaciones nativas. AdminWeb se limita a `/sistema`, conexión/reintento, temas, marca, modelos y compilación. No se implementa autenticación administrativa o funcionalidad de Fase10.

Bases: Backend `718ba9c`, Frontend `873a328`, AdminWeb `ef6c863`, con los cambios locales aprobados de B/C conservados. Backend/Frontend continúan en `feature/etapa-7-validacion`; AdminWeb se coloca en una rama local del mismo nombre antes de modificar exclusivamente sus pruebas. No se realizan commits en ninguna rama.

## 2. Método y separación de evidencia

- **Transporte controlado:** `identity.spec.ts` existente, excluyendo solo los cuatro casos de coordinación S7-C ya aprobados, más doce casos S7-D nuevos por cliente. Las respuestas de identidad son sintéticas; no se presentan como aceptación del backend.
- **Servicio real de infraestructura:** `createApp` y PostgreSQL de la base aislada, API temporal3007, únicamente health y sin módulos de identidad. Web/móvil usan `/estado`; AdminWeb `/sistema`. No se escribe en BD mediante esas comprobaciones. El test de fallo de conexión aborta deliberadamente una petición y después reintenta contra el servicio real: es evidencia mixta, no una caída espontánea de PostgreSQL.
- **Regresión real de identidad:** una ejecución dirigida de S7-B-001 por cliente, API3006, PostgreSQL aislado, SMTP efímero y SeaweedFS, con el arnés anterior y evidencia separada del Bloque B. GET inicial retenido mediante passthrough real, no sustituido por un cuerpo ficticio.
- **Accesibilidad:** inspección automatizada con roles/nombres, foco/teclado, atributos, geometría, estilos calculados y zoom CSS; inspección visual puntual de capturas del editor móvil claro/oscuro y de infraestructura. No es una certificación WCAG ni una prueba de lector de pantalla.
- **Referencias visuales:** no se ejecutan actualizaciones de snapshots ni se alteran las referencias de Etapa6. Las capturas generadas son evidencias de ejecución, no nuevas referencias aprobadas ni una comparación pixel-a-pixel completa.

## 3. Ejecuciones satisfactorias antes de la detención

| Selección                                             |       Web | Móvil navegador |                     AdminWeb |
| ----------------------------------------------------- | --------: | --------------: | ---------------------------: |
| Regresiones existentes de identidad, sin S7-C         |     63/63 |           59/59 |                    No aplica |
| Casos S7-D añadidos de identidad/accesibilidad/matriz |     12/12 |           12/12 |                    No aplica |
| Infraestructura existente y ampliada                  |       8/8 |             8/8 | 6/6 iniciales +2/2 contraste |
| Regresión real S7-B-001                               |       1/1 |             1/1 |                    No aplica |
| **Total ejecutado satisfactorio**                     | **84/84** |       **80/80** |                      **8/8** |

No hubo fallos de las172 pruebas de navegador seleccionadas. Las auditorías de dependencias sí fallan y no se incluyen engañosamente como pruebas satisfactorias. No se suman resultados de B/C anteriores a estas ejecuciones nuevas.

### Clientes y sesiones

- Las seis rutas privadas (`/perfil`, `/buscar`, `/ajustes`, `/editar-perfil`, `/cambiar-correo`, `/cambiar-contrasena`) redirigen a acceso cuando refresh devuelve401 y no llegan a consultar el perfil privado. El perfil público permanece accesible y no muestra correo.
  -401 en una lectura protegida elimina datos propios y solicita acceso sin reintentar la operación; el fallo de renovación tampoco genera reintentos automáticos.
- Logout actual y confirmación de logout global, retirada de datos privados visibles, ausencia de tokens en almacenamiento persistente y nuevo login pasan con transporte controlado. El caso nuevo atraviesa búsqueda/perfil público/retorno/ajustes y cierra sesión conservando navegación Ionic, no solo recargando para ocultar estado antiguo.
- Enlaces de acción: el fragmento se elimina antes de configuración/navegación, no hay token en URL de peticiones o Referer y la acción exige confirmación explícita. Preferencia de tema es la única clave permitida en localStorage; sessionStorage queda vacío en los casos comprobados.
- Retorno desde perfil por flecha y navegador conserva texto borrador, resultados, consulta enviada, cursor y scroll con tolerancia<=5px; no hace refetch inadvertido. Las pruebas comprueban el cursor de la siguiente página después de volver.
- **S7-B-001 preservado:** diez regresiones controladas por cliente (cinco escenarios por tema) y una regresión real por cliente pasan. Guardado durante carga no envía PATCH; tras cargar se guarda y el valor coincide con PostgreSQL después de reload. Se conservan las pruebas de respuesta abandonada, fallo/reintento y PATCH divergente.

### Accesibilidad

- Foco inicial en título; secuencia Tab usuario→correo→contraseña→mostrar/ocultar→enviar, con `has-focus` del campo activo y elemento en viewport. Enter/Space operan mostrar/ocultar y los controles de tema; `aria-pressed` se actualiza.
- Etiquetas, nombres accesibles españoles, errores `aria-invalid`/`aria-describedby`, iconos decorativos ocultos y estado de navegación activo se comprueban con los casos existentes y los nuevos.
- Objetivos de controles/links del registro e infraestructura: mínimo24×24 CSSpx en los elementos medidos, acorde con el umbral AA de tamaño mínimo usado en esta inspección. Los casos existentes verifican44×44 para volver y tema en las cabeceras. No se afirma que todos los controles de todas las vistas midan44×44 ni que se midiera cada objetivo posible.
- Contraste: textos y controles de búsqueda, combinaciones de tokens de texto/bordes/acciones y estilos calculados de textos y botones nativos de infraestructura (incluido el shadow DOM de Ionic), en ambos temas. Umbrales4,5:1 para los textos medidos y3:1 para el borde medido. No se incluye un barrido exhaustivo de todos los estados hover/focus/error o píxeles antialiasados.
- Reflujo a320px y zoom **CSS** al200% desde1280px sin desbordamiento del contenedor comprobado. No equivale a zoom nativo del navegador, ampliación del sistema ni text-only zoom; estos permanecen no verificados.
- La visibilidad del foco se cubre parcialmente mediante activación/posición de foco, clase de Ionic y reglas `:focus-visible` existentes; no se certifica el contraste o área de cada indicador de foco en todos sus estados.

### Resoluciones, temas e identidad visual

- Matriz nueva: **13 vistas ×4 anchos (320/390/768/1280) ×2 temas por cliente**, empaquetada en ocho tests de recorrido por cliente. Comprueba título visible, ausencia de desbordamiento horizontal del documento/main y límites de campos visibles. Las26 comprobaciones visuales existentes por cliente se mantienen, no se sustituyen.
- Editor: ancho útil en móvil a320/360/390/768px, inputs dentro de viewport, guardado disponible después de cargar; además la matriz cubre1280px. No cambia el layout aprobado.
- Tema oscuro sin preferencia y claro persistido se verifican con la carga de `config.json` retenida, antes de que Angular renderice `app-root`; favicon ya corresponde al tema. Esto prueba orden de inicialización, no una medición óptica del primer píxel pintado.
- Tema dinámico y persistencia tras reload, logo/favicon por tema, dimensiones/proporciones originales y carga de imagen pasan. Las seis copias PNG de los clientes son byte a byte idénticas a sus dos originales oficiales.

### AdminWeb

`/sistema` conecta con health/PostgreSQL real, maneja fallo controlado y reintento, alterna/persiste tema, presenta logo/favicon y funciona con teclado a los cuatro anchos y zoom CSS. Sus ocho tests pasan. Lint, tipos de aplicación/E2E y build pasan en esta ejecución; los dos tests de contraste añadidos posteriormente se ejecutaron satisfactoriamente pero no se repitió después la comprobación estática final al detenerse por S7-D-001.

Los modelos de los tres clientes son iguales al normalizar únicamente CRLF/LF. AdminWeb tiene1112 líneas CRLF por su checkout y Web/móvil LF; el primer comparador de bytes lo señaló, y la comparación normalizada confirmó contenido idéntico, sin modificar las fuentes para ocultar la diferencia. El build de AdminWeb compila esos modelos. No se implementan guards o inicio de sesión administrativos.

## 4. S7-D-001 — Dependencia de desarrollo afectada y auditoría en rojo

**Estado:** abierto, sin corrección. **Severidad del aviso externo:** alta. **Confianza:** alta en presencia/versiones afectadas y fallo de auditoría; no se ha demostrado explotabilidad en la API.

Fuente consultada el17/11/2026: [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf), CVE-2026-112366, ReDoS por patrones extglob repetidos de una sola rama. El aviso se publicó anteriormente y fue revisado/actualizado el17/11; no se afirma que se publicara por primera vez hoy. La ficha afecta `picomatch <=4.0.7` y, al consultarla, no declara una versión corregida.

Los cuatro lockfiles incluyen `node_modules/picomatch`, versión **4.0.7**, marcada `dev:true`. `npm audit --json` devuelve:

| Aplicación | Entradas afectadas altas, incluyendo propagación a dependientes | Exit |
| ---------- | --------------------------------------------------------------: | ---: |
| Backend    |                                                               9 |    1 |
| Web        |                                                              21 |    1 |
| Móvil      |                                                              21 |    1 |
| AdminWeb   |                                                              21 |    1 |

Son entradas del grafo por **un mismo aviso raíz**, no72 vulnerabilidades distintas. La consulta del16/11 del Bloque C reportó0; se conservan ambos juegos de evidencias y sus fechas.

### Alcanzabilidad y criterio de detención

- Cadena observada: herramientas de desarrollo/build/lint, como tinyglobby/fdir y TypeScript-ESLint/Angular/Vite/stylelint. No se encontraron imports de picomatch/tinyglobby/fdir en las fuentes de API ni en las fuentes del cliente revisadas.
- `npm audit --omit=dev` del Backend devuelve **0 vulnerabilidades y exit0**. No se prueba una vía para que un usuario remoto de FCMatch entregue patrones glob arbitrarios a esta dependencia. No se ejecutó un payload DoS ni se presenta una explotación demostrada.
- Aun así, el control de auditoría completa que exige el proyecto falla; CI declara `npm audit --audit-level=low`. Sin una solución o excepción expresamente decidida, no es honesto declarar todas las puertas de calidad en verde o cerrar D como satisfactorio.
- Se detiene D por esta **puerta de calidad/dependencias bloqueada**, no por afirmar una caída de la API o una regresión del formulario.

### Diagnóstico y propuesta sin aplicar

La comprobación inicial de versiones/auditoría de las cuatro aplicaciones agotó el tiempo de la orden después de obtener Backend/Web. Se completó únicamente el diagnóstico de móvil/AdminWeb y la separación de producción, con timeout de red acotado. No se reanudaron más validaciones de D después de confirmar el bloqueo.

Las sugerencias automáticas de npm incluyen bajar TypeScript-ESLint o Angular CLI a líneas antiguas; **no se ejecutó `audit fix`, no se hizo downgrade ni se modificaron manifiestos/lockfiles**. Se solicita autorización para investigar una remediación mínima y compatible, contrastando upstream/registro antes de proponer una versión, override o cambio. Si no existe versión estable corregida, corresponde al propietario decidir el siguiente paso; no se da por aceptada una excepción ni se suprime el aviso.

## 5. Preservación y servicios

- Comparación final de144 archivos productivos/recursos/migraciones inventariados: **0 cambios de bytes**. Los dos formularios de S7-B-001 mantienen el hash aprobado `905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775`. No cambian temas, logos, rutas, API, modelos o funcionalidades.
- Cambios nuevos versionables de D: solo tests de identidad e infraestructura canónicos y sus copias, además de documentación. Las fuentes y regresiones previas de B/C se conservan; no hay cambios preparados en el índice.
- Tras cada regresión real, las cinco tablas aisladas quedan en0 filas. Las otras tres bases conservan digests/recuentos y secuencias; el objeto previo de SeaweedFS conserva clave/tamaño/ETag. La secuencia propia avanza legítimamente sin reiniciarse.
- Al iniciar solo se observó PostgreSQL. Durante la sesión reaparecieron servicios de desarrollo3000/1025/8333 ajenos a la sonda D. El intento propio de iniciar SeaweedFS encontró el master ocupado y terminó; la regresión utilizó el servicio local disponible. Ese intento no cambia credenciales/configuraciones ni borra objetos. Los procesos ajenos no se detienen ni se atribuye su inicio al agente.
- La API temporal health3007 se cierra tras las comprobaciones; APIs/servidores efímeros3006/4300/4301/4302 quedan cerrados. Al finalizar siguen PostgreSQL5433 y los servicios de desarrollo3000/1025/8333. La terminación explícita del proceso temporal produce exit1 de su shell de larga duración, no un fallo de los tests de health.
- Configuración pública de los tres clientes restituida a API3000. Las credenciales no se imprimen ni se copian al informe. Perfiles de navegador efímeros; sin exportar cookies, tokens, HAR o traces.

## 6. Evidencias y comprobaciones pendientes

Artefactos ignorados bajo Backend `.local/reports/`:

- `stage7-block-d-controlled-{web,mobile}.log`:63/59 regresiones anteriores.
- `stage7-block-d-extra-{web,mobile}.log`:12 pruebas añadidas por cliente.
- `stage7-block-d-infrastructure-{web,mobile,admin,admin-contrast}.log`: infraestructura real, fallos controlados, temas y accesibilidad.
- `stage7-block-d-real.json`, `stage7-block-d-real-{web,mobile}.log`, `stage7-block-d-real-run.log`: regresión dirigida real, limpieza y preservación. No sobrescribe los artefactos de B.
- `stage7-block-d-source-baseline.json`, `stage7-block-d-summary.json`: hashes/datos sanitizados, modelos y estado STOPPED_PENDING_OWNER.
- `stage7-block-d-audit-*`, `stage7-block-d-picomatch-*`: aviso y grafo de dependencias; `stage7-block-d-audit-production-diagnostic.json`: Backend sin desarrollo.
- `stage7-block-d-quality-admin.log`, `stage7-block-d-health.log`, `stage7-block-d-storage.log`: calidad parcial y arranque/cierre de servicios.
- `stage7-block-d-infrastructure-captures/`:18 capturas de infraestructura/marca archivadas (seis por cliente); no son nuevas referencias visuales.

Las capturas generadas no actualizan referencias de Etapa6. Los resultados de accesibilidad dependen de aserciones y mediciones explícitas, no de inferir conformidad completa por una captura sin anomalías.

**Pendientes por la detención:** resolución/decisión sobre S7-D-001; comprobaciones finales de lint/tipos/build de Web/móvil y de los últimos tests compartidos; revisión consolidada del diff y cierre de D. Los resultados anteriores no se borran ni se repetirán indiscriminadamente al reanudar.

**No verificado:** lector de pantalla, navegación asistida real, otros motores/navegadores, zoom nativo/text-only, estado de cada indicador de foco/hover y contraste de cada combinación posible, comparación visual pixel-a-pixel de todas las vistas, Android/iOS/almacenamiento nativo, producción R2/SMTP/TLS. Estos límites no se convierten en funcionalidades añadidas o defectos demostrados.

**Detenerse y solicitar autorización antes de corregir S7-D-001 o reanudar D. No Bloque E/Fase2, commits, push o fusiones.**

## 7. Reanudación expresamente autorizada bajo excepción temporal

### Registro formal de S7-D-001

| Campo                        | Registro vigente                                                                                                                                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hallazgo                     | S7-D-001, GHSA-fc5q-39xc-vjpf / CVE-2026-112366                                                                                                                                                                                         |
| Estado y severidad           | **Abierto, sin corregir, alta**; la aceptación no rebaja la severidad                                                                                                                                                                   |
| Dependencia                  | `picomatch@4.0.7`, afectadas `<=4.0.7`; sin versión estable corregida verificable en la investigación previa                                                                                                                            |
| Paquetes                     | Backend, Frontend/web, Frontend/mobile y AdminWeb; herramientas TypeScript-ESLint/tinyglobby/fdir y, en clientes, Angular Build/DevKit/Vite/Stylelint/Parcel Watcher                                                                    |
| Exposición comprobada        | Herramientas de desarrollo/lint/build. No se demostró explotación en API o runtime publicado; esto no certifica una imposibilidad de explotación                                                                                        |
| Riesgo residual              | Bloqueo del proceso Node por patrones extglob afectados; entornos/entradas controladas acotan exposición e impacto sin corregir la regex                                                                                                |
| Aprobación del propietario   | **17/11/2026**, exclusivamente para continuar verificaciones funcionales locales de Etapa7, autorizando solo D                                                                                                                          |
| Revisión inicial             | **24/11/2026**; no se presume renovación tácita para nuevas ejecuciones al llegar la revisión                                                                                                                                           |
| Responsable                  | **Zeta-07**, propietario, para seguimiento y decisión; no se presume monitorización automática implantada                                                                                                                               |
| Fuera de autorización        | Correcciones/dependencias/lockfiles, downgrades, overrides, forks, parches Git, actualizaciones generales, producción, publicación, integración, main, E/Fase2 y aprobación completa de Fase1                                           |
| Auditorías                   | Las cuatro completas siguen fallidas: Backend9 altas, Web21, móvil21 y Admin21 entradas propagadas, un aviso raíz; exit1. Backend sin dev:0/exit0 en su evidencia separada anterior. No se sustituyen por el resultado parcial sin dev  |
| Cierre objetivo del hallazgo | Corrección estable verificable, eliminación de resoluciones afectadas, auditorías completas y verificaciones de compatibilidad/regresión satisfactorias, revisión del propietario. Ni excepción ni pruebas funcionales cierran S7-D-001 |

Se conservan los JSON/logs de auditoría originales sin sobrescribirlos, cambiar umbrales, usar continue-on-error o modificar los workflows. No se ejecutó audit fix ni se modificaron dependencias. La decisión se referencia en `docs/decisiones.md` de los tres repositorios, sin convertirla en una dispensa global de AGENTS§2.2.

Suspender la continuación bajo la excepción ante: entradas/patrones no confiables, exposición pública o productiva afectada, cambio relevante de grafo/alcance, incumplimiento de los controles acordados, un nuevo bloqueante o llegada a la revisión sin una nueva decisión. **S7-D-002 activa la detención por nuevo bloqueante; no autoriza corregirlo.**

### Medidas compensatorias efectivamente comprobadas

- Procesos de comprobación con lista explícita de variables del sistema operativo; sin copiar el dotenv del Backend, JWT, DSN, SMTP o credenciales S3 a los clientes. El runner no recibe esos secretos por entorno; no se afirma aislamiento de permisos del sistema de archivos del usuario.
- Ejecutables Node y herramientas ya instaladas, rutas concretas, argumentos fijos y configuraciones locales revisadas. Entradas del navegador sintéticas y definidas en los tests; no patrones de usuarios, forks o PR externos. No instalaciones, regeneración de lockfiles o scripts de terceros aprobados indiscriminadamente.
- Token de Windows de integridad media: grupo Administradores solo para denegar, no elevado. No se afirma que la cuenta carezca de pertenencia administrativa o que se ejecutara en una VM/contenedor.
- Navegador efímero de Playwright, sin adjuntar al navegador personal. Los casos finales bloquean solicitudes a hosts distintos de localhost/127.0.0.1/::1 y mantienen transporte de identidad interceptado. No necesitan consultas o fixtures nuevos de BD.
- Listener propio de Web4300 inspeccionado durante la prueba: **::1**, no0.0.0.0/::. Servidor cerrado tras cada detención. No se crea túnel, proxy público o regla de exposición ni se cambia host checking. Esto no equivale a una auditoría completa del firewall, NAT o túneles preexistentes.
- Límites temporales de180s por control estático/build y240s por proceso de prueba en los runners locales; el caso nuevo falla antes por su aserción acotada. No se provocó un ReDoS para probar la terminación, ni se certifica limpieza de todo árbol de descendientes al expirar el timeout.
- Hashes de los ocho manifiestos/lockfiles comprobados antes/después del runner de calidad: sin cambios. Configuración pública restaurada; archivos y artefactos del candidato se mantienen locales.

**Recomendaciones no implantadas/verificadas:** VM/contenedor desechable, límites duros de CPU/RAM, aislamiento de lectura de secretos en disco, segmentación de salida de red a nivel SO, auditoría integral de firewall/túneles y aprobación manual de PR no confiables en CI. No se modificaron CI o permisos por esta autorización, ni se ejecutaron jobs remotos. Los controles locales comprobados no se presentan como esas garantías más fuertes.

### Calidad ejecutada en esta reanudación

| Control                              | Web                           | Móvil                         | AdminWeb                                     |
| ------------------------------------ | ----------------------------- | ----------------------------- | -------------------------------------------- |
| ESLint, Stylelint y regla de colores | Correctos                     | Correctos                     | Correctos                                    |
| Formato                              | Correcto, aplicación completa | Correcto, aplicación completa | Correcto, test de infraestructura modificado |
| Tipos estrictos de aplicación y E2E  | Correctos                     | Correctos                     | Correctos                                    |
| Build Angular de producción          | Correcto                      | Correcto                      | Correcto                                     |
| Manifiestos/lockfiles                | Sin cambios                   | Sin cambios                   | Sin cambios                                  |

No se cambian budgets para esconder advertencias previas. AdminWeb conserva CRLF de checkout en fuentes no modificadas; no se normalizan fuentes productivas solo para dar por pasado un control de formato. Su formato completo con la configuración predeterminada no se acredita por la comprobación limitada al test modificado. Los últimos cambios de instrumentación diagnóstica del nuevo test de foco ocurrieron después de esta pasada estática y quedan pendientes de su verificación final tras resolver el bloqueo; los builds productivos no fueron alterados por esa instrumentación.

Evidencia nueva: `.local/reports/stage7-block-d-final-quality.json` y logs `stage7-block-d-final-{web,mobile,admin}-{eslint,stylelint,colors,format,app-types,test-types,config,build}.log`. Resultado `PASS_LOCAL_QUALITY_ONLY`: no incluye ni representa una auditoría completa satisfactoria.

## 8. S7-D-002 — Diagnóstico histórico anterior a la corrección

**Estado:** abierto, no corregido. **Severidad funcional/accesibilidad:** media; **bloqueante para aceptar D** por incumplimiento del requisito explícito de foco visible. **Confianza:** alta en Web/Chromium, registro, tema oscuro. Móvil/tema claro/otras acciones comparten estilos y deben investigarse, pero no se afirma que hayan fallado sin ejecutarlos.

### Reproducción y evidencia

Se añadieron únicamente cuatro regresiones canónicas por cliente para lagunas pendientes: indicador visual de foco y alcance de controles con teclado a200% CSS, ambas en claro/oscuro. No se repitieron las172 pruebas aprobadas anteriores, ni se modificó producción. La primera selección Web se detuvo en su primer caso; móvil y los otros tres casos no se ejecutaron.

1. Abrir `/registro` en Web oscuro con transporte controlado; foco inicial en el título.
2. Tab por Usuario, Correo y Contraseña hasta Mostrar contraseña. Su indicador finalmente aparece al esperar render, por lo que no se confunde una lectura inmediata del estilo con un defecto definitivo.
3. Tab hasta **Crear cuenta**. El botón sí recibe foco y es alcanzable/visible en el viewport.
4. Tras esperar hasta15s, no hay outline nativo/host ni cambio de sombra; la capa de foco usa el mismo color que el fondo.

Medición final del control nativo BUTTON dentro de ION-BUTTON:

- Clase host incluye `ion-focused`.
- Outline host y nativo: estilo `none`.
- Sombra host: `none`; sombra nativa exactamente igual a su valor sin foco, por lo que la sombra no identifica el foco.
- Opacidad de capa de foco0,24, pero su color coincide exactamente con el fondo nativo: no crea un cambio visual distinguible.
- Captura inspeccionada confirma que no se distingue el foco en Crear cuenta. Los colores calculados quedan en el log privado; no se añaden colores fijos a componentes.

La primera lectura inmediata también falló para un control durante su render. Se reforzó solo el arnés con espera y diagnóstico de sombra/estilos antes de clasificar el defecto: Mostrar contraseña pasa, Crear cuenta sigue fallando en las dos ejecuciones con espera. No se relajó la aserción ni se interpretó un test fallido como aceptación.

### Causa identificada y propuesta no aplicada

`web/src/styles/responsive.scss:39–50` fija el fondo enfocado del botón al mismo token que el fondo normal y define `:focus-visible` fuera del shadow DOM. El botón nativo de Ionic mantiene outline none; el foco en su shadow DOM no recibe el outline global. Ionic activa su clase de foco y capa, pero la capa tiene el mismo color que el fondo. Las capturas y estilos antes/después permiten descartar la sombra normal como indicador alternativo.

Corrección propuesta, **pendiente de autorización específica**: proporcionar un indicador explícito al foco por teclado del botón nativo de Ionic usando los tokens existentes (`--focus-color`), sin modificar los estados no enfocados, layouts, temas, dependencias o contrato. Revisar el equivalente móvil y otros clientes afectados por el estilo compartido; no cambiar esos clientes por suposición sin comprobar alcance.

### Artefactos y puerta de avance

- `.local/reports/stage7-block-d-final-a11y-web-initial.log` y directorio `...-web-initial`: primer intento inmediato, preservado.
- `.local/reports/stage7-block-d-final-a11y-web-stability.log` y directorio `...-web-stability`: espera de render, confirma fallo en acción principal.
- `.local/reports/stage7-block-d-final-a11y-web.log`, `stage7-block-d-final-a11y.json` y directorio `stage7-block-d-final-a11y-web/`: diagnóstico final con estilos/sombra comparados y capturas `focus-password-dark.png`/`focus-failure-dark.png`.

La selección final registra **1 caso fallido,3 no ejecutados en Web; móvil no iniciado**. Las reproducciones anteriores son diagnóstico del mismo defecto, no tres vulnerabilidades o tres escenarios funcionales distintos. No se prueba el zoom nuevo después del bloqueo. El intento de lanzar inicialmente el runner de calidad desde Frontend con un `.env` inexistente terminó antes de ejecutar el runner; se corrigió únicamente la invocación, usando Backend y entorno permitido, sin copiar/configurar secretos. Los primeros artefactos de navegador se trasladaron desde la ruta local de Frontend a Backend con nombres separados, sin borrar evidencia previa.

**Resultado de aquella detención: D incompleto por S7-D-002.** S7-D-001 conserva su aceptación temporal acotada y su estado abierto/alta; no permite ignorar este nuevo defecto. En ese momento se esperaba autorización para corregir únicamente el foco y verificarlo antes de reanudar los casos pendientes. No hubo producción modificada, dependencias/lockfiles alterados, commits, push, fusiones, main, Bloque E/Fase2 o aprobación completa de Fase1. La autorización posterior y la corrección específica se registran a continuación.

## 9. Corrección específica autorizada de S7-D-002 (historial, 17/11/2026)

### Alcance, causa y mecanismo compatible

El propietario autoriza exclusivamente corregir S7-D-002 y sus verificaciones dirigidas. **No autoriza ejecutar los siete casos pendientes de accesibilidad del Bloque D**. Se mantiene separado el nuevo conjunto con prefijo `S7-D-002:`; los casos `S7-D final:` permanecen sin cambios y excluidos de la selección.

Ionic Core/Angular instalados en Web/móvil: **9.0.11**; Angular22.2.4 y TypeScript6.0.3. No se instalan ni actualizan paquetes. Se contrasta el código instalado `@ionic/core/dist/collection/components/button/{button.js,button.md.css,button.ios.css}` con la documentación oficial de [ion-button](https://ionicframework.com/docs/api/button), consultada en esta tarea: expone la parte pública `native`, propiedades de fondo de foco y el estado disabled. **No consume `--focus-color`**: este es un token del proyecto. Definirlo, por sí solo, no pinta un indicador.

El selector global `:focus-visible` no alcanza el botón nativo encapsulado. Ionic elimina su outline y la capa enfocada usa el mismo fondo que el botón sólido. No se modifica esa capa ni se cambia el fondo general: se añade al estilo de identidad una regla sobre la parte pública:

```scss
ion-button::part(native):enabled:focus-visible {
  outline: 2px solid var(--focus-color);
  outline-offset: 3px;
}
```

El indicador agrega una forma de contorno separada, no solo un cambio tenue de color. No ocupa espacio en layout ni cambia fondo, tipografía, tamaños, borde, sombra o estado normal. `:focus-visible` utiliza la modalidad del navegador; el botón nativo deshabilitado no coincide con `:enabled` ni se incorpora al recorrido de Tab. No se añaden tabindex, listeners, dependencias o lógica Angular.

### Archivos modificados por esta corrección

- `FCMatch-Frontend/web/src/styles/identity.scss`: única regla productiva, cuatro líneas.
- `FCMatch-Frontend/mobile/src/styles/identity.scss`: copia idéntica por sync-identity; sin importaciones entre aplicaciones.
- `FCMatch-Frontend/client-tooling/identity.spec.ts` y copias `web/e2e/identity.spec.ts`, `mobile/e2e/identity.spec.ts`: cuatro casos nuevos por aplicación; hook de red local ampliado a esos casos y las regresiones S7-B-001. Ningún cuerpo de S7-B-001 o de los siete pendientes se altera.
- `FCMatch-Frontend/docs/decisiones.md`: DT-018; Backend `docs/decisiones.md` y este informe: autorización, resultados y limitaciones.
- Herramientas/evidencias ignoradas en Backend `.local/`: runners `s7-d-002-browser.mjs`, `s7-d-002-quality.mjs` y reportes separados `s7-d-002-*`; no se sobrescribe evidencia aprobada A–D.

AdminWeb no importa identity.scss y no usa el formulario de registro; queda sin cambios productivos. No cambian los tres themes.scss, contratos, modelos, logos, formularios de cuenta S7-B-001, dependencias o lockfiles.

### Regresión y evidencia visual

La regresión reproduce la secuencia real de Tab desde el título por Usuario, Correo, Contraseña y Mostrar contraseña hasta Crear cuenta; comprueba foco real, `:focus-visible`, viewport, outline sólido de al menos2px y separación3px, contraste mínimo3:1 contra la superficie real calculada y geometría/estilos normales. Tras salir con Tab el contorno desaparece; al pulsar con ratón no se fuerza el indicador de teclado.

La prueba de deshabilitación usa una solicitud de registro **interceptada y retenida**: al enviar por Enter, el botón se deshabilita; Tab pasa al enlace y un intento programático de foco no roba el foco al enlace. Tras liberar la respuesta vuelve a habilitarse y Shift+Tab recupera el contorno. Se realiza en Web1280px y móvil390px, en ambos temas, sin nueva cuenta, escritura de BD o tráfico de identidad real.

Antes de aplicar el estilo, los dos casos nuevos de Tab por aplicación fallaron por `outlineStyle: none`: **4 reproducciones fallidas esperadas**. Son pruebas dirigidas de S7-D-002, no ejecución de los siete casos anteriores. El primer intento de selección no encontró casos por un anclaje de regex contra el título completo de Playwright; se preservan los logs `*-selection-error.log` y se corrige solo la selección. La primera pasada con el estilo pasó el indicador, contraste y deshabilitación, pero la aserción de geometría comparaba antes/después de validaciones preexistentes al abandonar campos vacíos (27px de desplazamiento vertical). Se corrige el arnés para medir inmediatamente antes/después del foco del botón, sin cambiar producción ni suprimir las validaciones; artefactos `*-geometry-diagnostic` preservados.

Los tokens existentes aportan aproximadamente **11,59:1 oscuro y5,17:1 claro** contra la superficie de la tarjeta. En oscuro el contorno está separado del botón por un espacio de3px de superficie, de modo que sigue siendo distinguible aunque el token del foco y el fondo del botón compartan tono. No se introducen colores nuevos.

### Resultados finales

| Control dirigido                                                                                | Web       | Móvil     |
| ----------------------------------------------------------------------------------------------- | --------- | --------- |
| S7-D-002: Tab, contorno, contraste, ausencia de cambios normales y foco por ratón, claro/oscuro | 2/2       | 2/2       |
| S7-D-002: deshabilitado omitido y foco visible al rehabilitar, claro/oscuro                     | 2/2       | 2/2       |
| Regresiones S7-B-001 existentes, ambos temas                                                    | 10/10     | 10/10     |
| Total de selección autorizada                                                                   | **14/14** | **14/14** |
| ESLint, Stylelint, colores y formato completo                                                   | Correctos | Correctos |
| Tipos de aplicación y E2E estrictos                                                             | Correctos | Correctos |
| Build Angular de producción                                                                     | Correcto  | Correcto  |
| Copias canónicas sync-identity --check                                                          | Correctas | Correctas |

**28/28 casos satisfactorios; cero de los siete pendientes ejecutados.** No se repitieron las172 pruebas originales, ni integraciones contra BD, ni fixtures reales. S7-B-001 conserva intactos sus cuerpos de prueba y los formularios Web/móvil, ambos con SHA-256 aprobado `905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775`. Los ocho manifiestos/lockfiles siguen sin cambios.

Se inspeccionaron las capturas de foco Web1280px y móvil390px en claro y oscuro: contorno completo, separado y sin recorte en estos escenarios. La comparación binaria de los cuatro recortes `normal.png` antes/después resulta **idéntica en4/4**; las aserciones también comprueban que no cambian geometría ni estilos normales por recibir foco. Frente a144 fuentes/recursos/migraciones de la línea base solo cambian los dos identity.scss autorizados, con la misma regla de cuatro líneas.

Evidencia preservada en `FCMatch-Backend/.local/reports/`:

- `s7-d-002-before-{web,mobile}.log` y sus directorios: reproducciones negativas antes de la corrección; `normal.png` y `keyboard.png` por tema.
- `s7-d-002-after-{web,mobile}.log` y `s7-d-002-after.json`: selección final28/28 y listeners inspeccionados en `::1:4300`/`::1:4301`.
- `s7-d-002-after-web/identity-S7-D-002-Tab-mues-27645-mbiar-el-estado-normal-dark/keyboard.png` y `...-44594-biar-el-estado-normal-light/keyboard.png`: foco final Web.
- `s7-d-002-after-mobile/identity-S7-D-002-deshabil-476c6--recupera-foco-visible-dark/reenabled-keyboard.png` y `...-cbd8e-recupera-foco-visible-light/reenabled-keyboard.png`: foco móvil390px tras rehabilitar; `disabled.png` conserva el estado no enfocable.
- `s7-d-002-quality.json` y logs `s7-d-002-quality-{web,mobile}-*.log`: todos los controles con exit0 y archivos protegidos sin cambios. Resultado `PASS_LOCAL_QUALITY_ONLY`, no auditoría completa satisfactoria.
- `s7-d-002-invariants.json`: comparación de normales,144 archivos, cuerpos de regresión preservados; `s7-d-002-protected-baseline.json`: hashes previos.

### Riesgos, límites y puerta de revisión

**S7-D-002 queda corregido/verificado localmente, pendiente de revisión del propietario**, no de publicación automática. El mecanismo se verifica en Chromium con Ionic9.0.11; no se certifican lectores de pantalla, otros motores, modo Ionic iOS, modos de alto contraste ni compilaciones/dispositivos nativos. El contraste calculado se refiere a la superficie de esta tarjeta y no acredita todos los fondos/controles de la aplicación. Las demás acciones que consumen identity.scss comparten la regla de foco nativo; no se afirma una auditoría exhaustiva de cada botón. La apariencia sin foco se preserva por el selector y por la comparación dirigida, no por una nueva certificación visual de todas las pantallas.

Se mantuvieron los controles de la excepción: entorno hijo acotado sin dotenv de Backend, comandos/fixtures confiables, navegador efímero, solicitudes HTTP solo a loopback e interceptación de identidad, listeners propios locales y tiempos límite. No se añaden garantías de VM, aislamiento de secretos en disco o cuotas de recursos. No se modifican CI, dependencias o umbrales. Los procesos propios de comprobación finalizan sin cerrar los servicios locales preexistentes.

**D sigue incompleto: los siete casos pendientes requieren nueva autorización.** S7-D-001 permanece **abierto/alta**, con las auditorías completas originales fallidas (Backend9/Web21/móvil21/Admin21 entradas altas propagadas, exit1); no se vuelven a ejecutar ni se sustituyen en esta corrección. La excepción conserva aprobación17/11/2026 y revisión inicial24/11/2026, sin renovación tácita. Sin commits, push, fusiones, Bloque E o declaración de Fase1 completada. Esperar la revisión del propietario.

## 10. Informe consolidado de D tras la autorización final (17/11/2026)

### Autorización y estado vigente

El propietario **aprueba la corrección local de S7-D-002 y sus verificaciones Web/móvil**, acepta `::part(native):enabled:focus-visible` y autoriza finalizar exclusivamente D. Se ejecutan los tres casos pendientes Web y cuatro móvil, la comprobación estática final y solo regresiones justificadas por el foco. No se inicia E ni se obtiene por ello aceptación integral de Fase1 o cierre técnico de S7-D-001.

**Resultado:** las comprobaciones funcionales locales autorizadas de D están terminadas, sin nuevo defecto bloqueante detectado en esta selección. Se entrega el informe para revisión del propietario; la puerta de auditoría completa continúa incumplida bajo la excepción temporal acotada. No hay siete casos pendientes por ejecutar después de esta pasada.

### Resultados por cliente, sin inflar los recuentos

| Evidencia                                                    | Web                          | Móvil en navegador           | AdminWeb                                                             |
| ------------------------------------------------------------ | ---------------------------- | ---------------------------- | -------------------------------------------------------------------- |
| Selección inicial de D, preservada (§3)                      | 84/84                        | 80/80                        | 8/8                                                                  |
| Corrección S7-D-002: selección dirigida previa (§9)          | 14/14                        | 14/14                        | No aplica                                                            |
| Selección final de esta autorización                         | **8/8**                      | **8/8**                      | No repetida: sin cambios recientes que justifiquen repetir navegador |
| Casos que estaban pendientes incluidos en la selección final | **3/3**                      | **4/4**                      | No aplica                                                            |
| ESLint, Stylelint, regla de colores                          | Correctos                    | Correctos                    | Correctos                                                            |
| Formato final                                                | Aplicación completa correcta | Aplicación completa correcta | Test de infraestructura modificado correcto                          |
| Tipos estrictos de aplicación y E2E modificados              | Correctos                    | Correctos                    | Correctos                                                            |
| Build Angular de producción                                  | Correcto                     | Correcto                     | Correcto                                                             |

No se suman estas filas como escenarios independientes: hay repeticiones deliberadas. La selección final de16 casos contiene **los siete pendientes**, **una repetición del caso Web oscuro que originó S7-D-002** y **ocho regresiones S7-D-002 (cuatro por cliente)**. La repetición valida que el arreglo persiste con la instrumentación final; no se vuelven a ejecutar indiscriminadamente las172 pruebas iniciales o las integraciones de C. Las20 regresiones controladas S7-B-001 de la corrección anterior siguen válidas y sin cambios; no se presenta una nueva ejecución suya en esta última pasada.

### Qué prueban realmente los siete casos

- **Web:** foco visible claro; acceso con teclado al200% CSS oscuro; acceso con teclado al200% CSS claro. El foco oscuro previamente fallido se repite además como regresión.
- **Móvil:** foco visible oscuro/claro y acceso con teclado al200% CSS oscuro/claro, en el navegador de la aplicación móvil, no en una compilación nativa.
- Los casos de foco abren registro, reciben el foco inicial en el título, envían pulsaciones Tab y comprueban foco real y viewport de Mostrar contraseña y Crear cuenta. Inspeccionan estilos calculados del botón nativo/host, esperan render y guardan capturas del foco; no se limitan a encontrar una clase o regla.
- Los casos al200% recorren `/registro`, `/editar-perfil` y `/buscar`. Tab avanza hasta Crear cuenta, Cancelar y Buscar respectivamente, sin `focus()` ni desplazamiento programático para hacerlos pasar. Se refuerza **solo el test** con `toBeFocused()`, intersección completa con el viewport (`ratio:1`) y zoom calculado2, además de la ausencia de desbordamiento horizontal de main. Se conserva un máximo de18 Tab por recorrido para detectar controles inalcanzables. No se toca producción.
- Las ocho regresiones S7-D-002 verifican además outline sólido de2px con separación3px, contraste con la superficie, geometría/estilos normales, ausencia de contorno forzado por ratón, exclusión del botón deshabilitado y recuperación del foco por Shift+Tab al rehabilitar. Registro interceptado, sin crear cuentas reales.
- Las capturas finales vuelven a mostrar el contorno distinguible en claro/oscuro. La evidencia de la corrección anterior conserva contraste11,59:1 oscuro/5,17:1 claro y4/4 recortes normales idénticos; no se modificó el estilo después de esa comparación. No se extrapola esta medición a todos los botones o fondos posibles.

### Transporte controlado frente a servicios reales

**Esta última pasada:**16/16 casos con identidad interceptada y fixtures sintéticos; no escribe BD, SMTP o almacenamiento. El entorno del hijo contiene solo variables del SO permitidas y configuración pública local, no dotenv del Backend. Navegadores efímeros; el hook rechaza solicitudes HTTP a hosts no loopback. Se inspeccionan listeners reales `::1:4300` y `::1:4301`. Los tiempos límite son240s por proceso de navegador y180s por control estático/build. La comprobación de límites no implica cuotas duras de CPU/RAM o aislamiento de secretos en disco.

**Evidencia real preservada de D:** una regresión S7-B-001 por cliente contra API/PostgreSQL aislado/SMTP/SeaweedFS y las comprobaciones de health/PostgreSQL de Web/móvil/AdminWeb descritas en§2–3. El error de infraestructura es una petición abortada intencionalmente y posterior reintento real. La regresión de identidad retiene una respuesta real mediante passthrough; no sustituye sus datos. **No se vuelven a ejecutar servicios reales o fixtures durante esta última autorización**: no hay cambios productivos de identidad, contrato, BD o infraestructura que justifiquen hacerlo.

### Revisión del diff acumulado y preservación

- Se revisan los diffs acumulados de las tres ramas locales `feature/etapa-7-validacion`, sin cambios al índice o HEAD. Backend conserva los dos casos S7-C y su import, más documentación A–D; no hay fuentes Backend o migraciones modificadas. AdminWeb conserva exclusivamente su test de infraestructura y documentación de la excepción.
- Frontend conserva pruebas canónicas reales de B, controladas de B/C/D y sus copias, formularios S7-B-001, la regla de foco S7-D-002 y documentación. Las copias no son un generador nuevo: son la distribución existente a aplicaciones independientes. No se encuentran archivos generados innecesarios **versionables**, cambios de dependencias, contratos, modelos, rutas, configuración pública persistente o diseños normales. Los artefactos locales ignorados son evidencia/outputs de ejecución y no se eliminan indiscriminadamente.
- La comparación de144 fuentes/recursos/migraciones contra la línea base tomada después de S7-B-001 solo detecta los dos identity.scss de S7-D-002. En el diff acumulado contra Git también están los dos formularios S7-B-001 aprobados; no se confunden con cambios nuevos de esta autorización. Sus hashes aprobados y cuerpos de regresión permanecen intactos.
- Los ocho manifiestos/lockfiles están sin cambios; `sync-identity --check` y `sync-design --check` Web/móvil pasan. Se comprueban copias byte a byte de los tres tests canónicos en ambas aplicaciones.
- Modelos idénticos al normalizar CRLF/LF; seis logos idénticos en bytes a los originales oficiales. **Temas:** mismo contenido/tokens en los tres; Web/móvil tienen LF y AdminWeb69 finales CRLF. No son idénticos en bytes por esa diferencia de checkout, no por un cambio de tema. Se informa y no se normaliza producción para ocultarlo. La comprobación de fuentes evidencia que esta pasada no alteró temas o modelos.
- El formato de AdminWeb se acredita sobre el test modificado, no sobre todas las fuentes CRLF no modificadas. ESLint, Stylelint, colores, tipos y build sí cubren su aplicación conforme al runner. La última instrumentación de diagnóstico y los tres tests E2E modificados de Web/móvil quedan cubiertos por la pasada estática final, posterior al refuerzo del test al200%.

### Estado de hallazgos, auditorías y criterios de aceptación

| Criterio/hallazgo                                        | Estado vigente                                                                                                                                                                                                               |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S7-B-001                                                 | Corrección aprobada preservada; diez regresiones controladas por cliente y una real por cliente satisfactorias en sus evidencias anteriores; hashes/cuerpos comprobados ahora                                                |
| S7-D-002                                                 | **Corregido y aceptado localmente por el propietario**; ambos temas y controles habilitado/deshabilitado comprobados de nuevo; sin regresión observada                                                                       |
| Siete casos pendientes y última instrumentación          | **Satisfactorios**, con interacción real; sin pendientes funcionales de esta selección                                                                                                                                       |
| Diseño, temas, logos, modelos y dependencias preservados | Cumplido en el alcance comparado; diferencia de finales de línea de AdminWeb explicitada                                                                                                                                     |
| Calidad estática/build de clientes                       | Satisfactoria con el alcance de formato AdminWeb explicitado; no equivale a CI completo verde                                                                                                                                |
| S7-D-001 / auditorías completas                          | **Abierto, alta; incumplido el cierre técnico**. Backend9/Web21/móvil21/Admin21 entradas altas propagadas de un aviso raíz, todas exit1. JSON/logs originales fallidos conservados; sin nuevos audit ni umbrales modificados |
| Backend omit-dev                                         | Evidencia anterior0/exit0, separada; no sustituye ni convierte en satisfactorias las completas                                                                                                                               |
| Revisión/aprobación consolidada de D                     | **Pendiente del propietario**; solo comprobaciones funcionales locales terminadas bajo excepción                                                                                                                             |
| Bloque E y Fase1 completa                                | No autorizados / no declarados                                                                                                                                                                                               |

La excepción S7-D-001 mantiene aprobación **17/11/2026** y revisión inicial **24/11/2026**, **sin renovación automática**. Responsable Zeta-07. Se suspende por cambio de exposición/grafo, entradas no confiables, fallo de controles, nuevo bloqueante o llegada a revisión sin decisión. No hay nueva aprobación productiva ni vigilancia automática implantada. Se mantienen las medidas comprobadas y las recomendaciones no implantadas de§7; no se atribuyen VM, cuotas duras, aislamiento del sistema de archivos, control de salida del SO o auditoría integral de firewall/túneles.

**Limitaciones/no ejecutado:** otros motores/navegadores, lectores de pantalla y navegación asistida, zoom nativo/text-only, alto contraste, contraste exhaustivo de todos los controles/estados/hover, comparación pixel-a-pixel completa de todas las vistas, dispositivos y builds Android/iOS, almacenamiento seguro nativo y servicios productivos R2/SMTP/TLS. Son límites de esta validación local, no defectos nuevos demostrados ni pruebas pendientes que se hayan ejecutado de forma implícita.

### Evidencias finales y detención

En Backend `.local/reports/`, sin sobrescribir evidencia anterior:

- `stage7-block-d-close-{web,mobile}.log` y `stage7-block-d-close-browser.json`:8/8 por cliente, selección y listeners; directorios del mismo prefijo con capturas finales.
- `stage7-block-d-close-quality.json` y `stage7-block-d-close-{web,mobile,admin}-{eslint,stylelint,colors,format,app-types,test-types,config,build}.log`: exit0, últimos tests/tipos y manifiestos/lockfiles preservados; estado `PASS_LOCAL_QUALITY_ONLY`.
- `stage7-block-d-close-review.json`: inventario del diff, fuentes/hashes, S7-B-001, copias canónicas, modelos, temas/CRLF y logos.

Los servidores efímeros de comprobación se cierran y los servicios locales preexistentes se conservan. Se detiene el trabajo para revisión: **sin commits, push, fusiones, publicación, integración, modificaciones de main, Bloque E o declaración de Fase1 completada**.
