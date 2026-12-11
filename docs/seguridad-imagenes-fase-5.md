# Revisión de seguridad focal — imágenes Fase 5 (02/12/2026)

| Estado final en alcance revisado                     | Crítica | Alta | Media | Baja |
| ---------------------------------------------------- | ------: | ---: | ----: | ---: |
| Hallazgos abiertos confirmados                       |       0 |    0 |     0 |    0 |
| Hallazgos previos abordados por el bloque autorizado |       0 |    0 |     1 |    1 |

Alcance: TypeScript/Express, carga de avatar y reporte, procesamiento sharp, adaptadores S3, permisos y persistencia/ciclo de vida de imágenes. Skill `security-review` y referencias, revisión estática independiente, auto-verificación y pruebas focales. No es auditoría global ni garantía de ausencia de vulnerabilidades. No se aplica ningún parche adicional fuera de la autorización de imágenes.

## Disponibilidad — MEDIA, confianza media/alta

Antes `src/modules/matches/routes/matches.ts` liberaba cupos con `res.once('close', release)`: un socket cerrado podía dejar procesamiento activo y aceptar más trabajos. Ahora la envoltura de `controller.report` libera en `finally`, al terminar realmente. El procesador compartido limita a dos trabajos por proceso y libera incluso ante errores; mantiene límites de entrada comprimida/píxeles/dimensiones. Prueba focal de desconexión asegura que cuatro reportes pendientes continúan ocupando cupos y el quinto devuelve503. No se promete limitar memoria de todo Node o múltiples réplicas ni cancelar un reporte ya iniciado al desconectar.

## Animaciones — BAJA, confianza alta

El avatar anterior solo usaba `animated:false` y metadata.pages, sin inspección APNG. Ahora ambos usos inspeccionan chunks PNG para acTL, WebP para ANIM/ANMF/flag de animación, además de metadata y decodificación estricta. Tests generan una WebP de dos cuadros distintos (cuadros idénticos se fusionan por el encoder y no sirven de fixture animada), rechazan APNG, corrupciones, MIME falso, exceso de bytes/píxeles/dimensión y formatos no admitidos.

## Integridad y privacidad — sin hallazgos nuevos confirmados, confianza alta en controles probados

- CSRF, origen y sesión antes de leer multipart. Actores y estado/versiones de reporte comprobados antes de procesar y de nuevo en la transacción final.
- Crop estricto, numérico entero, sin claves extra; se valida contra dimensiones orientadas. Nunca acepta rutas ni URLs, no hay fetch de imágenes suministradas por usuario.
- Recodificación única elimina metadatos y cargas añadidas. Resultado interno lleva identidad WeakMap y digest SHA-256; almacenamiento toma copia defensiva y rechaza falsificación/alteración. No es una firma criptográfica para transporte externo, solo frontera interna del proceso.
- Nuevas claves opacas aleatorias .webp. GET/borrado siguen admitiendo claves históricas. Bucket privado, no ACL pública, `no-store`, IfNoneMatch al subir y URLs de evidencia60s tras permisos. Una URL emitida puede durar hasta su expiración tras revocar acceso (comportamiento previo documentado).
- Sesión revocada durante upload no activa una foto nueva. Se conservan reserva/activación/retiro, limpieza reintentable, protección ante COMMIT ambiguo, auditoría append-only e inmutabilidad de resultados confirmados.
- Migración aditiva amplía MIME sin transformar datos. Dos evidencias históricas no se truncan ni se borran al imponer cardinalidad nueva; sustituidas permanecen hasta Finalizado y Cancelado conserva.

## Dependencias y exposición

`npm audit --json`: **0 vulnerabilidades**, incluidas desarrollo. sharp instalado0.35.6 coincide con npm estable y documentación oficial; sin nueva dependencia/lock alterado. No se copian CVE/valores de la watchlist de la skill sin comprobación. Parches pendientes ajenos al procesamiento quedan documentados por alcance exclusivo; TS7 conserva incompatibilidad publicada con ESLint/Angular.

Revisión de archivos modificados y configuración de transporte: sin nuevas credenciales/tokens/URLs firmadas persistidas en archivos versionados. Perfiles, secretos, logs y capturas permanecen ignorados en `.local`; las fixtures contienen solo datos sintéticos. No se inspeccionan/divulgan valores personales. El adaptador R2 no se sustituye; pruebas efectivas con SeaweedFS, no se atribuye ejecución remota R2/Linux.

Resultados concretos, logs y limitaciones en `fase-5-backend.md` e `imagenes-webp-fase-5.md`.
