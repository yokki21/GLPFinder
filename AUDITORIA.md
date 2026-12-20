# Auditoría de GLPFinder (glpfinder.es)

Fecha: 20 de diciembre de 2026. Rama analizada: `main` (commit `498a412`).

Cómo se ha hecho: lectura completa del código del repositorio, revisión de los registros de GitHub Actions por la API, y pruebas sobre la web en producción (cabeceras, `sitemap.xml`, `precios.json`, Lighthouse 12 en móvil y capturas con un Pixel 7 emulado). Lo que no se ha podido comprobar está marcado como **[sin verificar]**: cosas que viven en paneles externos (Search Console, consola de Firebase o de Google Cloud, Cloudflare) y no en el código.

---

## Estado (20/12/2026, segunda sesión)

Hecho todo lo de «Arreglar ya» salvo lo que depende de ti:

- **Descarga de precios**: `actualizar_datos.mjs` prueba el Ministerio, después el Worker de Cloudflare (`/ministerio/`) y después una copia subida desde casa (`scripts/subir_desde_casa.mjs`). El registro muestra la causa real de cada fallo. **Para que funcione hay que configurar los secretos y el Worker: ver `docs/DESCARGA_PRECIOS.md`.** Se ha confirmado que la URL del Ministerio carga desde una conexión doméstica, así que es un bloqueo por origen.
- **Aviso**: la Action termina en error (y GitHub manda correo) si lo publicado tiene más de 24 h (`scripts/comprobar_frescura.mjs`).
- **Bot**: no publica el resumen ni los cambios con datos de más de 24 h, y sus respuestas avisan de la fecha. Lo mismo el respaldo manual `publicar_telegram.mjs`.
- **Páginas**: con datos viejos dicen «el 9 de diciembre» en vez de «hoy» y muestran un aviso. El FAQ ya no promete «cada dos horas».
- **Sitemap**: `lastmod` es la fecha del último cambio de precio; se han quitado `changefreq` y `priority`. Las guías usan esa misma fecha en `dateModified`.
- **Mapa**: `preconnect` a ign.es sin `crossorigin`; la estrella de favorita se deshace y avisa si no se puede guardar.
- **Pendiente (tuyo)**: revisar la indexación en Search Console.

---

## 0. Lo urgente: la web lleva 11 días con los precios del 9 de diciembre

Este es el hallazgo más importante de la auditoría. Va por delante del resto porque afecta a todo lo demás: SEO, la confianza del usuario, el canal de Telegram y la aprobación de AdSense.

Lo que muestran los hechos:

- `https://glpfinder.es/data/precios.json` contiene `"Fecha": "09/12/2026 5:45:42"`. El mapa lo deja claro con su aviso rojo: «Estos precios pueden no estar al día».
- Todas las ejecuciones de `actualizar-y-desplegar.yml` desde el 9/12 a las 20:51 UTC terminan en **success**, pero su registro dice:
  ```
  Ronda 1, energia.serviciosmin.gob.es: fetch failed
  Ronda 1, sedeaplicaciones.minetur.gob.es: HTTP 503
  … (3 rondas)
  ##[warning]El Ministerio no responde (HTTP 503). Se vuelve a publicar la copia del 09/12/2026 5:45:42.
  ```
- Desde este entorno de pruebas (un centro de datos, no una conexión española) ocurre lo mismo: el servidor nuevo corta la conexión durante el saludo TLS (`Connection reset by peer`) y el antiguo devuelve `503 Service Unavailable`.
- El último commit «Historial de precios» en `main` es del 9/12 a las 05:46. Desde entonces el historial no ha avanzado.

La causa no la puedo confirmar desde aquí. La hipótesis más probable es que el servidor nuevo del Ministerio bloquee IP de centros de datos o extranjeras: funcionó desde GitHub entre el 5 y el 9 de diciembre, y ahora corta la conexión antes de completar el TLS. La otra opción es una caída real. Para distinguirlas, abre esta URL desde tu casa o tu móvil:
`https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/EstacionesTerrestres/`
Si carga, es un bloqueo por origen y no una caída.

Consecuencias que el código no está gestionando:

1. **Fallo silencioso.** El plan B (`scripts/actualizar_datos.mjs:155-170`) está bien pensado para un fallo puntual, pero nunca da el workflow por fallido. GitHub no te avisa y han pasado 11 días.
2. **Las páginas estáticas dicen «hoy»** («Precio del GLP hoy en Madrid», «cuesta hoy 1,109 €»), aunque la fecha mostrada sea del 9/12. Además, el FAQ afirma que «glpfinder descarga los precios oficiales del Ministerio cada dos horas».
3. **El `sitemap.xml` declara `lastmod` = hoy** en las 1.175 URL (`scripts/generar_paginas.mjs:836`) aunque nada haya cambiado. Google aprende a ignorar ese `lastmod`.
4. **El canal de Telegram publica cada mañana** «Hoy, domingo…» con precios de hace 11 días y la variación «respecto a ayer» congelada. `bot/worker.js:279` no comprueba la antigüedad de `Fecha`.
5. **La desactivación automática de GitHub.** En repositorios públicos, GitHub desactiva los workflows programados tras 60 días sin actividad en el repositorio. Hasta ahora los commits del historial mantenían el repositorio activo. Si el fallo sigue y no haces commits, el cron se desactivaría hacia principios de febrero de 2027 (norma pública de GitHub; no lo he visto ocurrir en este repositorio).

Qué haría, en este orden:

- Registrar la causa real del error: `e.cause` en el `console.warn` de `actualizar_datos.mjs:47`. Node solo dice «fetch failed», y el detalle (TLS, DNS, reset) está en `cause`.
- Hacer que el workflow **falle (o abra un issue)** cuando se publica una copia con más de 24 h de antigüedad, sin dejar de publicarla. Así te llega el correo de GitHub.
- Probar a descargar desde otro origen gratuito: un Cron Trigger del Worker de Cloudflare que ya tienes (otra red de salida) y que suba el JSON a R2/KV o lo pase a la Action. Si el bloqueo es geográfico y no por centro de datos, la alternativa gratuita realista es un equipo propio en España: una Raspberry Pi o tu PC, con un script que haga push del JSON.
- Mientras los datos tengan más de 24 h: el bot no publica el resumen, o lo publica avisando; las páginas cambian «hoy» por «a fecha de…»; y `lastmod` no se toca.

---

## 1. Arquitectura actual

### Datos de precios

| Pieza | Qué hace |
|---|---|
| Fuente | API REST del Ministerio para la Transición Ecológica, `EstacionesTerrestres/` (todas las gasolineras de España, unas 11.500). Servidor nuevo `energia.serviciosmin.gob.es` y, de respaldo, el antiguo `sedeaplicaciones.minetur.gob.es`. |
| ETL | `scripts/actualizar_datos.mjs`: filtra las que tienen precio de GLP (unas 1.000) y guarda 12 campos en formato compacto (`campos` + `filas`) en `public/data/precios.json` (44 KB con gzip). Calcula las medias nacionales de GLP, gasóleo A y gasolina 95, y los cambios desde ayer. |
| Historial | Un JSON por gasolinera en `public/data/historial/<IDEESS>.json` (hasta 400 días), versionado en git con un commit automático en cada ejecución que lo cambie. Si falta algún día de la última semana, lo rellena con `EstacionesTerrestresHist/{fecha}`. Hay datos desde el 20/10/2026. |
| Páginas | `scripts/generar_paginas.mjs` regenera en cada ejecución 1.175 URL estáticas (ver apartado 6). |
| Frecuencia teórica | Cron `17 */2 * * *` (12 veces al día) y en cada push a `main`. |
| Frecuencia real | **Entre 1 y 5 ejecuciones al día** en las últimas semanas (de 96 ejecuciones programadas recientes: 1-3 al día a principios de diciembre y 3-5 al día del 17 al 20). GitHub retrasa o descarta los crons en horas de carga. Así que «cada dos horas» no se cumple ni cuando el Ministerio responde. |
| Plan B | Si el Ministerio no responde, se vuelve a publicar la última copia de `glpfinder.es/data/precios.json`. |
| Publicación | GitHub Pages con `actions/deploy-pages` y reintento. Hay un paso para Cloudflare Pages que solo se ejecuta si existen los secretos; hoy **no se ejecuta**: la web responde con `server: GitHub.com`. |
| IndexNow | Solo se lanza en la ejecución cuya hora UTC empieza por `06`. Como los crons se retrasan, eso ocurre pocas veces: de 96 ejecuciones recientes, solo 3 cayeron en esa hora. |

### Login y datos por usuario

- **Firebase Authentication** (SDK 10.14.1 desde `gstatic.com`): correo y contraseña, Google (popup) y recuperación de contraseña (`public/auth.html`).
- **Firestore**, solo con sesión iniciada: `users/{uid}/favoritos/{IDEESS}` y `users/{uid}/configuracion/vehiculo`. Firestore (unos 430 KB) se carga de forma diferida.
- **Sin sesión**: `localStorage` (`glp_favoritas`, `glp_vehiculo_datos`). Al iniciar sesión, lo local se migra a la cuenta (`public/almacen.js`, `migrarDatosLocales`).
- **Reglas** (`firestore.rules`): cada usuario solo lee y escribe bajo `users/{uid}`, la colección antigua `historial_precios` es de solo lectura y todo lo demás está denegado. Es correcto.
- El `README.md` está desactualizado: dice «sin cuentas», menciona Cloud Functions y una URL de clonado de otra organización.

### Bot y canal de Telegram

- `bot/worker.js` es un Cloudflare Worker (fuera de este hosting, plan gratuito). Responde a direcciones, CP o ubicación con las gasolineras que «más compensan» (llenado de 40 L más el coste del desvío). Lee `glpfinder.es/data/precios.json` y publica a las 8:30 de Madrid el resumen y los cambios en @glpfinder. No guarda estado: no tiene KV ni base de datos.
- `scripts/publicar_telegram.mjs` y `.github/workflows/telegram.yml` hacen lo mismo de forma manual, como respaldo: es lógica duplicada.
- La configuración real del Worker (cron, secretos) **[sin verificar]**: está en el panel de Cloudflare.

### Dependencias

| En el navegador | Origen | Notas |
|---|---|---|
| Leaflet | `vendor/` (local) | 43 KB con gzip |
| Firebase app + auth (+ firestore diferido) | gstatic.com | unos 63 KB con gzip en **cada** visita al mapa, haya sesión o no |
| Turf.js 6.5.0 | jsDelivr, diferido | solo para las rutas |
| Chart.js 4.4.4 | jsDelivr, diferido | solo en «Mis favoritas» |
| Tipografía Barlow (3 pesos) | se descarga en la Action desde Google Fonts y se sirve en local | unos 69 KB |
| GoatCounter | gc.zgo.at | analítica sin cookies |

| Servicios externos | Uso |
|---|---|
| IGN (WMTS PNOA y Mapa Base) | teselas del mapa, CC BY 4.0 |
| CartoCiudad | geocodificación (web y bot) |
| openrouteservice (clave en el cliente) con OSRM de respaldo | rutas |
| Formspree | formulario de contacto |

En el lado de servidor solo hay Node 22 en la Action, sin dependencias npm.

---

## 2. SEO técnico

### Lo que ya está bien (y es mucho)

- **Google no depende de JavaScript para el contenido que posiciona.** Las páginas de provincia, municipio, gasolinera, carretera, evolución y guías son HTML estático completo, con tablas, texto y gráfica SVG sin JS. El mapa (`/`) sí depende de JS, pero no es la página que debe posicionar por long tail.
- Títulos y descripciones únicos y con el precio, `canonical` en todas las páginas, `og:*` y `twitter:card`, migas de pan con `BreadcrumbList`, `GasStation` con dirección y coordenadas, y `Article` en las guías.
- Las páginas privadas (`auth`, `favoritas`, `datos`, `404`, `offline`) llevan `noindex`.
- Las URL están limpias y son jerárquicas (`/glp/madrid/getafe/`, `/gasolinera/repsol-albacete-5195/`), y `/glp` redirige con 301 a `/glp/`.
- Lighthouse SEO: 100 en las tres páginas medidas.

### Problemas y mejoras

| # | Problema | Impacto | Arreglo |
|---|---|---|---|
| S1 | `lastmod` = hoy en todas las URL en cada ejecución (`generar_paginas.mjs:836`), incluso con datos viejos | Medio | Poner como `lastmod` la fecha del último cambio de precio de esa página (ya la tienes en el historial). Quitar `changefreq` y `priority`, que Google ignora. |
| S2 | Textos con «hoy» aunque los datos sean viejos | Alto mientras dure el fallo | Ver apartado 0. |
| S3 | Enlaces internos a `index.html` (cabecera y «Ver en el mapa») cuando la canónica es `/`. `/index.html` responde 200, así que hay dos URL con el mismo contenido. | Bajo | Enlazar a `./` o `/`. Las URL `index.html?id=…&lat=…&lng=…` (más de 1.000 variantes) quedan cubiertas por la canónica, pero conviene que apunten a `/?id=…`. |
| S4 | `FAQPage` en más de 1.100 páginas | Bajo | Desde agosto de 2023 Google solo muestra resultados enriquecidos de FAQ a webs gubernamentales y de salud. No hace daño, pero no aporta: puedes dejarlo solo en `/glp/` y en las guías. |
| S5 | Guías con `dateModified` = hoy siempre (`generar_paginas.mjs:570`) | Bajo | Usar la fecha real de la última edición del texto. |
| S6 | Más de 1.000 fichas de gasolinera muy parecidas entre sí (unos 4,6 KB de HTML con plantilla) | Medio (calidad percibida, también para AdSense) | Añadir datos propios de cada ficha: **horario** (el Ministerio lo publica en el campo `Horario`; hoy no se guarda), si la venta es pública o restringida, histórico propio y comparación con las cercanas. Ver S7. |
| S7 | **No se filtra «Tipo Venta»** (venta pública o restringida a socios o flotas). En Madrid la segunda más barata es «MADRID WETAXI GLP», que por el nombre podría ser de uso restringido. | Medio (fiabilidad) | **[sin verificar]**: no he podido descargar el JSON del Ministerio para confirmarlo. Si el campo existe con valor `R`, excluirlas o marcarlas. |
| S8 | La home es un mapa con un `h1` oculto y casi sin texto | Bajo | Aceptable. Si quieres que posicione por «gasolineras GLP baratas», añade bajo el mapa un bloque de texto corto con enlaces a `/glp/` y a las 5 provincias más buscadas. |
| S9 | IndexNow casi nunca se ejecuta (ver apartado 1) | Bajo (solo Bing) | Condicionar a «primera ejecución del día» (por ejemplo, un fichero con la fecha del último aviso) en vez de a la hora 06. |
| S10 | `public/sitemap.xml` y `public/robots.txt` del repositorio están obsoletos (el sitemap tiene 2 URL) porque el generador los sobrescribe al publicar | Bajo | Quitarlos del repositorio o añadirlos a `.gitignore` para evitar confusiones. |
| S11 | `www.glpfinder.es` | — | **[sin verificar]**: este entorno no tiene acceso a ese host. Debe redirigir con 301 a `glpfinder.es`. |
| S12 | Indexación real (cuántas URL tiene Google, consultas, CTR) | — | **[sin verificar]**: solo se ve en Search Console. Es lo primero que miraría para priorizar. |

---

## 3. Rendimiento y móvil

Lighthouse 12, perfil móvil con red y CPU simuladas, contra producción:

| Página | Rendimiento | LCP | TBT | CLS | Peso | Peticiones |
|---|---|---|---|---|---|---|
| `/` (mapa) | 87 | 4,0 s | 110 ms | 0,001 | 449 KB | 52 |
| `/glp/madrid/` | 100 | 1,0 s | 10 ms | 0 | 122 KB | 18 |
| `/gasolinera/repsol-albacete-5195/` | 100 | 1,1 s | 0 ms | 0 | 99 KB | 14 |

Accesibilidad: 100 en las tres. Buenas prácticas: 93-96. Los errores de consola que marca Lighthouse se deben a que este entorno bloquea GoatCounter; no son de la web. Son mediciones de laboratorio. Los Core Web Vitals reales (datos de campo de CrUX) solo se ven en Search Console o PageSpeed Insights cuando hay tráfico suficiente **[sin verificar]**.

Previsión: las páginas estáticas, que son las que traerán tráfico orgánico, pasarán los tres Core Web Vitals sin problema. El mapa está en el límite del LCP (umbral de 2,5 s):

- **El LCP del mapa es una tesela del IGN.** `index.html:28` tiene `<link rel="preconnect" href="https://www.ign.es" crossorigin>`, pero las teselas se piden como `<img>` sin CORS, así que esa conexión preabierta **no se reutiliza** (Lighthouse lo marca: unos 300 ms). Quitar `crossorigin` es un cambio de una línea.
- **Firebase app y auth** (unos 63 KB con gzip) se cargan en cada visita aunque el usuario nunca haya iniciado sesión. Se pueden cargar solo si hay una marca local de sesión previa o al pulsar «Acceder».
- **Caché**: GitHub Pages sirve todo con `max-age=600`. El fichero `_headers` solo lo aplica Cloudflare Pages. Lighthouse calcula unos 150 KB ahorrables en visitas repetidas. Se arregla al pasar a Cloudflare (ver apartado 5).
- `styles.css` (52 KB, 10 KB con gzip) sin minificar: unos 2 KB. Es menor.

Móvil (capturas con un Pixel 7): sin desbordamiento horizontal, menú hamburguesa, hoja inferior «Las más baratas cerca de ti», tablas legibles y botones grandes. En `/glp/<provincia>/` hay un aviso menor de accesibilidad: el `aria-label` «Ver X en el mapa» no contiene el texto visible «Ver en el mapa».

---

## 4. Calidad del código

En general el código está bien cuidado: escapa el HTML de los datos del Ministerio (`escHTML` y `escArg` en los popups, `esc` en el generador), tiene tiempos de espera y alternativas en todos los servicios externos, la caché del navegador funciona cuando IndexedDB falla, hay modo sin conexión con el service worker y los comentarios son útiles.

### Errores

| # | Dónde | Problema |
|---|---|---|
| C1 | Workflow y `actualizar_datos.mjs` | Fallo silencioso de la fuente de datos (apartado 0). |
| C2 | `bot/worker.js:279` | Publica el resumen diario sin mirar la antigüedad de los datos. |
| C3 | `index.html:1396` (`gestionarFavorito`) | Si falla el guardado en Firestore, la estrella ya ha cambiado en pantalla y no se deshace ni se avisa: el usuario cree que la tiene guardada. |
| C4 | `generar_paginas.mjs:417` | `hoyISO` usa la fecha UTC y `actualizar_datos.mjs` la de Madrid. Entre las 00:00 y las 01:00/02:00 de Madrid, los cálculos de «hace 7 días» y `lastmod` usan otro día. |
| C5 | `.github/workflows/actualizar-y-desplegar.yml:101` | IndexNow depende de que una ejecución caiga en la hora 06 UTC (apartado 1). |
| C6 | Acciones `checkout@v4`, `configure-pages@v5`, etc. | El registro avisa de que Node 20 está obsoleto y que se fuerzan a Node 24. Conviene actualizarlas a sus versiones nuevas antes de que dejen de funcionar. |

### Código muerto y duplicidades

- `leerHistorialAntiguo` (`almacen.js:153`) no se usa en ninguna página. Junto con la regla `historial_precios` de Firestore, es un resto de la Cloud Function retirada.
- `public/sitemap.xml` y `public/robots.txt` versionados pero sobrescritos al publicar (S10).
- Constantes y funciones repetidas en 4 sitios: `CCAA`, `slug`, `titulo`, `euro`, `esc`, `num`, en `generar_paginas.mjs`, `publicar_telegram.mjs`, `bot/worker.js` e `index.html` (que replica `slugEstacion` para que los enlaces coincidan). Un cambio en el slug en un solo sitio rompe enlaces. Se pueden sacar a `scripts/comun.mjs`; wrangler empaqueta los imports del Worker.
- `publicar_telegram.mjs` duplica `publicarResumen` y `publicarCambios` del Worker.
- `AnálisisApliaciones.docx` está en la raíz de un repositorio **público**. Si es material de la asignatura que no quieres publicar, sácalo de ahí.
- La política de privacidad y el aviso legal no coinciden con el código: el aviso legal dice que las rutas usan OSRM, y el código usa primero openrouteservice.

### Seguridad

| Elemento | Valoración |
|---|---|
| `apiKey` de Firebase en `almacen.js` | Es pública por diseño. La protección real son las reglas, que están bien. **[sin verificar]**: que la clave tenga restricción por referente HTTP en Google Cloud Console, que en Firebase Auth los dominios autorizados sean solo `glpfinder.es` (y localhost) y que esté activada la protección contra la enumeración de correos. |
| Reglas de Firestore | El acceso es correcto, pero no validan tamaño ni forma: un usuario autenticado puede escribir documentos arbitrarios en `users/{uid}/…` y agotar la cuota gratuita (20.000 escrituras al día en el plan Spark). Mejoras: limitar las subcolecciones (`favoritos`, `configuracion`), validar campos y tipos, y activar **App Check** (gratis con reCAPTCHA v3 o Enterprise dentro de la cuota). |
| Clave de openrouteservice en `routes.js` | Está asumido en el comentario. Cualquiera puede gastar tu cupo de 2.000 rutas al día y entonces entra OSRM. El problema es el respaldo: el **servidor de demostración de OSRM** no está pensado para uso en producción, y con anuncios la web pasa a ser comercial. Conviene revisar sus condiciones antes de monetizar. |
| Worker de Telegram | El webhook está protegido con `secret_token`, bien. `/configurar` y `/publicar` reciben la clave en la query string, así que queda en el historial del navegador y en los registros. Mejor por cabecera o con POST. |
| Secretos del repositorio | No hay tokens en el código: Telegram y Cloudflare van como secretos de Actions o del Worker. |
| XSS | Los datos del Ministerio se escapan en todos los puntos revisados. |

### Manejo de errores si falla la fuente

En el cliente está bien: la caché en IndexedDB, el aviso de datos viejos de más de 24 h, el botón de reintentar y el modo sin conexión. En el servidor falla en lo dicho: publica datos viejos **sin avisar a nadie** y sin adaptar los textos (apartado 0).

---

## 5. Requisitos para que AdSense apruebe la web

| Requisito | Estado | Qué falta |
|---|---|---|
| Aviso legal, privacidad y cookies | ✅ Existen, son claros y tienen fecha | Antes de activar anuncios hay que **reescribir privacidad y cookies**: hoy dicen expresamente que no hay publicidad ni cookies. Hay que nombrar a Google como tercero, explicar la personalización, enlazar a «Cómo usa Google la información» y cambiar la base legal a consentimiento. |
| Contacto | ✅ Formulario y correo | — |
| Página «Quiénes somos» | ⚠️ Solo un párrafo en contacto | Una página corta: quién está detrás, de dónde salen los datos, metodología y por qué es independiente. Ayuda con la revisión y con la confianza (E-E-A-T). |
| Contenido propio suficiente | ⚠️ Hay volumen (1.175 URL, 4 guías) | El riesgo es que el revisor vea más de 1.000 páginas generadas casi iguales y lo califique de «contenido de poco valor». Para reducirlo: corregir los datos viejos (apartado 0), añadir datos únicos a las fichas (S6), y escribir 4-6 guías más con texto propio (repostar GLP por primera vez, mantenimiento, GLP frente a híbrido, viajar a Portugal o Francia con GLP…). |
| Navegación | ✅ Menú, migas, pie, enlaces internos entre provincia, municipio y ficha | — |
| Plataforma de consentimiento (CMP) | ❌ No hay | En el EEE y el Reino Unido, Google exige desde enero de 2024 una **CMP certificada por Google** compatible con TCF v2.2 para mostrar anuncios. La opción gratuita es «Privacidad y mensajes» dentro de AdSense (antes Funding Choices). No hace falta un banner propio. |
| `ads.txt` | ❌ `glpfinder.es/ads.txt` responde 404 | Crear `public/ads.txt` con la línea de tu `pub-…` cuando te den el ID. |
| Dominio propio y antigüedad | ✅ Dominio propio | — |
| **Alojamiento** | ⚠️ GitHub Pages | Las condiciones de GitHub Pages dicen que no está pensado para sitios cuyo fin principal sea comercial. Una web informativa con anuncios es una zona gris, no una prohibición clara, pero tu propio workflow ya lo anticipa. **Recomendación: activar el despliegue a Cloudflare Pages (gratis, uso comercial permitido) y apuntar el dominio allí.** Además se aplican las cabeceras de `_headers`: caché larga y seguridad. Con 12 despliegues al día y unos 2.200 ficheros estás dentro del plan gratuito **[límites a confirmar en la web de Cloudflare cuando lo actives]**. |
| Analítica | ✅ GoatCounter sin cookies | Puedes mantenerla. AdSense no exige Google Analytics. |

Orden recomendado: arreglar los datos → página «Quiénes somos» → 3-4 guías nuevas → mover a Cloudflare Pages → solicitar AdSense → configurar la CMP de Google y `ads.txt` → actualizar privacidad y cookies el mismo día que actives los anuncios.

---

## 6. Páginas estáticas por provincia y municipio

**Esto ya está hecho y funcionando.** `scripts/generar_paginas.mjs` genera en cada ejecución de la Action:

| Tipo | URL | Número |
|---|---|---|
| Índice nacional | `/glp/` | 1 |
| Provincias | `/glp/<provincia>/` | 50 |
| Municipios con 3 o más gasolineras | `/glp/<provincia>/<municipio>/` | 86 |
| Fichas de gasolinera | `/gasolinera/<rotulo>-<municipio>-<id>/` | 1.002 |
| Carreteras con 3 o más gasolineras | `/glp/carreteras/<codigo>/` | 24 (+ índice) |
| Evolución del precio | `/glp/evolucion/` | 1 |
| Guías | `/guias/…` | 4 (+ índice) |

Todas se generan con el título del tipo «Gasolineras de GLP en Madrid: precio del autogás hoy», tabla ordenada, resumen, FAQ, migas y JSON-LD. El sitemap se regenera automáticamente. Así que la pregunta ya no es si es viable, sino qué mejorar:

1. **Robustez** (apartado 0): no regenerar con «hoy» si los datos son viejos; `lastmod` real (S1).
2. **Municipios sin página**: hoy solo tienen página los municipios con 3 o más gasolineras. Las búsquedas «GLP en [ciudad]» también llegan desde ciudades con 0-2 gasolineras. Propuesta: páginas «GLP cerca de [ciudad]» solo para municipios con más de 20.000 habitantes (el padrón del INE se puede versionar como CSV en el repositorio, una vez), con las 5-10 más cercanas en un radio de 25 km. Son unas 400 ciudades y hay que limitarlo así para no fabricar páginas vacías. Esfuerzo: 1-2 días.
3. **Más valor por página**: horario, venta pública o restringida (S6 y S7), «cuánto ahorras frente a la media de la provincia llenando 40 L», y el mínimo y máximo de 30 días a nivel de provincia (ya tienes los datos).
4. **Páginas de comunidad autónoma** (`/glp/comunidad/andalucia/`): son pocas, tienen buena búsqueda y el agregado ya se calcula para Telegram. Esfuerzo: medio día.
5. **Coste**: la generación entera tarda segundos y no cuesta nada. Las 1.175 páginas caben de sobra en GitHub Pages y en Cloudflare Pages.

---

## 7. Funcionalidades para que el usuario vuelva

Estimación para trabajar en ratos libres con tu nivel actual. Una «jornada» son unas 6 h efectivas.

| Funcionalidad | Qué hay ya | Qué haría | Esfuerzo | Retorno |
|---|---|---|---|---|
| **Alertas de precio por Telegram** | El bot geocodifica y calcula «la que más compensa», pero no tiene estado | Comandos `/alerta` (por ubicación y radio, o por favorita) y `/misalertas`. Guardar en **Cloudflare D1 o KV** (gratis). Después de cada actualización de datos, la Action llama a un endpoint del Worker (protegido) que compara y envía los avisos. Aviso cuando una gasolinera de tu zona baje de X €, o cuando tu favorita cambie de precio. | 3-4 jornadas | **Alto**: es la razón más clara para volver y alimenta el canal |
| Vincular la cuenta web con Telegram | — | Botón «Recibir alertas en Telegram» con enlace profundo `t.me/glpfinder_bot?start=<token>`. El Worker asocia el `chat_id` con el `uid`. Las favoritas de la web pasan a ser alertas. | +2 jornadas | Alto (convierte usuarios registrados en recurrentes) |
| Histórico de precios | Ya existe: gráfica SVG de 180 días en cada ficha, Chart.js en favoritas y la página `/glp/evolucion/` | Evolución por provincia en su página, «el día de la semana en que más baja» (cuando haya 3 o más meses de datos) y un resumen mensual automático como artículo (`/glp/informe/2027-01/`). Además es contenido único para SEO y AdSense. | 1-2 jornadas | Medio-alto |
| Calculadora de ahorro frente a gasolina | Ya existe: en `datos.html` (ahorro al mes con depósito y consumo) y en la guía «merece la pena» | Llevarla a donde se decide: en el popup y en la ficha, «con tu coche, llenar aquí te cuesta X €; frente a la más barata a 5 km ahorras Y € descontando el desvío». Reutiliza la lógica de «compensa» del bot. Pedir los datos del vehículo una sola vez con un aviso discreto. | 1-2 jornadas | Medio |
| Resumen semanal personalizado | — | Un mensaje del bot el lunes con «tus favoritas esta semana». Sale casi gratis una vez hechas las alertas. | 0,5 jornadas | Medio |
| Notificaciones push web | Ya hay service worker y manifiesto | Web Push con VAPID enviado desde el Worker. Funciona en Android e iOS 16.4+ con la PWA instalada. | 3-5 jornadas | Medio (Telegram cubre casi lo mismo con menos esfuerzo) |

Las alertas por Telegram van primero porque reutilizan el bot, el canal y los datos que ya tienes, y no necesitan ningún servicio de pago.

---

## Lista de tareas priorizada

### Arreglar ya

| Tarea | Impacto | Esfuerzo |
|---|---|---|
| Diagnosticar la caída del Ministerio: probar la URL desde casa y registrar `e.cause` | Crítico | 1 h |
| Que la Action falle o te avise (issue o correo) si publica datos con más de 24 h | Crítico | 1-2 h |
| Restablecer la descarga (otra red: Worker de Cloudflare o un equipo propio en España) | Crítico | 0,5-2 jornadas, según la causa |
| Bot: no publicar «Hoy…» con datos viejos | Alto | 30 min |
| Páginas: «a fecha de…» en vez de «hoy» cuando los datos son viejos | Alto | 1-2 h |
| `lastmod` real en el sitemap; quitar `changefreq` y `priority` | Medio | 1-2 h |
| Quitar `crossorigin` del `preconnect` a ign.es | Medio (LCP del mapa) | 5 min |
| Deshacer la estrella de favorita y avisar si falla el guardado | Medio | 30 min |
| Comprobar en Search Console la indexación y la cobertura de las 1.175 URL | Alto (para decidir lo demás) | 1 h |

### Siguiente paso

| Tarea | Impacto | Esfuerzo |
|---|---|---|
| Comprobar y filtrar «Tipo Venta» restringida; añadir el horario a las fichas | Alto (fiabilidad y contenido único) | 0,5 jornadas |
| Activar Cloudflare Pages y mover el dominio (caché, cabeceras, uso comercial) | Alto para AdSense | 0,5 jornadas |
| Página «Quiénes somos y metodología» + 3-4 guías nuevas | Alto para AdSense | 2-3 jornadas |
| Alertas de precio por Telegram (D1 o KV) | Alto (retención) | 3-4 jornadas |
| IndexNow en la primera ejecución del día | Bajo-medio | 30 min |
| Cargar Firebase solo si hay sesión previa | Medio (rendimiento del mapa) | 2-3 h |
| Reglas de Firestore con validación + App Check | Medio (protección de la cuota) | 0,5 jornadas |
| Actualizar las acciones de GitHub (aviso de Node 20) | Bajo, pero acabará rompiendo | 30 min |
| Solicitar AdSense → CMP de Google + `ads.txt` + privacidad y cookies actualizadas | Objetivo | 0,5 jornadas tras la aprobación |

### Más adelante

| Tarea | Impacto | Esfuerzo |
|---|---|---|
| Páginas «GLP cerca de [ciudad]» para ciudades sin gasolinera (más de 20.000 habitantes) | Medio-alto (long tail) | 1-2 jornadas |
| Páginas por comunidad autónoma | Medio | 0,5 jornadas |
| Calculadora de ahorro en el popup y la ficha con los datos del vehículo | Medio | 1-2 jornadas |
| Vincular la cuenta web con Telegram | Medio-alto | 2 jornadas |
| Informe mensual automático y evolución por provincia | Medio | 1-2 jornadas |
| Módulo común (`slug`, `CCAA`, `euro`…) para la web, el generador y el bot | Bajo (mantenimiento) | 0,5 jornadas |
| Limpiar el código muerto (`leerHistorialAntiguo`, la regla `historial_precios`, `sitemap.xml` y `robots.txt` versionados, el workflow manual de Telegram) y actualizar el `README` | Bajo | 2 h |
| Revisar el respaldo de rutas (demo de OSRM) antes de que haya tráfico comercial | Medio cuando haya tráfico | 0,5 jornadas |
| Sacar el `.docx` del repositorio público si no debe estar ahí | — | 5 min |
| Notificaciones push web | Medio | 3-5 jornadas |
