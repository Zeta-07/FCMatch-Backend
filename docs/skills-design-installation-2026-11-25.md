# BLOQUE B: skills de diseño — 25/11/2026

## Alcance autorizado

Instalación incremental de **tres** skills de documentación, sin ejecutar sus
ejemplos ni modificar sus originales. No se inicia una fase funcional, no se
crean interfaces, ni se cambian dependencias, locks npm, workflows, configuración,
MCP, permisos, hooks, agentes o plugins. Sin commits, push, PR ni integración.
Los cambios ajenos ya presentes en el workspace no se revierten ni se atribuyen
a este bloque. La sesión principal coordina política, documentación general y
verificación de carga efectiva/configuración de los clientes.

Se consultaron AGENTS.md, DERCAS v1.1, `docs/skills-policy.md` y
`docs/skills-opencode.md`. Este documento complementa la fotografía histórica de
seis skills de esa última guía; no la reescribe.

## Procedencia y licencias

<!-- prettier-ignore -->
| ID | Repositorio | Commit fijado | Directorio upstream | Licencia |
| --- | --- | --- | --- | --- |
| frontend-design | anthropics/skills | e4bb5d960d87126ff3b3a8af1a104b7db67560ba | skills/frontend-design | Apache-2.0, LICENSE.txt dentro de la skill |
| heuristic-evaluation | owl-listener/designer-skills | 9a6930cf84a822eb458624bd11c61aac5bbdf224 | prototyping-testing/skills/heuristic-evaluation | MIT, LICENSE raíz, copyright 2026 MC Dean |
| design-md | google-labs-code/stitch-skills | 75f4696f162000fb69fca6a31489b5b21d47a506 | plugins/stitch-utilities/skills/design-md | Apache-2.0, LICENSE raíz |

Se descargó el árbol recursivo de cada revisión mediante la API de GitHub y cada
blob por URL raw fijada al commit. Se rechazaron árboles truncados y modos
distintos de archivo normal. SHA-1 Git blob se calculó con cabecera
`blob <longitud>\0`, además del SHA256 del contenido. Esto acredita correspondencia
con el upstream consultado, no firma independiente ni garantía de seguridad.

Se conservaron todos los archivos de los tres directorios y las licencias/NOTICE
raíz disponibles. No había NOTICE adicional en esas revisiones. Son **8 archivos
nuevos**, todos texto; no scripts ejecutables. `design-md/README.md` y
`design-md/examples/DESIGN.md` se incluyen completos, sin adaptar sus comandos,
colores ni contenido didáctico. No se ejecuta el `npx skills add` del README.

## Inventario canónico: 9 skills, 121 archivos

La versión del catálogo es SHA256 de `JSON.stringify(source.files)` (orden y
metadatos incluidos), no un hash de concatenación de archivos.

<!-- prettier-ignore -->
| ID | Archivos | Versión SHA256 del inventario |
| --- | ---: | --- |
| angular-developer | 44 | 1fe95b626c13d40f9d3a8310f46b67b190a1f319ebebb4d52c4d579fd0b10327 |
| ionic-design | 6 | 62e1b8643d9a21f77997d222c644dfa1d60d6a425c3b11e57b376e629c6ad47d |
| capacitor-best-practices | 7 | 8fe94e70a7b384d6d997e92c8638efd8b1a4756aad9cc9e140584648d032d8a1 |
| supabase-postgres-best-practices | 37 | aa35113fcfbff2eff3aae077eb7eb2ddaae92cf75cd89f95623cb2e5b0993ff6 |
| playwright-cli | 12 | 8679eb467d0402e5f08100eab295dde9aceb310a542a2e165d54cfcc9a5e88df |
| security-review | 7 | 0f66ce7c0cfef7146c5abd6ff277109c25697da42c6a6b05eacda86bd680553b |
| frontend-design | 2 | 6960849cf10301d0bd90c7850c534fcb29ba3c9dc0dcd7006512a318d50862be |
| heuristic-evaluation | 2 | 5762c28c72608c3289fc64c6d3988d26e717f8b8d27b6e920ecc954b25ea338f |
| design-md | 4 | 379144242d1a3481bad348fc623ce643a3e63df7b8aaaa06fd538ef6e15e1282 |

Las primeras seis entradas del lock son estructuralmente idénticas a HEAD y sus
**113 archivos siguen byteidénticos** según todos los SHA256 previos. También se
prueba su preservación durante una instalación incremental en fixture aislada.
No se reinstalaron ni modificaron las skills Stitch locales preexistentes.

### Manifiesto por archivo nuevo

<!-- prettier-ignore -->
| Ruta relativa a `.opencode/skills/` | Git blob | SHA256 |
| --- | --- | --- |
| frontend-design/LICENSE.txt | f433b1a53f5b830a205fd2df78e2b34974656c7b | 0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594 |
| frontend-design/SKILL.md | a5333457c414d20d625f307df945842c0952ecc3 | d91970639e9f5c37682ac7ab60094d35f1c7c1f38d731bd56396563aee10c1d3 |
| heuristic-evaluation/LICENSE | 2f3f2b283f2116cf6927b85262269a1960bbff8a | 1400d572fb60897f7970a763fb73d1aa7804b71bad41bf6e45061de7b7a09ac1 |
| heuristic-evaluation/SKILL.md | 81eee4ad7eb05152fd0a73fb6ff975356927e55f | 6bdacce0f15dd02ada0682d6743a4a0a4c00bd89825a0287c8d1e4b96f77b7c6 |
| design-md/LICENSE | b31ddffd7a087dcdf4d780019f9b6b8c6db7f7b1 | b4133a55232c0996713349891dc55469d46a16ec027c033c9e4108b2149abb42 |
| design-md/README.md | 8f522077baf7a98f4d1516285394b532ff14c792 | d8f3d639cf202f82e4f916600be16d3bf22d6ffc55c228d15cb93662612dc4e9 |
| design-md/SKILL.md | c29a0feb9c06c2fb48dc9114988382e06b1f9d9b | eb15f44646528f3a087ce023329ae699c1b6e803662af68338e1eb1c0406b59b |
| design-md/examples/DESIGN.md | be0855f6c8285be2b1de3fff24f4f9ab9da79bd8 | e856ef5f910f564f3b25a20720e9c74a0691e407e5d0bd8e0abf97b2b7225a24 |

La fuente de verdad mecánica de estos hashes es `.opencode/skills-lock.json`.
SHA256 de los metadatos al terminar la instalación:

- `docs/skills-sources.json`: `fd1a82fe6df112969afd463710afa5e5ff449102bb06cfe74c24940c0ec95e97`.
- `.opencode/skills-lock.json`: `f9cd941ce5159bc476afb89fc6e39ded187551fdcdcfd3bc51cffd77bed7647b`.
- `.opencode/skills/index.json`: `7f7229b80e4b64c09796a6fa9e6e5ba046d3b2043636bd4c037ac72dae05a5bc`.

## Mecanismo incremental y reproducción

`scripts/manage-opencode-skills.mjs` mantiene los modos anteriores:

1. `--stage <directorio-nuevo>` selecciona solo fuentes aprobadas aún no presentes
   en el lock instalado. Descarga y verifica todo en memoria antes de escribir
   el staging. No admite staging preexistente.
2. La revisión humana examina todos los originales y licencias en staging.
3. `--install-reviewed <directorio-revisado>` valida fuentes exactas, IDs y rutas
   únicas, ambos hashes, inventarios completos de staging y de las skills
   instaladas, y catálogo previo. Rechaza fuentes desconocidas/incompletas,
   traversal, rutas ambiguas Windows, enlaces simbólicos/junctions y ancestros
   enlazados, scripts y archivos extra. Valida **toda** la entrada antes de la
   primera escritura en destino y conserva en memoria los bytes verificados.
4. Solo crea originales nuevos con `wx`; nunca sobreescribe skills existentes.
   Fusiona lock y catálogo (los únicos metadatos reemplazables). Repetir la misma
   instalación falla por IDs ya presentes, sin reescribirlos.
5. `--check` comprueba correspondencia estricta de fuentes/lock/catálogo y todos
   los hashes e inventarios. `--catalog` regenera solo el índice tras validar.

Tras clonar no se necesita reinstalar nada. Para una futura ampliación aprobada,
añadir las fuentes revisadas, preparar staging nuevo, revisar e instalar. Una
actualización de una skill ya instalada no está autorizada por este mecanismo.

Límites: el lock revisado es entrada de confianza, no una firma; modificar juntos
bytes y hashes exige repetir la revisión upstream. La publicación de todos los
archivos y los dos metadatos no constituye una transacción de filesystem: fallo
de disco o interrupción durante escritura puede dejar una instalación parcial.
No hay rollback destructivo ni reparación automática; se debe inspeccionar ese
estado. No ejecutar instalaciones concurrentes ni permitir escritores hostiles
durante la operación (las comprobaciones lstat no eliminan todas las carreras
TOCTOU de un filesystem mutable).

## Compatibilidad instruccional y resoluciones

- **frontend-design:** su propio texto indica que el brief prevalece. La identidad
  FCMatch, Ionic + Angular y los tokens ya aprobados son ese brief: no sustituir
  la paleta oscura/neón porque aparezca entre sus ejemplos de patrones genéricos,
  no cambiar marca/logo/fuentes, ni introducir colores fijos en componentes.
  Los valores de documentación de diseño se derivan de `themes.scss`, nunca se
  copian del ejemplo ni se convierten en una segunda fuente normativa.
- **heuristic-evaluation:** evaluación experta con severidad 0–4, no prueba real de
  usuarios ni certificación. Su mención a `design-critique` es una recomendación
  externa opcional: **no se instala** esa skill ni definiciones de agentes.
  Las recomendaciones de UX no modifican reglas de negocio sin autorización.
- **design-md:** sintetiza documentación desde pantallas existentes; no autoriza
  crear pantallas, cargar activos, generar proyectos ni ejecutar llamadas MCP en
  esta instalación. `allowed-tools` no concede permisos nuevos. Tailwind en el
  HTML de referencia es material de análisis, no una dependencia aprobada.
  DESIGN.md auxilia prompts y no reemplaza DERCAS ni temas corporativos.
- La skill local existente **`.opencode/skills/manage-design-system/SKILL.md` en
  la raíz del workspace**, líneas 38, 42, 44, 49 y 132, remite nominalmente a
  `design-md` para síntesis, estructura y buenas prácticas. La nueva copia está
  en **`FCMatch-Backend/.opencode/skills/design-md/`**. La referencia se resuelve
  por ID de skill, no copiando el plugin `stitch-utilities` ni editando la skill
  antigua. El comentario «in the stitch-utilities plugin» es contexto upstream,
  no una instrucción para instalar un plugin.
- Las referencias locales explícitas de las nuevas fuentes están presentes:
  `LICENSE.txt` de frontend-design y el árbol `examples/DESIGN.md` de design-md.
  La guía externa de prompting y los nombres de herramientas deben contrastarse
  con las herramientas/documentación vigentes al usar la skill; no se asume que
  los nombres de ejemplo sean APIs exactas de este harness.

## Validación y entrega

Validar con el Node **26.13.0** local de `.tools`; npm local aprobado **12.2.2**.
No se ejecuta npm ci ni se instala dependencia alguna.

```powershell
node --check scripts/manage-opencode-skills.mjs
node scripts/manage-opencode-skills.mjs --check
node --test tests/skills.test.ts
node node_modules/prettier/bin/prettier.cjs --check scripts/manage-opencode-skills.mjs tests/skills.test.ts docs/skills-sources.json .opencode/skills-lock.json .opencode/skills/index.json docs/skills-design-installation-2026-11-25.md
node node_modules/eslint/bin/eslint.js scripts/manage-opencode-skills.mjs tests/skills.test.ts
```

Las pruebas usan `node:test` existente y fixtures temporales independientes.
Resultado en este bloque: **23/23 pruebas correctas**; `--check`, `node --check`,
ESLint, Prettier y `git diff --check` de las rutas autorizadas sin errores.
Versiones locales comprobadas: Node v26.13.0 y npm 12.2.2.
Cubren preservación de 113 originales, instalación inicial e incremental,
repetición, bytes alterados al inicio/al final, fuentes e IDs duplicados,
source mismatch, blob incorrecto, traversal, rutas Windows, scripts,
archivos/directorios extra, destinos preexistentes y symlinks de skill/staging.
En cada rechazo incremental se comprueba que no se escribieron originales
nuevos ni se modificaron lock/catálogo.

La disponibilidad efectiva vía OpenCode y la configuración de consumidores se
verifican **por separado en la sesión principal**. Tener archivos íntegros e
índice de nueve entradas no demuestra por sí solo la carga en cada cliente.
No se realizaron pruebas funcionales, integración DB ni builds de aplicaciones:
no cambian aplicaciones en este bloque. La auditoría independiente del BLOQUE A
no se sustituye por estas comprobaciones y sus resultados no se presuponen.

## Verificación posterior de la coordinación

El principal cargó realmente las tres skills mediante la herramienta `skill` y
recibió sus cuerpos y directorios base. Después consultó `GET /api/skill` con
`location[directory]` para el workspace, Backend, `Frontend/web`,
`Frontend/mobile` y AdminWeb: **cinco ubicaciones, las tres skills presentes una
sola vez en cada una**, contenido/descripción no vacíos y SHA256 del manifiesto
cargado coincidente con el lock. OpenCode real: **v2.2.6**. El conjunto registrado
por ubicación tiene 15 IDs: nueve canónicos, tres locales de Stitch y tres
integrados del harness. La carga de `design-md` confirma que se puede resolver
la referencia nominal de `manage-design-system`, sin instalar su plugin.

Se detectó que las rutas relativas de `skills` se resuelven desde la ubicación
activa, no desde el archivo que las declara. La fuente relativa anterior del
`opencode.json` **privado de la raíz no Git del workspace** no daba acceso a las
tres nuevas desde los clientes, que seguían viendo solo las seis publicadas.
El principal sustituyó únicamente esa ruta local por la ruta absoluta de la
copia canónica. No se modifica configuración global, MCP o permisos ni se
introduce esa ruta de equipo en los repositorios. Sus tres `opencode.json`
conservan el catálogo/política remoto fijados a
`ab1501182f034bde2c248ffea1e7205be8a3f472`.

La disponibilidad actual queda por tanto comprobada **dentro de este workspace**.
Un clon independiente no recibirá las tres nuevas hasta publicar Backend y
actualizar explícitamente el SHA de los consumidores, operaciones todavía no
autorizadas. No se simula esa publicación con una rama flotante, copias de
skills en clientes ni un servidor HTTP local adicional.

Evidencia local de carga:
`C:/Users/DELL5401/AppData/Local/Temp/opencode/fcmatch-review-20261125-coordinator/skill-loading.json`
(marca `2026-11-26T02:05:48.638Z`, 25/11 local). Registra ubicación, ID, origen,
commit, hash y longitud de contenido, sin exportar configuración ni credenciales.

El principal revisó el instalador y repitió **23/23 pruebas**, integridad de las
nueve skills y además TypeScript `--noEmit`, ESLint completo y build de Backend:
todos satisfactorios con Node local 26.13.0. Es una segunda ejecución de la misma
batería, **no 46 pruebas distintas**. No se ejecutaron integraciones PostgreSQL
ni se atribuye aceptación funcional de clientes a estas verificaciones.
