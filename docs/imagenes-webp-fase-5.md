# Fase 5 — imágenes y entrega a DeepSeek (02/12/2026)

Alcance autorizado: solo Backend, sin publicación/PR/fusión/Fase 6. Base local `4e06703` en `feature/fase-5-backend`; no se parte de un checkout remoto anterior. Datos personales y demo no se migran ni se reinician. Solo PostgreSQL aislado 5546 (`fcmatch_phase4_test`) y SeaweedFS 28333; no usar reset/down/seed demo.

## Antes y después

Antes: avatares PNG/JPEG/WebP recodificados sin reducir ni imponer cuadrado; evidencias 1–2 PNG/JPEG recodificadas dos veces, sin orientar/reducir. Ahora: procesador compartido, nueva evidencia exactamente una, WebP único almacenado y una sola codificación en el flujo de reporte normal. No se guarda el original.

| Regla             | Avatar                                                                                                                             | Evidencia                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Entradas          | PNG, JPEG, WebP estáticos reales                                                                                                   | Igual, exactamente un archivo                                 |
| Límite de entrada | 5 242 880 bytes, 8192 por lado y 16 777 216 píxeles                                                                                | Igual                                                         |
| Salida            | Cuadrada, <=512x512, calidad80                                                                                                     | Lado mayor <=1920, calidad90, proporción y contenido completo |
| Transformaciones  | Orientar EXIF, crop, reducir si necesario                                                                                          | Orientar EXIF, reducir si necesario; nunca recortar           |
| Almacenamiento    | `.webp`, `image/webp`                                                                                                              | `.webp`, `image/webp`                                         |
| Otros             | Sin ampliar, EXIF/XMP/ICC/GPS eliminados, APNG/WebP animados rechazados, MIME real coincide con declarado, decodificación estricta | Igual                                                         |

No se garantiza que un WebP sea menor que absolutamente cualquier entrada ya comprimida. El límite postprocesado sigue en 5 MiB. Fallos preservan foto/reporte previo; evidencias sustituidas se conservan hasta finalizar; cancelado conserva; auditoría no se borra. URLs de evidencia siguen 60s y avatares 300s, permisos intactos.

### Compatibilidad y migración

`1796227200000_evidence_webp.cjs` solo amplía CHECK MIME; no transforma filas/objetos ni cambia cardinalidad de reportes antiguos. Aplicada exclusivamente en pruebas. Antes de usar el código nuevo en personal/demo/despliegue: obtener autorización, respaldar/restaurar de prueba y ejecutar el migrador habitual contra el perfil correcto. Nunca modificar una migración aplicada, borrar datos demo ni retirar el MIME antiguo. No ejecutar Down.

Los GET de evidencias admiten hasta dos imágenes históricas y MIME PNG/JPEG/WebP. Claves antiguas sin extensión siguen firmándose y borrándose. Avatares existentes .jpg/.png/.webp no cambian. Editar un reporte histórico requiere **una nueva imagen**; el historial de objetos anterior sigue retenido hasta Finalizado.

## Instrucciones precisas para DeepSeek — trabajo futuro, no implementado

1. Recuperar esta enmienda y sincronizar OpenAPI/modelos desde `FCMatch-Backend/docs/openapi.yaml` y `src/shared/api/types.gen.ts`, usando los scripts existentes en cada cliente. Distribuir únicamente contrato, no importar archivos por rutas entre repositorios. En esta entrega no se modificó Frontend/AdminWeb.
2. Reportes POST/PATCH `/api/v1/matches/{id}/report`: mantener nombres `homeScore`, `awayScore`, `version` (solo PATCH) y **un** archivo `evidence`. Aceptar `image/png,image/jpeg,image/webp`; retirar selección múltiple y textos «una o dos». Conservar lista de lectura para dos históricas; no asumir un único elemento en GET.
3. Avatares PUT `/api/v1/users/me/avatar`: mantener archivo `file`; añadir opcionalmente campo textual `crop = JSON.stringify({left,top,size})`. Enteros, left/top>=0, size>=1, valores<=8192, sin propiedades extra. Coordenadas en píxeles **de la imagen original ya orientada EXIF**, no del viewport/CSS, miniatura, porcentajes ni píxeles crudos sin orientar. `size` es ancho y alto del cuadrado. La región debe caber completamente. No enviar width/height ni URL remota.
4. Si el editor entrega ya un archivo cuadrado recortado, enviar ese archivo sin crop (o coordenadas referidas a ese archivo). No enviar coordenadas del original junto a bytes de otra versión. Backend garantiza WebP/cuadrado/límite final; no necesita recibir 512 exactos y nunca amplía.
5. Sin crop, clientes anteriores siguen funcionando con recorte central. No cambiar identidad/temas/logo ni introducir bibliotecas de UI. Editor Web/móvil queda para autorización posterior; Capacitor solo móvil, Angular+Ionic vigentes.
6. Conservar sesión/CSRF/transporte existentes, errors uniformes. 413=bytes, 415=contenido/MIME/dimensiones/animación, 422=crop/cardinalidad/formulario, 503=ocupación/almacenamiento. Tras error no borrar la foto ni evidencia actual en el cliente.
7. Mostrar la URL firmada recibida, no adivinar extensión ni almacenar tokens en localStorage. No cachear URLs como permanentes. Probar lectura histórica2, carga1 WebP, edición, crop y fallos en ambos temas/dispositivos cuando se autorice ese trabajo.
8. Copias externas de DERCAS/AGENTS aún describen 1–2; sincronizar esta decisión explícita durante la siguiente entrega de clientes, sin inferir cambios adicionales de negocio.

## Comparación reproducible

`node --import tsx scripts/benchmark-images.ts [ruta-a-captura.png ...]` escribe únicamente `.local/image-comparison/` (ignorado): originales sintéticos/copias de muestras, WebP y results.json. No toca datos ni almacenes. PSNR compara contra el raster orientado/recortado/redimensionado de referencia; **no sustituye OCR ni prueba legibilidad universal**.

| Muestra                          | Antes bytes | Después bytes | Reducción | Dimensión final       | PSNR dB |
| -------------------------------- | ----------: | ------------: | --------: | --------------------- | ------: |
| Textura de avatar sintética JPEG |      873154 |         13246 |    98,48% | 512x512               |   38,46 |
| Marcador sintético PNG           |      168347 |         50788 |    69,83% | 1920x1080             |   41,23 |
| Marcador sintético JPEG          |      212923 |         51080 |    76,01% | 1920x1080             |   43,87 |
| Marcador previamente WebP        |       66210 |         48000 |    27,50% | 1920x1080             |   44,71 |
| Captura demo partido oscuro      |      110930 |         30710 |    72,32% | 390x844 (sin ampliar) |   40,08 |
| Captura demo partido claro       |      129502 |         29812 |    76,98% | 390x844 (sin ampliar) |   39,76 |

Inspección visual del marcador reducido y captura oscura: marcador, nombres, textos y bordes completos/legibles; sin motivo para subir calidad90. Muestras representativas de texto/resultados y textura, **no fotografías personales ni captura real de FC Mobile aportada por el usuario**. No se publican capturas ni imágenes de datos demo.

## Controles

Resultados y cierre se registran en `docs/fase-5-backend.md`. Logs privados `.local/image-*.log`; intentos fallidos se conservan separados y no se contabilizan como éxitos. Perfil de pruebas reanudado sobre clúster existente, sin initdb/reset. Cloudflare R2 remoto y CI Linux no ejecutados; se mantiene el adaptador compatible y se prueba S3 real local.

Referencias verificadas: [resize/extract de sharp](https://sharp.pixelplumbing.com/api-resize/) y [instalación/precompilados Windows/Linux](https://sharp.pixelplumbing.com/install/). Runtime observado: sharp0.35.6, libvips8.18.8, libwebp1.6.0; el lock existente incluye ambos binarios opcionales x64. En Linux CI se debe mantener la instalación normal de opcionales; no copiar node_modules de Windows. Las cifras de muestras se midieron en Windows y pueden variar con versiones/fuentes del sistema.
