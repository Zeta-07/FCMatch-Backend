# Fixture real de aceptación de notificaciones

`scripts/notifications-browser-fixture.mjs` compone la API real y PostgreSQL, sin rutas HTTP auxiliares ni productores ficticios de producción. Solo sirve para aceptación automatizada Web/móvil, no para iniciar el API de revisión.

## Requisitos y ejecución

- Node 26 y dependencias del lock instaladas en el Backend explícito.
- Lanzar con `fork` de Node, canal IPC y `execArgv: ['--import', 'tsx']` resuelto desde ese Backend. No ejecutar como comando CLI independiente.
- Cargar el entorno aislado únicamente en memoria del padre y heredarlo al hijo; nunca imprimirlo ni guardarlo en artefactos de navegador.
- `NODE_ENV=test`, `TEST_DATABASE_URL` PostgreSQL loopback puerto **5544**, base exacta **fcmatch_phase2_test**, sin query ni fragmento y distinta de `DATABASE_URL`. También comprueba `current_database()` antes de migrar/crear fixtures.
- `FCMATCH_NOTIFICATIONS_BACKEND_ROOT`: ruta absoluta al Backend/copia fiel con sus dependencias. Todas las importaciones y migraciones se resuelven desde allí; no desde Frontend ni desde el directorio actual.
- `FCMATCH_NOTIFICATIONS_API_PORT`: **3007** por defecto, o **3008**. Escucha exclusivamente en `127.0.0.1`; CORS limitado a `http://localhost:4300` y `http://localhost:4301`.

El padre espera `{type:'ready', api, accounts}`. Las credenciales sintéticas solo viajan por IPC en memoria: no registrar el mensaje. Crea dos usuarios nuevos con prefijo aleatorio y 25/3 notificaciones propias mediante el servicio real en transacciones. Almacenamiento deshabilitado; enviar correo provoca fallo. Los IDs destino sintéticos no implementan módulos futuros.

## Protocolo IPC

Enviar `{id: numero, command: 'snapshot'|'seed-race'|'stop'}`. Responde `{type:'reply',id,ok,value}`; un comando desconocido falla sin exponer excepciones.

- `snapshot`: contadores reales total/active/read/unread/deleted de ambos titulares.
- `seed-race`: una emisión sintética adicional al primer titular, exclusivamente para comprobar actualización concurrente.
- `stop`: cerrar listener y borrar en transacción exclusivamente notificaciones, tokens, sesiones y usuarios de los IDs creados por este proceso; limpiar solo hashes de abuso derivados del secreto aleatorio de esta ejecución. Verifica que no quedan esos usuarios y desconecta IPC.

El padre debe llamar y esperar `stop` en `finally`. La desconexión IPC inesperada también intenta limpiar; una terminación forzada del sistema no garantiza ejecutar código de limpieza. Nunca usar eliminación global, truncado, restauraciones ni esquemas/bases de desarrollo. No almacenar tokens, cookies o storage-state y no reutilizar estas cuentas para revisión manual.

Consumidor: los escenarios `notifications-real.spec.ts` Web/móvil de `FCMatch-Frontend`, gestionados en su repositorio independiente. La fixture permanece versionada aquí para que la aceptación no dependa de archivos ignorados de una sesión.

Comprobación propia: `npm run test:notifications-fixture` en el entorno aislado configurado. Vive en `tests/acceptance/`, fuera del glob de integración genérico: sus guardas deliberadamente exigen 5544/base exacta y no deben relajarse para el PostgreSQL efímero de CI en 5432. El rechazo sin IPC sí se comprueba en las unitarias generales. La validación local completa ejecuta también esta aceptación de forma explícita; no es un skip ni exclusión de una prueba de negocio anterior.
