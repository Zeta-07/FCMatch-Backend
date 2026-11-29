# Fase 1, Etapa 7 — Bloque E: contratos y calidad técnica

**Cierre formal autorizado por el propietario — 26/11/2026:** S7-D-001 queda **cerrado por retirada oficial de GHSA-fc5q-39xc-vjpf, sin parche local**, con cinco auditorías completas archivadas aprobadas (cero avisos, exit 0, incluyendo dev) y 32/32 artefactos íntegros. Véase [cierre del 26/11/2026](cierre-s7-d-001-2026-11-26.md). `picomatch@4.0.7` permanece sin cambios; la severidad alta es antecedente histórico, no una rebaja silenciosa ni un hallazgo abierto actual. La excepción del 17/11 y su revisión del 24/11 se conservan sin renovación. El cuerpo siguiente, incluidos sus fallos del 17/11, tablas de hallazgos y pendientes de remediación, se conserva como historial: este aviso se cierra por la vía alternativa aprobada, no mediante un parche inexistente. No se cierran E de forma integral, Fase 1 o Fase 2 ni se concede aprobación productiva/nativa, CI remoto o publicación/integración. Sin cambios de dependencias/locks/umbrales/workflows ni commits, push, PR o merge.

**Aceptación del propietario — 21/11/2026:** las verificaciones locales de los Bloques A–E quedan aceptadas en sus respectivos alcances, incluida la corrección mínima LF/OpenAPI. S7-D-001 continúa abierto, con severidad alta; las auditorías completas permanecen fallidas. La revisión de la excepción está prevista para el 24/11/2026, sin renovación automática. No existe conformidad técnica completa ni se autoriza publicación, integración o cierre definitivo de la Fase 1. Los estados y resultados anteriores se conservan como historial. La autorización posterior se limita a las notas documentales y los ocho commits locales en `feature/etapa-7-validacion`, sin push, PR, fusiones ni modificaciones de `main` o `develop`.

**Actualización21/11/2026:** el propietario autoriza exclusivamente la corrección mínima de S7-E-001 y S7-E-002. Ambas quedan corregidas y verificadas localmente, pendientes de su revisión, según el **apartado11**. Los apartados1–10 conservan la fotografía del18/11 y sus resultados fallidos originales; sus pendientes de EOL/introducción quedan atendidos por esta actualización, no borrados. **S7-D-001 permanece abierto/alta; no hay cierre técnico completo de E o Fase1 ni renovación de su excepción.**

Fecha: **18/11/2026**. Alcance autorizado: únicamente E, después de la aprobación funcional/accesible local de D con reserva expresa S7-D-001. **Verificación terminada con condiciones técnicas pendientes; no conformidad completa ni cierre definitivo de Fase1.** Sin correcciones de producción, dependencias/lockfiles, commits, push, PR, fusiones, despliegues, main o Fase2. Esperar revisión del propietario.

## 1. Resumen de resultados y hallazgos

| Seguridad, alcance dirigido de E                       |     Comprobados |
| ------------------------------------------------------ | --------------: |
| Críticos nuevos                                        |               0 |
| Altos abiertos conocidos                               | **1: S7-D-001** |
| Altos/medios/bajos nuevos demostrados en esta revisión |               0 |

Esta revisión no es un pentest ni garantiza ausencia de vulnerabilidades. Reutiliza C para las reglas de seguridad que no cambiaron y comprueba el candidato/contrato actual. Las observaciones de formato/documentación siguientes no se cuentan como nuevas vulnerabilidades.

| Criterio                            | Resultado                                                                                                                                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAPI sintáctico/estructural      | Redocly lint y bundle satisfactorios; sin cambiar reglas                                                                                                                                          |
| Operaciones implementadas           | **20/20** métodos/paths registrados coinciden con OpenAPI; composición del servidor revisada                                                                                                      |
| Contrato dirigido                   | **7/7 pruebas** ejecutadas nuevamente                                                                                                                                                             |
| Modelos reproducibles               | Dos generaciones idénticas en bytes; cuatro copias equivalentes normalizando solo LF/CRLF; distribución aislada idéntica                                                                          |
| Migraciones                         | Seis hashes idénticos a A; dos bases aisladas consultadas en **solo lectura**, catálogos e historial conformes                                                                                    |
| ID público                          | Unicidad, rango, NOT NULL, inmutabilidad y secuencia NO CYCLE comprobados; pruebas funcionales anteriores reutilizadas                                                                            |
| Lint/tipos/build Backend            | Ejecutados nuevamente, satisfactorios                                                                                                                                                             |
| Lint/tipos/build Web/móvil/AdminWeb | Evidencia final de D reutilizada sobre código/configuración/dependencias sin cambios; artefactos cotejados                                                                                        |
| Formato                             | Web/móvil completo satisfactorio en D. **Backend estricto falla en60 archivos y AdminWeb en6**, únicamente por CRLF de checkout; diagnóstico EOL automático pasa, sin sustituir el fallo estricto |
| Dependencias instaladas/lockfiles   | npm ls --depth=0 correcto en los cuatro paquetes; directas instaladas coinciden con resoluciones bloqueadas; sin modificaciones                                                                   |
| Auditorías completas                | **Fallidas conservadas**; no se presenta una auditoría nueva o exitosa en E                                                                                                                       |
| Regresiones                         | S7-B-001 y S7-D-002 presentes, aprobadas y preservadas; no nuevas repeticiones sin cambios que las justifiquen                                                                                    |
| Candidato/Git/CI                    | Inventariado y sin cambios accidentales detectados; trabajo local sin integrar y **sin CI propio del candidato sucio**                                                                            |

Observaciones no corregidas:

- **S7-E-001 — formato estricto del checkout, baja, confianza alta.** Backend60/AdminWeb6 archivos devuelven exit1 con el comando estricto. Los66 archivos tienen el mismo contenido que HEAD al normalizar CRLF/LF; son archivos ya existentes, no cambios de lógica. Prettier con `--end-of-line auto` devuelve0. No se normalizan fuentes, editan configuración o alteran checks para ocultarlo. El comando estricto local **no está en verde**; deberá validarse sobre un checkout LF o resolverse mediante una tarea explícitamente autorizada antes de exigir conformidad local íntegra. Esta observación no constituye una regresión funcional nueva que requiera un parche productivo para completar el inventario de E.
- **S7-E-002 — introducción histórica de OpenAPI, baja, confianza alta.** `docs/openapi.yaml:6–8` aún describe la Etapa1/solo health/planned, aunque las20 operaciones tienen `x-implementation-status: implemented` y están registradas. El contrato estructural y los tipos concuerdan; el texto introductorio está desactualizado. Se propone actualizarlo posteriormente con autorización documental específica; no se cambia contrato o tipos en este bloque.

## 2. Candidato y SHA de referencia

Los commits son las bases integradas de Etapa6, **no commits de los cambios locales de Etapa7**:

| Repositorio          | HEAD / base                                | SHA-256 de entradas de código/pruebas/configuración del candidato local |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------- |
| Backend              | `718ba9cc176806e0490789ee6d02d60740c54e9f` | `ae83f7250b1596c81514e873cbee0afd3c175684d68234b652712f777e4930d0`      |
| Frontend (Web/móvil) | `873a3283a69bf6a9347839c4c6c9d6ba4b5edc65` | `b1bcf0fc0ffb5b85bc95356f80b38d77237c650965fd342e669bbd6738b38bf4`      |
| AdminWeb             | `ef6c863bd7739a86ec270834e9d368a18e29e293` | `1755b62a108443bb04beb91ca0701fb4f129802bfd9d7e1845255acb2b3cd8ee`      |

Algoritmo del manifiesto: SHA-256 de la lista ordenada de rutas y SHA-256 de sus bytes, separadas por NUL/salto de línea. El JSON de trazabilidad conserva las rutas exactas seleccionadas y sus hashes; no se usa un supuesto commit nuevo. Documentación de entrega se distingue de entradas ejecutables, evitando autorreferencias del informe. Inventario inicial de exposición:221 archivos Backend (incluidos A–D),160 Frontend y49 AdminWeb; el nuevo informe E se revisa y formatea aparte.

## 3. Contratos, operaciones y modelos

### Comprobaciones nuevas

1. `@redocly/cli` instalado: lint de OpenAPI y bundle JSON en `.local/stage7-block-e/`, sin referencias remotas ni reglas modificadas.
2. Generador `@hey-api/openapi-ts@0.99.0`, plugin TypeScript, mismos argumentos del script productivo y dos directorios de salida aislados. **No se ejecuta una regeneración sobre las fuentes originales**.
3. Se copia el distribuidor existente `tooling/sync-api.mjs` a un árbol aislado y se distribuye allí la salida a los tres destinos; las copias resultan idénticas en bytes. No se sobrescriben modelos reales.
4. Se ejecuta `tests/identity-contract.test.ts`:7/7, alcance, privacidad, CSRF, writeOnly, paginación/cargas, representación numérica opt-in y health/composición sin identidad.
5. Se inspeccionan en ejecución las tablas de rutas de los routers Express reales y health.20/20 métodos/paths concuerdan con el bundle. Usa servicios de sustitución que **no se invocan**, no HTTP/BD. La revisión de `src/server.ts` confirma que el arranque productivo compone registro, sesiones y perfiles. Esta comparación de rutas no se presenta como veinte pruebas funcionales nuevas de servicios.

SHA-256 de OpenAPI actual: `44ef29e50e0571d845bfdcdd48d7a2eaf182faf4f67c2d294466e036862543a6`. SHA-256 de ambas generaciones LF y de las cuatro copias normalizadas: `e9907b78d4e9a86b884ed30c6c8db1d819e147ee31a77775419c9b10bb4ea578`.

Backend/AdminWeb tienen copias CRLF cuyo SHA bruto es `ee8e2fe852f1bb51d93b847ccbf7e49e885b28cabc00581b1633f57a809af4e8`; Web/móvil ya tienen LF. **Consistencia semántica/reproducibilidad de contenido: sí; igualdad bruta entre los cuatro checkouts: no por EOL.** No se elimina esa distinción ni se reescriben archivos aplicados/publicados.

### Compatibilidad UUID / número público

- `application/json` conserva PublicProfile/OwnProfile/UsersPage previos, con `publicId` UUID y sin añadir un campo al esquema cerrado anterior.
- `Accept: application/vnd.fcmatch.identity.v2+json` selecciona las representaciones Numeric*, con `publicNumber` como cadena de ocho dígitos y UUID anterior conservado. Controlador negocia el Content-Type de éxito y añade Vary:Accept; errores conservan JSON uniforme.
- `/users/{publicId}` admite UUID o número. Búsqueda conserva `search` y `publicNumber` y añade `query`; se mantiene la exclusión de filtros incompatibles, búsqueda exacta numérica y cursor firmado por modo/consulta. Los modelos no autorizan asignación de IDs por cliente.
- Evidencia funcional reutilizada: `tests/integration/profiles.test.ts`, casos de negociación/UUID, búsqueda unificada, deduplicación, propietario y cursores, ejecutados satisfactoriamente en C sobre Backend sin cambios. La nueva suite de contrato verifica otra vez las dos representaciones, no reemplaza esas integraciones reales.
- Los códigos globales de middleware (JSON malformado, Content-Type, errores inesperados) se contrastan con la política de contrato en `docs/fase-1-identidad.md:45`; no se afirma una comprobación exhaustiva automática de cada respuesta posible por cada operación.

## 4. Persistencia y migraciones

Se reutiliza A para instalación desde cero en dos bases nuevas, segunda aplicación idempotente y dumps schema-only idénticos: SHA-256 `b15f46d9117b10a8c4e9b6f8fce3532fcae3ede1377e01d45beb0f174e5fdacd`. Los seis archivos actuales conservan exactamente los hashes de A:

- `1793836800000_infrastructure.sql`
- `1794355200000_identity.sql`
- `1794441600000_avatar_lifecycle.sql`
- `1794441601000_avatar_key_alignment.sql`
- `1794596400000_public_number_expand.sql`
- `1794596401000_public_number_finalize.sql`

**Nueva comprobación E:** se conectan únicamente las dos bases aisladas identificadas en A usando su configuración privada solo en memoria. `default_transaction_read_only=on`, `BEGIN READ ONLY`, UTC y timeout10s. SELECT de historial y catálogos, luego ROLLBACK; sin migrador, DDL, INSERT/UPDATE/DELETE, nextval, setval, restauración o consulta de datos personales. No se conecta a las bases anteriores fcmatch/fcmatch_test.

Resultados: seis registros aplicados correctos por base y catálogos iguales entre ambas; public_number integer NOT NULL y default nextval, rango10000000–99999999, índices únicos de public_number/public_id/email/username normalizado, triggers habilitados de UUID y número inmutables; secuencia incremento1, mínimo10000000, máximo99999999 y **NO CYCLE**.

No reciclado: el asignador secuencial no vuelve atrás al borrar usuarios y no cicla al agotar el rango; DTO/API no aceptan un ID elegido por el usuario. Se reutiliza el caso `tests/integration/public-number.test.ts` incluido en la integración de Etapa6/CI del SHA base: backfill, UUID/created_at intactos, doce inserciones concurrentes, duplicado rechazado, borrado sin reutilización y agotamiento2200H en una secuencia sintética. **No se ejecuta otra vez ese test en E** porque aplica DDL y altera una secuencia propia de prueba; A/catálogos actuales y archivos inalterados cubren la verificación solicitada sin nuevas migraciones. Esto no promete protección frente a un DBA que manipule secuencias o inserte valores explícitos fuera de la API.

## 5. Calidad técnica y artefactos de arranque

| Control                                     | Backend                 | Web             | Móvil navegador | AdminWeb                      |
| ------------------------------------------- | ----------------------- | --------------- | --------------- | ----------------------------- |
| ESLint                                      | Nuevo E,0               | Reutilizado D,0 | Reutilizado D,0 | Reutilizado D,0               |
| Stylelint/colores                           | No aplica               | Reutilizado D,0 | Reutilizado D,0 | Reutilizado D,0               |
| Tipos aplicación/pruebas                    | Nuevo E,0               | Reutilizado D,0 | Reutilizado D,0 | Reutilizado D,0               |
| Formato completo estricto                   | **Nuevo E,1 (60 CRLF)** | D,0             | D,0             | **Nuevo E,1 (6 CRLF)**        |
| Formato EOL automático, solo diagnóstico    | Nuevo E,0               | No necesario    | No necesario    | Nuevo E,0                     |
| Formato test modificado/documentación nueva | Correcto                | Correcto        | Correcto        | Test modificado correcto en D |
| Build                                       | Nuevo E,0               | Reutilizado D,0 | Reutilizado D,0 | Reutilizado D,0               |

Por qué se reutilizan clientes: no cambiaron sus fuentes, tests, configuración o manifiestos desde la última pasada final de D. Se cotejan de nuevo los hashes/candidato, configuración pública, nombres de main/styles del HTML y nombres exactos en los logs de build de D; no se presentan como compilaciones ejecutadas el18/11. No se repiten navegadores sin cambios posteriores al16/16 final de D.

Artefactos:

- Backend: `npm start` apunta a `dist/src/server.js`, coincidente con `tsconfig.build.json` y build nuevo;34 módulos JavaScript emitidos y ningún import relativo ausente. No se inicia ese servidor completo ni se evalúa un despliegue productivo.
- Web: `dist/fcmatch-web/browser/index.html`, main `main-CGKU3PLY.js`, styles `styles-WJ2BPPYY.css`; entrada fuente `src/main.ts`, Angular sirve4200.
- Móvil: `dist/fcmatch-mobile/browser/index.html`, main `main-64KE447N.js`, mismos styles; Capacitor `webDir` coincide con ese browser. No hay server.url productivo, cap sync o build nativo ejecutado.
- AdminWeb: `dist/fcmatch-admin/browser/index.html`, main `main-4QGMPJMB.js`, styles `styles-FQERYOAT.css`; navegación `/sistema`, no autenticación administrativa ni pantallas RF de usuario final.
- Todas las referencias locales src/href de los HTML compilados existen. Los config.json compilados y públicos apuntan a `http://localhost:3000/api/v1`, **configuración de candidato local, no de despliegue**. El host de API fuente permanece loopback por defecto y su composición incluye la API única.
- Persisten advertencias conocidas de bundle/imágenes, sin modificar budgets o logos. Build correcto no equivale a eliminar dichas advertencias ni a autorización de producción.

## 6. Dependencias, auditorías y excepción

`npm ls --depth=0 --json` devuelve0 en Backend/Web/móvil/AdminWeb. Se coteja cada dependencia directa instalada con su resolución del lockfile. Se mantienen los ocho manifiestos/lockfiles intactos, incluidos los overrides anteriores del candidato; **no se agrega ningún override, downgrade, fork o parche**.

El inventario de A ya registraba mantenimiento disponible y excepciones Angular22.2.4/TypeScript6.0.3. E no actualiza paquetes ni certifica que estén en la última versión del registro el18/11. Coincidencia con lockfile y npm ls0 no equivalen a ausencia de vulnerabilidades ni a validar cada dependencia transitiva por revisión manual.

| Auditoría conservada (17/11/2026) | Altas propagadas | Exit | Interpretación                                     |
| --------------------------------- | ---------------: | ---: | -------------------------------------------------- |
| Backend completa                  |                9 |    1 | Fallida                                            |
| Web completa                      |               21 |    1 | Fallida                                            |
| Móvil completa                    |               21 |    1 | Fallida                                            |
| AdminWeb completa                 |               21 |    1 | Fallida                                            |
| Backend --omit=dev                |                0 |    0 | Parcial sin desarrollo; no sustituye las completas |

**S7-D-001 sigue abierto, alta**, picomatch4.0.7, un aviso raíz con entradas propagadas. No se invoca audit ni audit fix de nuevo en E; se conservan sin sobrescribir JSON/logs fallidos y su fecha. Tampoco se oculta el audit0 histórico de C del16/11, que no demuestra seguridad del candidato después del aviso conocido.

Excepción: aprobación17/11/2026, revisión inicial **24/11/2026**, sin renovación automática, responsable Zeta-07. La autorización E amplía únicamente las comprobaciones locales de Etapa7 permitidas, no el riesgo aceptado a CI remoto, producción, publicación, integración o despliegue. Suspender ante cambio de exposición/grafo, entradas no confiables, incumplimiento de controles, nuevo bloqueante o llegada a revisión sin decisión.

Controles comprobados/reutilizados: usuario no elevado en la comprobación anterior, procesos hijo con allowlist de entorno del SO sin dotenv Backend, herramientas instaladas/argumentos y entradas confiables, salidas de generación aisladas, timeouts180s y comprobación de catálogos restringida a loopback/solo lectura. E no levanta navegador o servidor de desarrollo ni procesa especificaciones/patrones de terceros. La configuración privada de A se lee solo en memoria para la conexión PostgreSQL restringida y no se pasa al generador/linter. No se promete aislamiento de lectura del disco, VM/contenedor, cuotas duras CPU/RAM, bloqueo de salida SO o auditoría completa de firewall/túneles.

Criterios incumplidos por S7-D-001: corrección/eliminación de resoluciones vulnerables, auditoría completa bajo el umbral actual, posibilidad de declarar todo el pipeline de calidad satisfactorio y conformidad técnica integral exigida por AGENTS§2.2. La aceptación funcional no elimina esas condiciones. La revisión de una versión estable segura, una corrección autorizada y las auditorías/regresiones posteriores siguen pendientes.

## 7. Matriz RF-01 a RF-06

Todas las operaciones llevan `/api/v1`. Los archivos Backend indicados viven en `src/modules/users/{controller,service,repository,dto}`; las páginas se distribuyen a `FCMatch-Frontend/{web,mobile}/src/app/features/identity/`. AdminWeb no implementa estos flujos: solo mantiene modelos y compilación.

| RF                            | Implementación y contrato                                                                                                                 | Pruebas/resultados reutilizados                                                                                                                                  | Verificación nueva E                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| RF-01 Registro/acceso         | POST auth/register, auth/login; registration/sessions/password e identity/sessions repositories; auth-page                                | B: dos recorridos reales por cliente; C: registro, unicidad/correo verificado, Argon2id, login genérico, sesiones y abuso. Satisfactorios                        | Operaciones/tablas de rutas, modelos reproducibles y contrato7/7                                                         |
| RF-02 Correo/recuperación     | POST verify-email, resend-verification, forgot-password, reset-password; registration/sessions/verification-mail; action-page y auth-page | B: verificación y recuperación reales; C: hash/TTL, finalidad/uso único, confirmación explícita, fallos SMTP, no auto-login, revocación. Satisfactorios          | Contrato/CSRF/writeOnly7/7 y rutas; no nuevo envío SMTP                                                                  |
| RF-03 Perfil/ID/foto          | GET/PATCH users/me, PUT/DELETE avatar; profiles/avatar-image; account-form-page/profile-page; migraciones de identidad/ID                 | B: edición/ID/fotoS3 persistidos; C: privacidad/propiedad, unicidad concurrente y archivos inválidos; D: S7-B-001 controlado y real. Satisfactorios              | Catálogos/hashes de seis migraciones, modelos UUID/numéricos, contrato, preservación del formulario                      |
| RF-04 Búsqueda/perfil público | GET users y users/{publicId}; profiles DTO/controller/service/repository; search-page/profile-page                                        | B: búsqueda/paginación/retorno reales; C: UUID/número, opt-in, ambigüedad, deduplicación, filtros/cursores y privacidad; D: navegación/guardias. Satisfactorios  | Dos representaciones, rutas y modelos coherentes. Estadísticas null/historial[] diferidos a Fase8, no omitidos por error |
| RF-05 Cambio de correo        | POST users/me/email-change y confirm; profiles/verification-mail; account-form-page/action-page                                           | B: correo anterior hasta confirmación real; C: contraseña/titular/TTL/finalidad, destinos distintos, consumo paralelo y unicidad sin enumeración. Satisfactorios | Correspondencia contrato/rutas/tipos; test C modificado conservado                                                       |
| RF-06 Cierre actual/global    | POST auth/logout y logout-all; sessions controller/service/repository; settings-page y Session cliente                                    | B: cierres entre contextos reales; C: idempotencia y revocación de access/refresh; D: retirada de perfil/borrador visible. Satisfactorios                        | Contrato/cookies/seguridad de las operaciones y rutas; sin nueva mutación de sesiones                                    |

SHA-256 por RF de las rutas exactas de implementación, contrato y archivos de prueba: no son commits nuevos ni sustituyen las bases de§2. El manifiesto `.local/reports/stage7-block-e-trace.json` conserva cada ruta y su SHA completo para reproducir los siguientes agregados:

| Requisito | SHA-256 del conjunto trazado                                       |
| --------- | ------------------------------------------------------------------ |
| RF-01     | `619c1809a0e3bbe29ad2da0a998e64db422d7c239e1588ad9f6dc2aeb019bd71` |
| RF-02     | `6a59de2cd02478007a5f8f2f6cfe94e39130197bb15797c624ae370edfb2ed00` |
| RF-03     | `0f9a0439dcb8c0250cbe08106d7032a03bd2fe9ba94c280d4612b16144e2b06f` |
| RF-04     | `245504159b9eef8804fb9f6b0cf58a29559a8a51cb375bf349e381a8f3d28ec2` |
| RF-05     | `e2179915349df57725f454eceb1234838d8ba245438fbd32624b013719e67ae6` |
| RF-06     | `877e91ea691733a4652c8d70ac87b6f459758e1fdafd895b118c7bc9aecc04de` |

Resultados cuantitativos reutilizados, no repetidos ni sumados como pruebas nuevas: B dos recorridos reales por cliente (`stage7-block-b-resume.json`); C86/86 Backend,54 integraciones reales,8 escenarios controlados por cliente más repetición del refuerzo; D172 iniciales,28 de corrección y16 finales con solapamientos explícitos. Evidencias/detalle en los informes B/C/D. E ejecuta nuevamente **solo siete pruebas de contrato**, además de sondas técnicas no contabilizadas como pruebas funcionales RF nuevas.

## 8. Revisión del candidato, secretos y regresiones

- Se revisa el diff acumulado ya consolidado en D y se cotejan de nuevo inventario, hashes y estado Git. Backend: dos casos S7-C de perfiles, su import y documentación A–E/decisiones. Frontend: formularios S7-B-001 aprobados, regla de foco S7-D-002, tests reales/controlados/infraestructura y copias canónicas, decisiones. AdminWeb: infraestructura E2E y documentación de excepción. **E no agrega código productivo o pruebas versionadas**; sus sondas quedan ignoradas en `.local/`.
- S7-B-001: ambos formularios conservan SHA-256 `905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775`; cuerpos de regresiones controladas/reales intactos. S7-D-002: `identity.scss` Web/móvil conserva únicamente el contorno aprobado; ocho regresiones finales de D satisfactorias, sin cambio posterior que justifique repetirlas.
- Modelos, contratos, temas, logos, ocho manifiestos/lockfiles y seis migraciones no se reescriben. La diferencia de temas/CRLF de AdminWeb registrada en D continúa sin cambiar tokens o diseños.
- No se detectan fuentes/fixtures/dumps/archivos temporales accidentales **en los archivos versionados o no ignorados propuestos**. El script de fixture oficial y los tests con datos sintéticos son deliberados; no se confunden con datos de usuario reales para eliminar. Generaciones de E, logs, configuración privada y evidencia histórica permanecen ignorados; no se borran por limpieza indiscriminada.
- Revisión de exposición dirigida sobre los tres inventarios: cinco coincidencias, todas descartadas tras lectura —dos DSN con marcador de sustitución en `.env.example`, contraseña deliberada del PostgreSQL efímero de CI y dos ejemplos de la skill de seguridad—. No se hallan credenciales reales en esos patrones ni archivos privados no ignorados. Se comprueba que `.env` y el archivo privado de A están ignorados, sin imprimirlo. **No es un escaneo exhaustivo por entropía ni de todo el historial Git**; confianza alta en las coincidencias revisadas, limitada fuera del alcance.
- No hay parches de seguridad nuevos aplicados. S7-D-001 no tiene una remediación aprobada en E; antes de aplicar cualquier propuesta futura deberá revisarla el propietario.

## 9. Git y CI

Las tres ramas siguen en `feature/etapa-7-validacion`, con los HEAD de§2, índice sin cambios preparados y cambios locales sin commit. Main local conserva Backend `3b4a3ee6b7ae3cd74efadf1e97d5d2f8051024c2`, Frontend `f0e0df6dc85d2e86ca57edf9f6d79e1895fd4317` y AdminWeb `36ac9d4eb2bb5fbbe23e5fd173f81c7f1f1f2f33`. No se hace fetch, publicación o modificación remota en este bloque.

CI histórico reutilizado de A para los SHA base: Backend run43957611844, Frontend43957625643 y AdminWeb43957639046, satisfactorios cuando se verificaron el16/11. **No certifican el working tree actual ni la ausencia del aviso publicado después.** No se ejecuta o relanza CI remoto; las correcciones y pruebas locales aún no forman parte de un commit integrado.

Se inspeccionan los tres workflows actuales: conservan `npm audit --audit-level=low` sin continue-on-error ni umbral relajado. Sus baterías no se declaran verdes por extrapolación; una auditoría con los resultados conocidos falla esa puerta. El formato Linux del SHA histórico no convierte en exitosos los comandos estrictos fallidos de estos checkouts Windows. La ausencia histórica de protección de develop permanece como riesgo de gobierno, no se consulta ni modifica de nuevo GitHub.

## 10. Evidencias y condiciones de cierre

Archivos ignorados de Backend `.local/reports/`:

- `stage7-block-e-check.json`, logs `stage7-block-e-{openapi-lint,openapi-bundle,generate-1,generate-2,sandbox-distribution,contract-tests,backend-lint,backend-types,backend-format,backend-format-eol-auto,backend-build}.log`.
- `stage7-block-e-routes.json`:20 operaciones/operationId y método de comparación.
- `stage7-block-e-persistence.json`: lectura de catálogos de dos bases aisladas, modo read-only y definiciones sin datos personales.
- `stage7-block-e-artifacts.json`: inventario SHA, diff, catálogos, artefactos/arranque, coincidencias de exposición sin valores y diagnóstico EOL; `stage7-block-e-admin-format-{full,eol-auto}.log` conservan ambos resultados.
- `stage7-block-e-trace.json` y `stage7-block-e-deps-{backend,web,mobile,admin}.json`: resolución instalada y trazabilidad RF/candidato.
- Sondas reproducibles propias: `.local/stage7-block-e-{check,artifacts,persistence,trace}.mjs`, `.local/stage7-block-e-routes.ts`. El código de esos auxiliares no se instala ni modifica herramientas o servicios. El árbol `.local/stage7-block-e/` contiene exclusivamente bundle, generaciones, distribución y temporales propios.

**Pendientes para un cierre técnico definitivo:**

1. Resolver S7-D-001 mediante remediación autorizada, estable y verificable; repetir auditorías completas bajo umbrales existentes y regresiones afectadas. La excepción no satisface ese criterio y llega a revisión24/11 sin renovación tácita.
2. Acreditar formato estricto íntegro sin el desajuste EOL del checkout; el diagnóstico `auto` no sustituye los resultados fallidos. Revisar el texto introductorio histórico S7-E-002 sin alterar inadvertidamente el contrato.
3. Revisión y decisión del propietario sobre E y sobre la conformidad final de Fase1. Si luego autoriza publicación/integración, fijar commits/ramas/PR propios, ejecutar su CI y revisar los cambios antes de integrar. Nada de ello está autorizado ahora.
4. Distinguir límites aceptados de Fase1 local de aceptación productiva/nativa futura: R2/SMTP externo/TLS, Android/iOS/almacenamiento seguro, otros motores/lectores/zoom nativo y cobertura no exhaustiva de accesibilidad siguen sin certificarse. No se adelantan funcionalidades de fases posteriores para cerrar esta revisión.

**No apareció un nuevo defecto funcional bloqueante que requiriera un parche productivo.** E deja visibles las condiciones técnicas incumplidas; no declara Fase1 aprobada completamente, seguridad garantizada o preparación para despliegue. Se detiene aquí y espera revisión del propietario antes de cualquier publicación, integración o decisión de cierre.

## 11. Corrección autorizada de formato e introducción OpenAPI (21/11/2026)

### Alcance y causa confirmada

El propietario aprueba el diagnóstico en lectura y autoriza únicamente la política LF, la reparación del lote60 Backend/6 AdminWeb y la introducción OpenAPI. No se corrige lógica, interfaz o API. La configuración de sistema `core.autocrlf=true` producía CRLF en checkout, mientras Prettier3.10.1 instalado/bloqueado exige LF por defecto. Backend solo tenía la protección de skills en `.gitattributes`; AdminWeb no tenía ese archivo. No había una regla Git LF para los archivos afectados ni end_of_line en su configuración de editor. Los66 eran preexistentes y no tenían cambios de contenido de Etapa7: HEAD e índice eran idénticos LF y el árbol solo difería por CRLF.

Se captura primero una línea base de archivos, índice, HEAD/main, diff y181 reportes históricos de primer nivel. Se valida el lote completo antes de la primera escritura; inmediatamente antes de cada conversión se exige de nuevo el mismo hash capturado y que CRLF→LF coincida con HEAD/índice. No aparecen diferencias adicionales ni archivos que deban sobrescribirse a pesar de cambios ajenos. Se usa exclusivamente sustitución de finales de línea, no `prettier --write` sobre fuentes, reset, restore o renormalización del índice.

### Archivos versionables de esta corrección

| Ruta                                              | Cambio de esta autorización                                                                                   |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `FCMatch-Backend/.gitattributes`                  | Política text eol=lf para TS/MJS/JSON/MD/YAML/YML comprobados; excepción original de skills intacta           |
| `FCMatch-AdminWeb/.gitattributes`                 | Nuevo archivo; LF para TS/MJS/JS/JSON/MD/YML/HTML/SCSS y `.prettierrc`, formatos presentes en su comprobación |
| `FCMatch-Backend/docs/openapi.yaml`               | Exclusivamente las tres líneas históricas dentro de info.description                                          |
| `FCMatch-Backend/docs/decisiones.md`              | Autorización, política acotada y referencias de seguimiento                                                   |
| `FCMatch-AdminWeb/docs/decisiones.md`             | Decisión equivalente y preservación del alcance AdminWeb                                                      |
| `FCMatch-Backend/docs/fase-1-etapa-7-bloque-e.md` | Esta actualización, sin borrar el diagnóstico o los fallos anteriores                                         |

Cuatro de estas rutas ya estaban versionadas; `.gitattributes` AdminWeb es nuevo y el informe E ya era una entrega local no versionada. No se preparan en el índice ni se crean commits. Los cambios acumulados de etapas anteriores siguen presentes y no se atribuyen como cambios nuevos a esta corrección.

Los atributos incluyen exclusiones explícitas para package-lock.json, modelos generados, AGENTS.md y DERCAS.md, manteniendo en esos archivos el comportamiento anterior. No se añade regla para SQL o binarios. La regla Backend `.opencode/skills/** -text -whitespace` y su comentario original se conservan; no se modifica ningún byte de las skills. No se cambia core.autocrlf/core.eol global o local, ni la configuración de Prettier/editor.

### Archivos reparados solo en el árbol de trabajo

**Se convierten66 archivos:60 Backend y6 AdminWeb.** Al terminar la conversión, los66 coinciden exactamente en bytes con HEAD e índice. Solo después se cambia la introducción OpenAPI, por lo que el resultado final es:

- **59 Backend** reparados exclusivamente en el árbol:1 workflow,9 documentos Markdown,3 archivos de raíz (eslint.config.mjs,package.json,README.md),8 scripts,28 fuentes TS y10 pruebas TS.
- **6 AdminWeb** reparados exclusivamente en el árbol: `.github/workflows/ci.yml`, `package.json`, `playwright.config.ts`, `README.md`, `src/app/shared/design/theme-toggle.ts` y `src/styles/themes.scss`.
- **1 Backend adicional:** OpenAPI recibió la misma conversión LF y luego el cambio documental intencionado.

En consecuencia, **65 reparaciones no añaden un cambio de contenido a Git**. No se convierten archivos fuera de esa lista. El inventario completo de66 rutas, hashes CRLF anteriores, hashes LF canónicos y recuentos de líneas está en `.local/reports/stage7-block-e-local-fix-normalization.json`. Los manifiestos package.json incluidos en el lote solo cambian sus finales de línea físicos; su contenido canónico y sus declaraciones de dependencias permanecen idénticos. Los ocho lockfiles/manifiestos no se confunden: los **cuatro lockfiles** conservan sus bytes, mientras dos manifiestos físicos cambian solo por la reparación autorizada de EOL.

### OpenAPI y modelos

Se sustituye únicamente:

```yaml
Contrato de identidad de Fase 1 (RF-01 a RF-06).
Las operaciones de identidad, perfiles y health de este contrato están implementadas.
El estado por operación se indica mediante x-implementation-status.
```

Los párrafos siguientes de navegador/HttpOnly/Fase11 y trazabilidad permanecen. Se generan bundles JSON de la copia anterior y del documento posterior; al retirar únicamente info.description, los objetos completos son idénticos. Por tanto se conservan versión, paths, métodos, operationId, esquemas, DTO contractuales, seguridad y todos los demás campos. El descriptor actualizado no supone declarar aprobada Fase1.

Dos regeneraciones independientes con el generador/plugin existentes, en directorios nuevos ignorados, son idénticas en bytes y mantienen SHA-256 LF `e9907b78d4e9a86b884ed30c6c8db1d819e147ee31a77775419c9b10bb4ea578`. Coinciden normalizando solo EOL con los cuatro modelos existentes; no se sobrescribe ninguno. Sus bytes originales CRLF/LF se conservan, incluida la diferencia ya documentada de Backend/AdminWeb.

### Verificaciones ejecutadas

| Comprobación                                                     | Resultado                                                                        |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Guardias antes de escritura, lote completo y por archivo         | 66/66 conformes; HEAD/índice y contenido LF exactos                              |
| `git ls-files --eol`                                             | Lote reparado con i/lf y w/lf; archivos protegidos fuera del lote sin conversión |
| `git check-attr text eol`                                        | Reglas LF y exclusiones verificadas; skills mantienen text unset                 |
| `git diff --check`, tres repositorios                            | Sin errores                                                                      |
| `npm run format:check`, Backend                                  | **Exit0, estricto, sin end-of-line auto**                                        |
| `npm run format:check`, AdminWeb                                 | **Exit0, estricto, sin end-of-line auto**                                        |
| `npm run api:lint`                                               | Exit0, sin cambiar reglas Redocly                                                |
| Contrato de identidad                                            | **7/7 satisfactorias**, entorno sintético sin dotenv o servicios reales          |
| Bundle anterior/posterior                                        | Única diferencia info.description                                                |
| Regeneración de modelos, dos salidas aisladas                    | Reproducible; cuatro copias preservadas                                          |
| Checkout simulado con filtros reales de Git y core.autocrlf=true | 86/86 entradas formateables Backend y37/37 AdminWeb pasan Prettier en memoria    |

La simulación usa los bytes de HEAD y los atributos actuales de trabajo, sin clon, checkout adicional o instalación de paquetes. No se presenta como una instalación física limpia en Windows/Linux. La política LF prevalece sobre la conversión automática y el resultado se contrasta con el formateador instalado/bloqueado, pero no se ejecuta CI remoto.

Se repite el formato estricto después de actualizar esta documentación. No se repiten builds, navegadores, integraciones o migraciones: no cambia el contenido canónico ejecutable, y el único cambio de contrato es prosa de info.description. Se reutilizan las regresiones aprobadas conforme a los hashes conservados, sin presentarlas como nuevas ejecuciones.

### Diff, preservación y evidencias

Se comparan los bytes capturados, el diff acumulado anterior/posterior y el índice. No se añaden65 modificaciones de fuentes a Git; entre los66 objetivos solo OpenAPI tiene un diff intencionado de tres líneas eliminadas/tres añadidas. Los demás diffs nuevos corresponden a los dos archivos de atributos y los registros documentales de seguimiento. El diff previo de `tests/integration/profiles.test.ts`, los formularios y tests Frontend, y la infraestructura AdminWeb se conserva sin cambios adicionales.

S7-B-001 mantiene sus dos formularios con SHA-256 `905c5580fb2988ed2766766ce938ca8558e7f23d9fec1a696efbe33cefd5f775` y sus regresiones intactas. S7-D-002 conserva el contorno aprobado y sus pruebas. Frontend no recibe cambios de esta corrección. Se verifican hashes de migraciones SQL, cuatro lockfiles, cuatro modelos, imágenes/logos y archivos de skills; los archivos Prettier/configuración global tampoco se alteran. El contenido de las pruebas normalizadas sigue siendo exactamente el de su blob Git y las regresiones locales adicionales conservan sus bytes.

Evidencias nuevas, ignoradas en Backend y sin sobrescribir las anteriores:

- `.local/reports/stage7-block-e-local-fix-before.json`: hashes y diff de entrada,66 objetivos y181 reportes históricos inventariados.
- `stage7-block-e-local-fix-normalization.json`: conversión pura y coincidencia canónica por archivo, antes del cambio de prosa.
- `stage7-block-e-local-fix-check.json` y logs `*-backend-format`, `*-admin-format`, `*-api-lint`, `*-before-bundle`, `*-after-bundle`, `*-contract-tests`, `*-generate-1`, `*-generate-2`: resultados y alcance.
- `stage7-block-e-local-fix-{backend,admin}-eol.log`, `stage7-block-e-local-fix-FCMatch-{Backend,AdminWeb}-attributes.log`: finales de línea/atributos observados.
- `stage7-block-e-local-fix-FCMatch-{Backend,AdminWeb,Frontend}-{diff-before.patch,diff-after.patch,status-before.log,status-after.log}`: comparación de candidato, sin aplicar esos parches.
- `stage7-block-e-local-fix-summary.json`: preservación final, archivos físicos modificados y rutas versionables intencionadas.

Sondas propias `.local/stage7-block-e-local-fix-{guard,check,final}.mjs`; entradas de generación y bundle dentro de `.local/stage7-block-e-local-fix/`. Se usan variables del SO permitidas, entradas locales confiables, timeouts de180s y configuración sintética de contrato sin conexiones reales. Ningún migrador, limpieza de datos, instalación, servicio nuevo o tarea nativa se ejecuta. Un intento inicial de inventario de extensiones usó un directorio duplicado y falló antes de cualquier escritura; se corrigió únicamente la ruta de la sonda. No fue una diferencia del candidato ni una alteración de evidencia histórica.

### Estado y pendientes restantes

**S7-E-001 y S7-E-002 quedan corregidos/verificados localmente, pendientes de revisión del propietario**, no de publicación automática. Los fallos estrictos del18/11 y sus diagnósticos se conservan como historia válida; las comprobaciones del21/11 son evidencia nueva de resolución, no sustituciones de aquellos logs. Los hashes físicos del candidato después de normalizar difieren legítimamente en esos66 archivos y se registran por separado; los SHA de informes y matrices anteriores siguen identificando su candidato histórico.

**S7-D-001 permanece abierto, severidad alta.** Se conservan las auditorías completas fallidas del17/11 (Backend9/Web21/móvil21/AdminWeb21 entradas altas propagadas, exit1) y la parcial Backend omit-dev0/exit0 separada. No se ejecuta audit fix ni una nueva auditoría en esta corrección. La excepción aprobada17/11 mantiene revisión **24/11/2026**, sin renovación automática. No se interpreta esta autorización como ampliación a publicación, CI remoto o producción.

Siguen pendientes la remediación autorizada de S7-D-001, auditorías completas satisfactorias bajo los umbrales actuales, revisión del propietario y cualquier decisión posterior de publicación/integración/CI del candidato. Los límites productivos/nativos y de accesibilidad no comprobada de§10 siguen vigentes. **Sin commits, push, PR, fusiones, cambios en main, Fase2, despliegues o declaración de Fase1 completada. Detenerse y esperar revisión.**
