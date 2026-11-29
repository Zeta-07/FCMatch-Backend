# Fase 1, Etapa 7 — Bloque A: entrega y entorno aislado

**Aceptación del propietario — 21/11/2026:** las verificaciones locales de los Bloques A–E quedan aceptadas en sus respectivos alcances, incluida la corrección mínima LF/OpenAPI. S7-D-001 continúa abierto, con severidad alta; las auditorías completas permanecen fallidas. La revisión de la excepción está prevista para el 24/11/2026, sin renovación automática. No existe conformidad técnica completa ni se autoriza publicación, integración o cierre definitivo de la Fase 1. Los estados y resultados anteriores se conservan como historial. La autorización posterior se limita a las notas documentales y los ocho commits locales en `feature/etapa-7-validacion`, sin push, PR, fusiones ni modificaciones de `main` o `develop`.

Fecha: 16/11/2026. Resultado: **satisfactorio para preparar la aceptación; Bloque B no iniciado**. El propietario aprobó el plan y autorizó únicamente este bloque. No se valida todavía el cierre de Fase 1 ni se implementa funcionalidad.

Actualización posterior: el propietario aprobó Bloque A y autorizó Bloque B. Su ejecución parcial y el bloqueo funcional S7-B-001 se documentan en `fase-1-etapa-7-bloque-b.md`. Los resultados de este informe conservan su alcance técnico; no equivalen a aceptación funcional integral.

## 1. Candidato fijado y Git

Se ejecutó fetch de los tres remotos. Los tres develop estaban limpios, coincidían con origin/develop (0 por delante y 0 por detrás) y contenían los PR #5 fusionados:

| Repositorio | Commit integrado de develop              | CI de ese commit                                                                                       |
| ----------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Backend     | 718ba9cc176806e0490789ee6d02d60740c54e9f | [43957611844](https://github.com/Zeta-07/FCMatch-Backend/actions/runs/43957611844): completed/success  |
| Frontend    | 873a3283a69bf6a9347839c4c6c9d6ba4b5edc65 | [43957625643](https://github.com/Zeta-07/FCMatch-Frontend/actions/runs/43957625643): completed/success |
| AdminWeb    | ef6c863bd7739a86ec270834e9d368a18e29e293 | [43957639046](https://github.com/Zeta-07/FCMatch-AdminWeb/actions/runs/43957639046): completed/success |

No se relanzaron baterías completas ni CI: se verificó su pertenencia al SHA aprobado. No se hizo push, commit, merge o cambio en main. Se creó únicamente la rama local Backend `feature/etapa-7-validacion` para este informe; Frontend/AdminWeb permanecen en develop sin modificaciones. El código de producción, manifiestos, lockfiles, migraciones y configuración .env permanecen intactos. La rama documental conserva el mismo HEAD que develop hasta una futura autorización de publicación.

Main remota se mantiene en Backend 3b4a3ee6b7ae3cd74efadf1e97d5d2f8051024c2, Frontend f0e0df6dc85d2e86ca57edf9f6d79e1895fd4317 y AdminWeb 36ac9d4eb2bb5fbbe23e5fd173f81c7f1f1f2f33. La ausencia conocida de protección de develop se conserva como riesgo, no se cambió la configuración GitHub.

## 2. Inventario comprobado

| Elemento                             | Versión observada                                     |
| ------------------------------------ | ----------------------------------------------------- |
| SO                                   | Windows x64                                           |
| Node / npm / Git                     | 26.13.0 / 12.2.2 / 2.54.0.windows.1                   |
| PostgreSQL servidor y herramientas   | 18.6                                                  |
| SeaweedFS                            | 4.53, commit 4ab66fb76da83700739f5839e62fcaf15fb7d02a |
| Angular / CLI / Ionic, tres clientes | 22.2.4 / 22.2.7 / 9.0.11                              |
| TypeScript, cuatro paquetes          | 6.0.3                                                 |
| Capacitor core/cli móvil             | 8.6.2 / 8.6.2                                         |
| Playwright Web/móvil; AdminWeb       | 1.65.1; 1.65.0                                        |
| ESLint Web/móvil; Backend/AdminWeb   | 10.15.0; 10.14.0                                      |
| Prettier, cuatro paquetes            | 3.10.1                                                |
| Express / pg / Argon2 / jose         | 5.3.0 / 8.23.1 / 0.45.2 / 6.2.17                      |
| Nodemailer / smtp-server / Sharp     | 10.5.0 / 3.21.4 / 0.35.5                              |
| AWS client-s3                        | 3.1169.0                                              |

Las versiones instaladas anteriores coinciden con sus lockfiles. Angular CLI se comprobó con ng version; no se instaló Ionic CLI por la excepción existente. No se ejecutaron comandos Capacitor ni builds nativos.

El archivo local windows_amd64.zip de SeaweedFS coincide con el SHA-256 fijado en scripts/download-storage.mjs: d458d60e6a4120a64244b0ad7bc02cbc0e2fca71a7f775a88edc01da3b435cd7. El ejecutable extraído tiene SHA-256 38c92cf30b098ffcad2b7b6d2702c317ef20b8571d252fd44d07e83517c1353b; son artefactos distintos y sus hashes no deben confundirse.

### Dependencias disponibles, sin actualización

El inventario npm outdated detectó, entre otras: AWS 3.1170.0, Redocly 2.79.0, Nodemailer 10.6.0, smtp-server 3.21.6, typescript-eslint 8.73.0, angular-eslint 22.7.0 y mantenimiento de ESLint/Playwright en Backend/AdminWeb. También siguen disponibles Angular 22.2.6 y TypeScript 7.0.2 frente a las excepciones aprobadas.

No se alteran dependencias del candidato para un bloque de inventario sin autorización de código. Outdated no acredita vulnerabilidad ni incompatibilidad; la auditoría y la resolución del mantenimiento pendiente se evaluarán en el bloque de calidad, manteniendo las excepciones documentadas. No se afirma que todas las dependencias sean las últimas ni que una auditoría actual haya pasado en este bloque.

## 3. Servicios reales y límites de red

- PostgreSQL disponible en 127.0.0.1:5433; API de desarrollo 127.0.0.1:3000 con health 200, database connected.
- SMTP local 127.0.0.1:1025: verify y envío técnico sintético aceptados, sin cuentas, enlaces o tokens. Además se inició un receptor SMTP efímero en loopback, se confirmó recepción real en memoria y se descartó contenido al cerrarlo, reproduciendo el mecanismo del arnés.
- SeaweedFS S3 127.0.0.1:8333: credencial test con HeadBucket y escritura/lectura/borrado de un objeto técnico propio; claves originales del bucket test sin cambios. Acceso de esa identidad al bucket dev denegado con 403. El bucket de test tenía un objeto previo: se preservó y no se inspeccionó su contenido ni se atribuyó como fixture eliminable.
- Web4200 y móvil8100 estaban activos. Los puertos 3006/4300/4301 quedaron libres al finalizar. AdminWeb4201 no estaba iniciado: sus pruebas existentes levantan su servidor efímero cuando corresponda; no es necesario mantenerlo activo para este bloque.

No se expusieron servicios a LAN/Internet ni se modificó su configuración. Se mantiene la limitación de SeaweedFS como entorno local de confianza, no un despliegue productivo.

## 4. Bases nuevas y aislamiento

Las bases anteriores fcmatch y fcmatch_test contenían datos; no se reutilizaron para escrituras ni se limpiaron. Se crearon exclusivamente:

- `fcmatch_s7a_20261116_8bcf287d_test`: candidata para aceptación posterior.
- `fcmatch_s7a_20261116_8bcf287d_repro_test`: reproducción independiente del esquema.
- Rol propietario de ambas: `fcmatch_s7a_20261116_8bcf287d`, LOGIN con NOSUPERUSER, NOCREATEDB, NOCREATEROLE y NOREPLICATION, con contraseña aleatoria no publicada.

El administrador se utilizó únicamente para crear estos recursos nuevos y configurar UTC en ellos; no se otorgaron privilegios nuevos sobre recursos existentes. Con el nuevo rol se verificó rechazo 42501 al intentar leer la tabla users en ambas bases anteriores (consulta LIMIT 0, sin leer filas).

Se compararon antes/después recuentos y digests en memoria de users, sessions, action_tokens, login_attempts y avatar_objects, además del estado de las secuencias de fcmatch y fcmatch_test: idénticos. No se modificaron datos anteriores ni se consumieron sus IDs públicos.

Las conexiones técnicas con opciones equivalentes al pool de la aplicación utilizaron UTC. El valor por defecto del servidor para conexiones simples era America/Bogota; no se cambió globalmente, ya que src/shared/db/pool.ts establece timezone=UTC. Ambas bases nuevas tienen UTC propio.

## 5. Migraciones y reproducibilidad

En cada base inicialmente vacía se ejecutó el migrador existente dos veces, usando DATABASE_URL sobrescrita solo en el entorno del proceso, sin editar .env. La primera aplicación registró las seis migraciones y la segunda fue idempotente:

1. 1793836800000_infrastructure
2. 1794355200000_identity
3. 1794441600000_avatar_lifecycle
4. 1794441601000_avatar_key_alignment
5. 1794596400000_public_number_expand
6. 1794596401000_public_number_finalize

Se verificaron las cinco tablas de identidad vacías, UUID, timestamps con zona y public_number integer NOT NULL. Se conservaron hashes de los seis archivos; ninguno fue editado.

Se compararon dumps schema-only con pg_dump18.6, sin owners/privilegios/comentarios y normalizando únicamente el token aleatorio restrict/unrestrict y los finales de línea. Ambos esquemas fueron idénticos: SHA-256 b15f46d9117b10a8c4e9b6f8fce3532fcae3ede1377e01d45beb0f174e5fdacd.

No se ejecutaron Down, restauraciones ni cambios sobre bases anteriores. Esta prueba acredita instalación desde cero e idempotencia, no sustituye las pruebas futuras de integridad funcional, backfill o recuperación productiva.

## 6. Preparación de aceptación, sin ejecutar Bloque B

Se inició como hijo IPC el scripts/identity-browser-fixture.ts existente, con NODE_ENV=test, run ID sintético y TEST_DATABASE_URL de la base nueva. El arnés conectó PostgreSQL, su SMTP efímero y el bucket test real, notificó ready y sirvió health 200 en 3006. Se solicitó stop: confirmó cleaned con cero usuarios y cerró sus recursos. No se registraron cuentas, verificaron correos, iniciaron sesiones ni ejecutaron recorridos Playwright.

Se comprobó arranque/cierre headless de Chromium, sin navegación funcional ni perfil personal:

- Web/móvil: 159.0.8154.6, revisión Playwright1255.
- AdminWeb: 158.0.8127.18, revisión1254.

La revisión1254 faltaba tras el mantenimiento anterior; se descargó únicamente el navegador con el CLI Playwright ya instalado, sin modificar package.json o lockfiles. Se verificaron después los tres arranques.

## 7. Incidencias y evidencias locales

- Primer intento administrativo usó el nombre estándar postgres y recibió 28P01 antes de crear recursos. Una consulta de solo lectura identificó el superusuario real fcmatch_admin; la credencial existente funcionó con ese nombre. Resuelto sin cambiar contraseñas, permisos existentes o código de producción.
- La sonda inicial del inventario usó una ruta de comprobación de versión inexistente; se sustituyó por weed.exe version. La sonda conjunta que cargaba varias copias de @playwright/test fue rechazada por su protección; se corrigió usando playwright-core para comprobar los binarios. Son incidencias del diagnóstico, no defectos del producto.
- Ningún bloqueo de preparación permanece abierto. Dependencias actualizables, pendientes productivos/nativos y protección de develop continúan como observaciones, sin declaración de seguridad productiva.

Evidencias detalladas ignoradas por Git:

- `.local/reports/stage7-block-a.json`: resultados sanitizados, hashes de migraciones, comparación de datos, esquema y sondas.
- `.local/stage7-block-a.mjs`: sonda técnica local usada, no código de producción.
- `.local/stage7-block-a-private.json`: conexión privada del rol nuevo; no imprimir, versionar, adjuntar ni copiar a Engram. No exportar su contenido al informe.

Las bases/rol nuevos quedan preparados y vacíos para continuar después de aprobación; no se eliminaron. El objeto canario S3 propio fue borrado y el original quedó intacto. Para Bloque B se deberá cargar únicamente TEST_DATABASE_URL desde el archivo privado al proceso, mantener DATABASE_URL anterior distinta para las protecciones del arnés y ejecutar Web/móvil secuencialmente. No reutilizar por omisión el fcmatch_test anterior, no editar .env ni registrar DSN. La limpieza final de las bases nuevas se hará acotada a estos nombres y cuando ya no se necesiten.

## 8. Puerta de avance

Entrega/CI fijados, versiones registradas, PostgreSQL/SMTP/S3 accesibles, aislamiento comprobado, esquema reproducible y arnés/navegadores listos: cumplidos. No hay pruebas funcionales de Bloque B contabilizadas, ni baterías completas repetidas, commits, push o fusiones. El único archivo versionable nuevo es este informe en una rama local separada.

**Detenerse aquí y esperar aprobación expresa antes del Bloque B. No iniciar Fase 2 ni modificar main.**
