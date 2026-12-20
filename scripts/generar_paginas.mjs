// Genera páginas estáticas indexables a partir de public/data/precios.json:
//   public/glp/index.html                         -> precio del GLP hoy en España (todas las provincias)
//   public/glp/<provincia>/index.html             -> gasolineras de GLP de cada provincia
//   public/glp/<provincia>/<municipio>/index.html -> municipios con varias gasolineras
//   public/gasolinera/<rotulo>-<municipio>-<id>/  -> ficha de cada gasolinera (precio, evolución y cercanas)
//   public/sitemap.xml                            -> mapa del sitio con todas las páginas
// Se ejecuta en GitHub Actions después de scripts/actualizar_datos.mjs.

import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { construirGuias } from "./guias.mjs";
import { extraerCarretera, ordenCarretera, DESCRIPCION } from "./carreteras.mjs";
import path from "node:path";
import { datosViejos, diaMes } from "./fecha.mjs";

const SITE_URL = (process.env.SITE_URL || "https://glpfinder.es/").replace(/\/?$/, "/");
const PUBLIC = "public";
const MIN_MUNICIPIO = 3; // gasolineras mínimas para que un municipio tenga página propia
const MIN_CARRETERA = 3; // gasolineras mínimas para que una carretera tenga página propia
const CCAA_DE_PROV = (p) => (PROVINCIAS[p] || [])[1];

const CAMPO_GLP = "Precio Gases licuados del petróleo";

// "hoy" solo si los precios son de las últimas 24 h. Si no se han podido actualizar, los textos dicen
// la fecha real ("el 9 de diciembre") y todas las páginas muestran un aviso (se fija en main()).
let HOY = "hoy", HOY_M = "Hoy", AVISO_VIEJOS = "";

const CCAA = {
  "01": "Andalucía", "02": "Aragón", "03": "Asturias", "04": "Illes Balears", "05": "Canarias",
  "06": "Cantabria", "07": "Castilla-La Mancha", "08": "Castilla y León", "09": "Cataluña",
  "10": "Comunitat Valenciana", "11": "Extremadura", "12": "Galicia", "13": "Comunidad de Madrid",
  "14": "Región de Murcia", "15": "Navarra", "16": "País Vasco", "17": "La Rioja", "18": "Ceuta", "19": "Melilla",
};

// Código INE de provincia -> nombre habitual y comunidad
const PROVINCIAS = {
  "01": ["Álava", "16"], "02": ["Albacete", "07"], "03": ["Alicante", "10"], "04": ["Almería", "01"],
  "05": ["Ávila", "08"], "06": ["Badajoz", "11"], "07": ["Illes Balears", "04"], "08": ["Barcelona", "09"],
  "09": ["Burgos", "08"], "10": ["Cáceres", "11"], "11": ["Cádiz", "01"], "12": ["Castellón", "10"],
  "13": ["Ciudad Real", "07"], "14": ["Córdoba", "01"], "15": ["A Coruña", "12"], "16": ["Cuenca", "07"],
  "17": ["Girona", "09"], "18": ["Granada", "01"], "19": ["Guadalajara", "07"], "20": ["Gipuzkoa", "16"],
  "21": ["Huelva", "01"], "22": ["Huesca", "02"], "23": ["Jaén", "01"], "24": ["León", "08"],
  "25": ["Lleida", "09"], "26": ["La Rioja", "17"], "27": ["Lugo", "12"], "28": ["Madrid", "13"],
  "29": ["Málaga", "01"], "30": ["Murcia", "14"], "31": ["Navarra", "15"], "32": ["Ourense", "12"],
  "33": ["Asturias", "03"], "34": ["Palencia", "08"], "35": ["Las Palmas", "05"], "36": ["Pontevedra", "12"],
  "37": ["Salamanca", "08"], "38": ["Santa Cruz de Tenerife", "05"], "39": ["Cantabria", "06"], "40": ["Segovia", "08"],
  "41": ["Sevilla", "01"], "42": ["Soria", "08"], "43": ["Tarragona", "09"], "44": ["Teruel", "02"],
  "45": ["Toledo", "07"], "46": ["Valencia", "10"], "47": ["Valladolid", "08"], "48": ["Bizkaia", "16"],
  "49": ["Zamora", "08"], "50": ["Zaragoza", "02"], "51": ["Ceuta", "18"], "52": ["Melilla", "19"],
};

// "pertenece a ..." con el artículo correcto; vacío en comunidades uniprovinciales
const PERTENECE = { "04": "a las Illes Balears", "10": "a la Comunitat Valenciana", "16": "al País Vasco" };
const UNIPROVINCIALES = ["03", "06", "13", "14", "15", "17", "18", "19"];
const frasePertenece = (nombre, ccaa) => UNIPROVINCIALES.includes(ccaa) ? "" : ` ${nombre} pertenece ${PERTENECE[ccaa] || "a " + CCAA[ccaa]}.`;

const LOGOS = ["REPSOL", "CEPSA", "MOEVE", "GALP", "PLENOIL", "PETROPRIX", "BP", "SHELL", "BALLENOIL"];
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

// ---------- utilidades ----------
const num = (t) => parseFloat(String(t ?? "").replace(",", "."));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const euro = (v, dec = 3) => v.toFixed(dec).replace(".", ",") + " €";
const slug = (t) => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/\(.*?\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
// Misma regla que en index.html (fichaEstacion) para que los enlaces del mapa coincidan
const slugEstacion = (rotulo, municipio, id) => [slug(rotulo) || "gasolinera", slug(municipio), id].filter(Boolean).join("-");
const media = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
const titulo = (t) => String(t).toLowerCase().replace(/(^|[\s(/-])([a-záéíóúñü])/g, (m, a, b) => a + b.toUpperCase())
  .replace(/\b(De|Del|La|Las|Los|El|Y|E)\b/g, (m) => m.toLowerCase()).replace(/^./, (c) => c.toUpperCase());

function logo(rotulo) {
  const r = String(rotulo || "").toUpperCase();
  const m = LOGOS.find((x) => r.includes(x));
  return (m === "CEPSA" ? "cepsa" : m ? m.toLowerCase() : "default") + ".webp";
}

function fechaLarga(f) {
  // "20/10/2026 23:32:05" -> "20 de octubre de 2026 a las 23:32"
  const [dia, hora] = String(f).split(" ");
  const [d, m, a] = dia.split("/").map(Number);
  const [hh, mm] = String(hora).split(":");
  return `${d} de ${MESES[m - 1]} de ${a} a las ${hh.padStart(2, "0")}:${mm}`;
}

// ---------- plantilla común ----------
function pagina({ prefijo, ruta, title, description, h1, lead, cuerpo, jsonld = [], seccion = "precios" }) {
  const url = SITE_URL + ruta;
  return `<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="theme-color" content="#0E1116">
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}">
    <meta name="robots" content="index, follow">
    <link rel="canonical" href="${url}">
    <link rel="manifest" href="${prefijo}manifest.webmanifest">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="glpfinder">
    <meta property="og:locale" content="es_ES">
    <meta property="og:title" content="${esc(h1)}">
    <meta property="og:description" content="${esc(description)}">
    <meta property="og:url" content="${url}">
    <meta property="og:image" content="${SITE_URL}img/og.png">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta name="twitter:card" content="summary_large_image">
    <link rel="icon" type="image/svg+xml" href="${prefijo}img/favicon.svg">
    <link rel="icon" type="image/png" sizes="32x32" href="${prefijo}img/favicon-32.png">
    <link rel="apple-touch-icon" href="${prefijo}img/apple-touch-icon.png">
    <link rel="stylesheet" href="${prefijo}styles.css?v=22">
    <script data-goatcounter="https://glpfinder.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>
${jsonld.map((j) => `    <script type="application/ld+json">${JSON.stringify(j)}</script>`).join("\n")}
</head>
<body>
    <header>
        <a href="${prefijo}index.html" class="logo" aria-label="glpfinder, ir al mapa">
            <img src="${prefijo}img/logo-negativo.svg" width="105" height="26" alt="glpfinder">
        </a>
        <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="menu-principal" aria-label="Abrir menú">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
        </button>
        <nav class="nav-links" id="menu-principal" aria-label="Principal">
            <a href="${prefijo}index.html">Mapa</a>
            <a href="${prefijo}glp/"${seccion === "precios" ? ' aria-current="page"' : ""}>Precios</a>
            <a href="${prefijo}guias/"${seccion === "guias" ? ' aria-current="page"' : ""}>Guías</a>
            <a href="${prefijo}favoritas.html">Mis favoritas</a>
            <a href="${prefijo}datos.html">Mi vehículo</a>
            <a href="${prefijo}contacto.html">Contacto</a>
            <a href="${prefijo}auth.html" id="nav-auth">Acceder</a>
        </nav>
    </header>

    <div class="page-band">
        <div class="page-band-inner">
${cuerpo.migas}
            <h1>${esc(h1)}</h1>
            <p>${lead}</p>${AVISO_VIEJOS}
        </div>
    </div>

    <main class="seo-main">
${cuerpo.html}
    </main>

    <footer class="pie">
        <p>Precios oficiales del <a href="https://geoportalgasolineras.es/" rel="noopener">Ministerio para la Transición Ecológica y el Reto Demográfico</a>. glpfinder no está vinculado a ninguna marca de carburantes.</p>
        <p><a href="${prefijo}index.html">Mapa</a> · <a href="${prefijo}glp/">Precios por provincia</a> · <a href="${prefijo}guias/">Guías</a> · <a href="${prefijo}contacto.html">Contacto</a> · <a href="https://t.me/glpfinder" rel="noopener">Canal de Telegram</a></p>
        <p><a href="${prefijo}aviso-legal.html">Aviso legal</a> · <a href="${prefijo}privacidad.html">Privacidad</a> · <a href="${prefijo}cookies.html">Cookies</a></p>
    </footer>
    <script src="${prefijo}nav.js" defer></script>
</body>
</html>
`;
}

function migas(prefijo, items) {
  const html = items.map((it, i) => i === items.length - 1
    ? `<span aria-current="page">${esc(it.nombre)}</span>`
    : `<a href="${it.href}">${esc(it.nombre)}</a>`).join(' <span aria-hidden="true">/</span> ');
  return `            <nav class="migas" aria-label="Estás en">${html}</nav>`;
}

function jsonMigas(items) {
  return {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.nombre, item: SITE_URL + it.ruta })),
  };
}

function jsonFAQ(pares) {
  return {
    "@context": "https://schema.org", "@type": "FAQPage",
    mainEntity: pares.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
  };
}

function tablaEstaciones(lista, prefijo, { conMunicipio = true, mediaRef }) {
  const filas = lista.map((e, i) => {
    const cls = e.precio <= mediaRef - 0.015 ? "barato" : e.precio >= mediaRef + 0.015 ? "caro" : "medio";
    const mapa = `${prefijo}index.html?id=${encodeURIComponent(e.id)}&lat=${e.lat}&lng=${e.lng}`;
    return `            <tr>
                <td class="t-pos">${i + 1}</td>
                <td class="t-est"><div class="t-est-in"><img src="${prefijo}img/marcas/${logo(e.rotulo)}" alt="" width="22" height="22" loading="lazy"><span><a class="t-ficha" href="${prefijo}gasolinera/${e.slug}/"><strong>${esc(e.rotulo)}</strong></a><small>${esc(e.direccion)}${conMunicipio ? ", " + esc(e.municipio) : ""}</small></span></div></td>
                <td class="t-precio"><span class="tag tag--${cls}">${euro(e.precio)}</span></td>
                <td class="t-mapa"><a href="${mapa}" aria-label="Ver ${esc(e.rotulo)} en el mapa">Ver en el mapa</a></td>
            </tr>`;
  }).join("\n");
  return `        <div class="tabla-envoltorio">
        <table class="tabla-precios">
            <thead><tr><th scope="col">#</th><th scope="col">Gasolinera</th><th scope="col">Precio GLP</th><th scope="col"><span class="sr-only">Mapa</span></th></tr></thead>
            <tbody>
${filas}
            </tbody>
        </table>
        </div>`;
}

function resumen(items) {
  return `        <div class="seo-resumen">
${items.map(([v, l]) => `            <div><strong>${v}</strong><span>${l}</span></div>`).join("\n")}
        </div>`;
}

// Invitación al canal de Telegram (resumen diario automático)
const CTA_TELEGRAM = `        <a class="cta-telegram" href="https://t.me/glpfinder" rel="noopener" target="_blank">
            <span class="cta-telegram-icono"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21.4 4.2 2.9 11.3c-1.1.4-1.1 1.1-.2 1.4l4.7 1.5 1.8 5.6c.2.6.4.8.8.8.4 0 .6-.2.9-.5l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.3-.5-1.8-1.3-1.8zM8.4 13.9l9.4-5.9c.5-.3.8-.1.5.2l-7.9 7.2-.3 3.3-1.7-4.8z"/></svg></span>
            <span class="cta-telegram-txt"><strong>El GLP más barato, cada mañana en tu móvil</strong><span>Únete al canal de Telegram de glpfinder: la media del día y las gasolineras más baratas de cada comunidad.</span></span>
            <span class="cta-telegram-btn">Unirme</span>
        </a>`;

function faqHTML(pares) {
  return `        <section class="seo-bloque">
            <h2>Preguntas frecuentes</h2>
${pares.map(([q, a]) => `            <details class="faq"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("\n")}
        </section>`;
}

const comparar = (m, nac) => {
  const d = m - nac;
  if (Math.abs(d) < 0.005) return "en la media nacional";
  return `${euro(Math.abs(d))} ${d < 0 ? "por debajo" : "por encima"} de la media nacional`;
};

// ---------- ficha de una gasolinera ----------
const R_TIERRA = 6371;
function distanciaKm(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R_TIERRA * Math.asin(Math.sqrt(h));
}
const km = (d) => (d < 10 ? d.toFixed(1) : Math.round(d).toString()).replace(".", ",") + " km";
const cts = (d) => {
  const c = Math.round(Math.abs(d) * 1000) / 10;
  return (Number.isInteger(c) ? String(c) : c.toFixed(1).replace(".", ",")) + (c === 1 ? " céntimo" : " céntimos");
};
const fechaCorta = (iso) => { const [, m, d] = iso.split("-").map(Number); return `${d} ${MESES[m - 1].slice(0, 3)}`; };

async function leerHistorial(id) {
  const f = path.join(PUBLIC, "data", "historial", `${id}.json`);
  if (!existsSync(f)) return [];
  try { return JSON.parse(await readFile(f, "utf8")).filter((r) => r.precio > 0); } catch { return []; }
}

// Fecha (AAAA-MM-DD) del último cambio de precio; si nunca ha cambiado, la del primer registro
function ultimoCambio(hist) {
  for (let k = hist.length - 1; k > 0; k--) if (Math.abs(hist[k].precio - hist[k - 1].precio) >= 0.0005) return hist[k].fecha;
  return hist[0]?.fecha || null;
}

// Precio de hace n días (el último registro anterior o igual a esa fecha)
function precioHace(hist, hoyISO, dias) {
  const lim = new Date(Date.parse(hoyISO) - dias * 864e5).toISOString().slice(0, 10);
  const prev = hist.filter((r) => r.fecha <= lim);
  return prev.length ? prev[prev.length - 1].precio : null;
}

// Gráfica SVG estática (sin JavaScript): se ve al instante y la lee cualquier navegador
function graficaSVG(hist) {
  const W = 640, H = 230, L = 70, R = 40, T = 14, B = 34;
  const DIA = 864e5;
  const t = (f) => Date.parse(f + "T12:00:00Z");
  const ys = hist.map((r) => r.precio);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 0.02) { const c = (y0 + y1) / 2; y0 = c - 0.01; y1 = c + 0.01; }
  const pad = (y1 - y0) * 0.15; y0 -= pad; y1 += pad;
  const x0 = t(hist[0].fecha), x1 = t(hist[hist.length - 1].fecha);
  const nDias = Math.round((x1 - x0) / DIA) + 1;
  const X = (ms) => nDias === 1 ? (L + W - R) / 2 : L + ((ms - x0) / (x1 - x0)) * (W - L - R);
  const Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const pr = (v) => v.toFixed(3).replace(".", ",");

  // Línea por tramos: si falta un día, la línea se corta en lugar de unir fechas separadas
  let linea = "", area = "", tramo = [];
  const cerrar = () => {
    if (!tramo.length) return;
    const d = tramo.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    linea += d + " ";
    if (tramo.length > 1) area += `${d} L${tramo[tramo.length - 1][0].toFixed(1)},${H - B} L${tramo[0][0].toFixed(1)},${H - B} Z `;
    tramo = [];
  };
  hist.forEach((r, k) => {
    if (k && Math.round((t(r.fecha) - t(hist[k - 1].fecha)) / DIA) > 1) cerrar();
    tramo.push([X(t(r.fecha)), Y(r.precio)]);
  });
  cerrar();

  // Un punto por día con su precio (al pasar el ratón o tocarlo se ve la fecha y el precio)
  const radio = nDias <= 45 ? 3.6 : 0;
  const puntos = hist.map((r, k) => {
    const ult = k === hist.length - 1;
    return `<circle cx="${X(t(r.fecha)).toFixed(1)}" cy="${Y(r.precio).toFixed(1)}" r="${ult ? 5 : radio || 2}" class="${ult ? "g-punto" : "g-dia"}"><title>${fechaCorta(r.fecha)}: ${pr(r.precio)} €</title></circle>`;
  }).join("");

  // Fechas del eje: todas si caben (hasta 10 días); si no, unas 6 repartidas
  const paso = nDias <= 10 ? 1 : Math.ceil(nDias / 6);
  const etiquetas = [];
  for (let k = 0; k < nDias; k += paso) etiquetas.push(x0 + k * DIA);
  if (Math.round((x1 - etiquetas[etiquetas.length - 1]) / DIA) >= Math.max(1, paso / 2)) etiquetas.push(x1);
  else etiquetas[etiquetas.length - 1] = x1;
  // En móvil el texto es más grande: si hay muchas fechas se ocultan las alternas (class g-alt)
  const ejeX = etiquetas.map((ms, k) => {
    const alt = etiquetas.length > 5 && k % 2 === 1 && k !== etiquetas.length - 1 ? ' class="g-alt"' : "";
    return `<text x="${X(ms).toFixed(1)}" y="${H - 10}" text-anchor="middle"${alt}>${fechaCorta(new Date(ms).toISOString().slice(0, 10))}</text>`;
  }).join("");

  const marcas = [y0 + (y1 - y0) * 0.12, (y0 + y1) / 2, y1 - (y1 - y0) * 0.12]
    .map((v) => `<line x1="${L}" x2="${W - R}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" class="g-rejilla"/><text x="0" y="${(Y(v) + 4).toFixed(1)}">${pr(v)}</text>`).join("");
  const ult = hist[hist.length - 1];
  return `<svg class="grafica" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del precio del GLP del ${fechaCorta(hist[0].fecha)} al ${fechaCorta(ult.fecha)}: de ${pr(hist[0].precio)} € a ${pr(ult.precio)} €">
                ${marcas}<path d="${area}" class="g-area"/><path d="${linea}" class="g-linea"/>
                ${puntos}
                ${ejeX}
            </svg>`;
}

async function fichaEstacion(e, { estaciones, infoProv, infoMun, mediaNac, fecha, hoyISO, porCarretera }) {
  const prov = infoProv[e.prov];
  const mun = infoMun[`${e.prov}|${e.municipio}`];
  const prefijo = "../../";
  const ruta = `gasolinera/${e.slug}/`;
  const pos = prov.lista.indexOf(e) + 1;
  const nProv = prov.lista.length;

  const hist = (await leerHistorial(e.id)).slice(-180);
  const hace7 = precioHace(hist, hoyISO, 7), hace30 = precioHace(hist, hoyISO, 30);
  const ult90 = hist.slice(-90).map((r) => r.precio);

  const cercanas = estaciones.filter((o) => o !== e).map((o) => ({ ...o, d: distanciaKm(e, o) }))
    .sort((a, b) => a.d - b.d).slice(0, 6);
  const masBarataCerca = cercanas.filter((o) => o.d <= 15 && o.precio < e.precio - 0.0005).sort((a, b) => a.precio - b.precio)[0];

  const refZona = mun && mun.n >= 2 ? { nombre: e.municipio, media: mun.media, tipo: "municipio" } : { nombre: prov.nombre, media: prov.media, tipo: "provincia" };
  const dif = e.precio - refZona.media;
  const cls = dif <= -0.015 ? "barato" : dif >= 0.015 ? "caro" : "medio";
  const fraseZona = Math.abs(dif) < 0.0005 ? `justo en la media ${refZona.tipo === "municipio" ? "del municipio" : "de la provincia"}`
    : `${cts(dif)} ${dif < 0 ? "más barata" : "más cara"} que la media ${refZona.tipo === "municipio" ? "de " + refZona.nombre : "de la provincia"} (${euro(refZona.media)})`;
  let fraseTendencia = "";
  if (hace7 != null && Math.abs(e.precio - hace7) >= 0.0005) fraseTendencia = `En la última semana ha ${e.precio < hace7 ? "bajado" : "subido"} ${cts(e.precio - hace7)}.`;
  else if (hace7 != null) fraseTendencia = "El precio no ha cambiado en la última semana.";

  const nombreCorto = e.nombre;
  const lugar = `${e.direccion}, ${e.municipio} (${prov.nombre})`;
  const mapa = `${prefijo}index.html?id=${encodeURIComponent(e.id)}&lat=${e.lat}&lng=${e.lng}`;

  const items = [{ nombre: "Precios del GLP", href: "../../glp/", ruta: "glp/" }, { nombre: prov.nombre, href: `../../glp/${prov.sp}/`, ruta: `glp/${prov.sp}/` }];
  if (mun && mun.ruta) items.push({ nombre: e.municipio, href: `../../${mun.ruta}`, ruta: mun.ruta });
  items.push({ nombre: e.rotulo, href: "./", ruta });

  const faq = [
    [`¿Cuánto cuesta el GLP en ${nombreCorto}?`, `Según los precios oficiales del ${fecha}, el GLP (autogás) cuesta ${euro(e.precio)} el litro en ${e.rotulo}, ${lugar}.`],
    [`¿Es barata la gasolinera ${nombreCorto}?`, `Está ${fraseZona}. Es la ${pos}.ª más barata de las ${nProv} gasolineras con GLP de ${prov.nombre}.`],
    [`¿Hay GLP más barato cerca de ${e.rotulo} ${e.municipio}?`, masBarataCerca
      ? `Sí: ${masBarataCerca.rotulo} en ${masBarataCerca.municipio}, a ${km(masBarataCerca.d)}, lo vende a ${euro(masBarataCerca.precio)} el litro.`
      : "No hay ninguna gasolinera con el GLP más barato en 15 km a la redonda."],
  ];

  const grafica = hist.length >= 2 ? graficaSVG(hist)
    : `<p class="ficha-vacio">Guardamos el precio de esta gasolinera cada día desde el ${fechaCorta(hist[0]?.fecha || hoyISO)}. En unos días verás aquí cómo evoluciona.</p>`;
  const cifrasHist = hist.length >= 2 ? `
            <div class="ficha-cifras">
                <div><span>Hace 7 días</span><strong>${hace7 != null ? euro(hace7) : "—"}</strong></div>
                <div><span>Hace 30 días</span><strong>${hace30 != null ? euro(hace30) : "—"}</strong></div>
                <div><span>Mínimo ${ult90.length >= 90 ? "90 días" : "del periodo"}</span><strong>${euro(Math.min(...ult90))}</strong></div>
                <div><span>Máximo ${ult90.length >= 90 ? "90 días" : "del periodo"}</span><strong>${euro(Math.max(...ult90))}</strong></div>
            </div>` : "";

  const listaCercanas = cercanas.map((o) => {
    const c = o.precio <= e.precio - 0.0005 ? "barato" : o.precio >= e.precio + 0.0005 ? "caro" : "medio";
    return `                <li><img src="${prefijo}img/marcas/${logo(o.rotulo)}" alt="" width="22" height="22" loading="lazy"><span class="cerca-txt"><a href="../${o.slug}/">${esc(o.rotulo)}</a><small>${esc(o.municipio)} · a ${km(o.d)}</small></span><span class="tag tag--${c}">${euro(o.precio)}</span></li>`;
  }).join("\n");

  const jsonGas = {
    "@context": "https://schema.org", "@type": "GasStation", name: e.nombre, url: SITE_URL + ruta,
    address: { "@type": "PostalAddress", streetAddress: e.direccion, postalCode: e.cp || undefined, addressLocality: e.municipio, addressRegion: prov.nombre, addressCountry: "ES" },
    geo: { "@type": "GeoCoordinates", latitude: +e.lat.toFixed(6), longitude: +e.lng.toFixed(6) },
    ...(e.rotulo !== "Sin rótulo" ? { brand: { "@type": "Brand", name: e.rotulo } } : {}),
  };

  const html = pagina({
    prefijo, ruta,
    title: `GLP en ${e.nombre}: ${euro(e.precio)}/L ${HOY} | glpfinder`,
    description: `Precio del GLP ${HOY} en ${e.rotulo}, ${lugar}: ${euro(e.precio)} el litro. ${fraseZona.charAt(0).toUpperCase() + fraseZona.slice(1)}. Evolución del precio y gasolineras con autogás cercanas.`,
    h1: `GLP en ${e.nombre}`,
    lead: `${esc(lugar)}. Precio oficial del ${esc(fecha)}.`,
    jsonld: [jsonMigas(items), jsonGas, jsonFAQ(faq)],
    cuerpo: {
      migas: migas(prefijo, items),
      html: `        <div class="seo-resumen">
            <div><strong class="precio-${cls}">${euro(e.precio)}</strong><span>Precio del GLP ${HOY}</span></div>
            <div><strong>${euro(refZona.media)}</strong><span>Media ${refZona.tipo === "municipio" ? "en " + esc(e.municipio) : "en la provincia"}</span></div>
            <div><strong>${pos}.ª</strong><span>más barata de ${nProv} en ${esc(prov.nombre)}</span></div>
        </div>
        <div class="ficha-acciones">
            <a class="btn btn--primario" href="${mapa}">Ver en el mapa</a>
            <a class="btn btn--verde" href="https://www.google.com/maps/dir/?api=1&amp;destination=${e.lat},${e.lng}" rel="noopener" target="_blank">Cómo llegar con Google Maps</a>
            <a class="btn btn--azul" href="https://waze.com/ul?ll=${e.lat},${e.lng}&amp;navigate=yes" rel="noopener" target="_blank">Ir con Waze</a>
        </div>
        <p class="seo-texto">El GLP en <strong>${esc(e.rotulo)}</strong>, en ${esc(e.direccion)}, ${esc(e.municipio)}, cuesta ${HOY} ${euro(e.precio)} el litro, ${esc(fraseZona)}. Es la ${pos}.ª gasolinera con autogás más barata de las ${nProv} de ${esc(prov.nombre)}${Math.abs(e.precio - mediaNac) >= 0.005 ? ` y está ${comparar(e.precio, mediaNac)} (${euro(mediaNac)})` : ""}. ${fraseTendencia} Llenar un depósito de 40 litros cuesta unos ${euro(e.precio * 40, 2)}.</p>
        <section class="seo-bloque">
            <h2>Evolución del precio</h2>
            ${grafica}${cifrasHist}
        </section>
        <section class="seo-bloque">
            <h2>Gasolineras con GLP cerca</h2>
            <ul class="lista-cercanas">
${listaCercanas}
            </ul>
            <p class="ficha-mas"><a href="../../${mun && mun.ruta ? mun.ruta : `glp/${prov.sp}/`}">Ver todas las gasolineras de GLP de ${esc(mun && mun.ruta ? e.municipio : prov.nombre)}</a></p>${e.carretera && porCarretera[e.carretera.codigo] ? `
            <p class="ficha-mas"><a href="../../glp/carreteras/${slug(e.carretera.codigo)}/">Gasolineras de GLP en la ${esc(e.carretera.codigo)}${e.carretera.km != null ? `, de kilómetro a kilómetro` : ""}</a></p>` : ""}
        </section>
${CTA_TELEGRAM}
${faqHTML(faq)}`,
    },
  });
  await mkdir(path.join(PUBLIC, ruta), { recursive: true });
  await writeFile(path.join(PUBLIC, ruta, "index.html"), html);
}

// ---------- principal ----------
async function main() {
  const datos = JSON.parse(await readFile(path.join(PUBLIC, "data", "precios.json"), "utf8"));
  datos.ListaEESSPrecio = datos.filas.map((f) => Object.fromEntries(datos.campos.map((c, i) => [c, f[i]])));
  const fecha = fechaLarga(datos.Fecha);
  const hoyISO = new Date().toISOString().slice(0, 10);
  if (datosViejos(datos.Fecha)) {
    HOY = `el ${diaMes(datos.Fecha)}`;
    HOY_M = `El ${diaMes(datos.Fecha)}`;
    AVISO_VIEJOS = `
            <p class="aviso-datos" role="note">No hemos podido actualizar los precios desde el ${esc(fecha)}. Pueden haber cambiado: comprueba el precio en la gasolinera.</p>`;
    console.log(`::warning::Páginas generadas con precios del ${datos.Fecha}: los textos usan esa fecha en vez de "hoy".`);
  }

  const estaciones = datos.ListaEESSPrecio.map((e) => ({
    id: e.IDEESS, rotulo: (e["Rótulo"] || "Sin rótulo").trim(), direccion: titulo(e["Dirección"] || ""),
    municipio: (e.Municipio || titulo(e.Localidad || "")).trim(), cp: e["C.P."],
    lat: num(e.Latitud), lng: num(e["Longitud (WGS84)"]), precio: num(e[CAMPO_GLP]),
    prov: String(e.IDProvincia || String(e["C.P."] || "").padStart(5, "0").slice(0, 2)).padStart(2, "0"),
    carretera: extraerCarretera(e["Dirección"]),
  })).filter((e) => e.precio > 0 && PROVINCIAS[e.prov] && isFinite(e.lat) && isFinite(e.lng));
  for (const e of estaciones) e.slug = slugEstacion(e.rotulo, e.municipio, e.id);
  // Fecha del último cambio de precio de cada gasolinera: es el lastmod de su ficha en el sitemap,
  // y el de las páginas que la incluyen es el más reciente de sus gasolineras.
  for (const e of estaciones) e.cambio = ultimoCambio(await leerHistorial(e.id));
  const ultimoDe = (lista) => lista.reduce((m, e) => (e.cambio && (!m || e.cambio > m) ? e.cambio : m), null);
  // Carreteras con al menos 3 gasolineras de GLP: tienen su propia página
  const porCarretera = {};
  for (const e of estaciones) if (e.carretera) (porCarretera[e.carretera.codigo] ||= []).push(e);
  for (const c of Object.keys(porCarretera)) if (porCarretera[c].length < MIN_CARRETERA) delete porCarretera[c];
  // Nombre para títulos: "REPSOL Getafe"; si hay varias de la misma marca en el municipio, se añade la calle
  const repetidos = {};
  for (const e of estaciones) repetidos[`${e.rotulo}|${e.municipio}`] = (repetidos[`${e.rotulo}|${e.municipio}`] || 0) + 1;
  for (const e of estaciones) {
    const base = `${e.rotulo} ${e.municipio}`;
    const calle = e.direccion.replace(/,?\s*(s\/n|km\.?\s*[\d.,]+|\d+.*)$/i, "").trim();
    e.nombre = repetidos[`${e.rotulo}|${e.municipio}`] > 1 && calle ? `${base} (${calle.length > 32 ? calle.slice(0, 31).trim() + "…" : calle})` : base;
  }

  if (estaciones.length < 100) throw new Error(`Muy pocas estaciones (${estaciones.length}); no se regeneran las páginas`);

  const mediaNac = media(estaciones.map((e) => e.precio));
  const ordenadas = [...estaciones].sort((a, b) => a.precio - b.precio);

  // Agrupar por provincia
  const porProv = {};
  for (const e of estaciones) (porProv[e.prov] ||= []).push(e);

  await rm(path.join(PUBLIC, "glp"), { recursive: true, force: true });
  await rm(path.join(PUBLIC, "gasolinera"), { recursive: true, force: true });
  await rm(path.join(PUBLIC, "guias"), { recursive: true, force: true });
  const infoProv = {};  // cod -> { nombre, sp, ccaa, media, lista ordenada }
  const infoMun = {};   // "cod|municipio" -> { media, n, ruta (si tiene página) }
  const modGlobal = ultimoDe(estaciones);
  const urls = [{ loc: SITE_URL, mod: modGlobal }, { loc: SITE_URL + "glp/", mod: modGlobal }];
  const resumenProv = [];

  for (const [cod, lista] of Object.entries(porProv)) {
    const [nombre, ccaa] = PROVINCIAS[cod];
    const sp = slug(nombre);
    lista.sort((a, b) => a.precio - b.precio);
    const m = media(lista.map((e) => e.precio));
    const barata = lista[0];
    resumenProv.push({ cod, nombre, ccaa, sp, n: lista.length, media: m, min: barata.precio });
    infoProv[cod] = { nombre, sp, ccaa, media: m, lista };

    // Municipios con varias gasolineras
    const porMun = {};
    for (const e of lista) (porMun[e.municipio] ||= []).push(e);
    for (const [mun, l] of Object.entries(porMun)) {
      infoMun[`${cod}|${mun}`] = { media: media(l.map((e) => e.precio)), n: l.length, lista: l, ruta: l.length >= MIN_MUNICIPIO ? `glp/${sp}/${slug(mun)}/` : null };
    }
    const municipios = Object.entries(porMun).filter(([, l]) => l.length >= MIN_MUNICIPIO)
      .map(([mun, l]) => ({ mun, l, sm: slug(mun), media: media(l.map((e) => e.precio)) }))
      .sort((a, b) => a.mun.localeCompare(b.mun, "es"));

    const prefijo = "../../";
    const rutaProv = `glp/${sp}/`;
    const faq = [
      [`¿Cuál es la gasolinera de GLP más barata de ${nombre} ${HOY}?`, `Según los precios oficiales del ${fecha}, es ${barata.rotulo} (${barata.direccion}, ${barata.municipio}), con el autogás a ${euro(barata.precio)} el litro.`],
      [`¿Cuál es el precio medio del GLP en ${nombre}?`, `El precio medio del GLP en ${nombre} es de ${euro(m)} el litro, ${comparar(m, mediaNac)} (${euro(mediaNac)}).`],
      [`¿Cuántas gasolineras venden GLP en ${nombre}?`, `Hay ${lista.length} ${lista.length === 1 ? "gasolinera" : "gasolineras"} con autogás (GLP) en la provincia de ${nombre}.`],
      ["¿Cada cuánto se actualizan los precios?", "glpfinder descarga los precios oficiales del Ministerio varias veces al día. Las gasolineras están obligadas a comunicar cualquier cambio de precio."],
    ];
    const items = [{ nombre: "Precios del GLP", href: "../", ruta: "glp/" }, { nombre, href: "./", ruta: rutaProv }];
    const htmlMun = municipios.length ? `        <section class="seo-bloque">
            <h2>GLP por municipio en ${esc(nombre)}</h2>
            <ul class="lista-enlaces">
${municipios.map((x) => `                <li><a href="${x.sm}/">${esc(x.mun)}</a><span>${x.l.length} gasolineras · media ${euro(x.media)}</span></li>`).join("\n")}
            </ul>
        </section>` : "";

    const htmlProv = pagina({
      prefijo, ruta: rutaProv,
      title: `Gasolineras de GLP en ${nombre}: precio del autogás ${HOY} | glpfinder`,
      description: `Precio del GLP ${HOY} en ${nombre}: ${lista.length} gasolineras con autogás ordenadas de más barata a más cara. La más barata, ${barata.rotulo} en ${barata.municipio}, a ${euro(barata.precio)}/L.`,
      h1: `Gasolineras de GLP en ${nombre}`,
      lead: `Precio del autogás ${HOY} en las ${lista.length} gasolineras de la provincia, de la más barata a la más cara. Actualizado el ${esc(fecha)}.`,
      jsonld: [jsonMigas(items), jsonFAQ(faq)],
      cuerpo: {
        migas: migas(prefijo, items),
        html: `${resumen([[euro(barata.precio), "La más barata"], [euro(m), "Precio medio"], [String(lista.length), "Gasolineras con GLP"]])}
        <p class="seo-texto">La gasolinera de GLP más barata de ${esc(nombre)} es <strong>${esc(barata.rotulo)}</strong>, en ${esc(barata.direccion)} (${esc(barata.municipio)}), a ${euro(barata.precio)} el litro. El precio medio en la provincia es de ${euro(m)}, ${comparar(m, mediaNac)}.${esc(frasePertenece(nombre, ccaa))}</p>
        <section class="seo-bloque">
            <h2>Todas las gasolineras de GLP en ${esc(nombre)}</h2>
${tablaEstaciones(lista, prefijo, { mediaRef: m })}
        </section>
${htmlMun}
${CTA_TELEGRAM}
${faqHTML(faq)}
        <p class="seo-cta"><a class="btn btn--primario" href="${prefijo}index.html">Abrir el mapa de precios</a></p>`,
      },
    });
    await mkdir(path.join(PUBLIC, rutaProv), { recursive: true });
    await writeFile(path.join(PUBLIC, rutaProv, "index.html"), htmlProv);
    urls.push({ loc: SITE_URL + rutaProv, mod: ultimoDe(lista) });

    // Páginas de municipio
    for (const x of municipios) {
      const pm = "../../../";
      const rutaMun = `${rutaProv}${x.sm}/`;
      const bm = x.l[0];
      const faqM = [
        [`¿Dónde está el GLP más barato en ${x.mun}?`, `Según los precios del ${fecha}, en ${bm.rotulo} (${bm.direccion}), a ${euro(bm.precio)} el litro.`],
        [`¿Cuánto cuesta el GLP en ${x.mun}?`, `El precio medio del autogás en ${x.mun} es de ${euro(x.media)} el litro, ${comparar(x.media, mediaNac)}.`],
      ];
      const itemsM = [...items.map((it, i) => ({ ...it, href: i === 0 ? "../../" : "../" })), { nombre: x.mun, href: "./", ruta: rutaMun }];
      const htmlMunP = pagina({
        prefijo: pm, ruta: rutaMun,
        title: `GLP en ${x.mun}: gasolineras con autogás y precio ${HOY} | glpfinder`,
        description: `Precio del GLP ${HOY} en ${x.mun} (${nombre}): ${x.l.length} gasolineras con autogás. La más barata, ${bm.rotulo}, a ${euro(bm.precio)}/L.`,
        h1: `GLP en ${x.mun}`,
        lead: `Las ${x.l.length} gasolineras con autogás de ${esc(x.mun)} (${esc(nombre)}), de la más barata a la más cara. Actualizado el ${esc(fecha)}.`,
        jsonld: [jsonMigas(itemsM), jsonFAQ(faqM)],
        cuerpo: {
          migas: migas(pm, itemsM),
          html: `${resumen([[euro(bm.precio), "La más barata"], [euro(x.media), "Precio medio"], [String(x.l.length), "Gasolineras con GLP"]])}
        <p class="seo-texto">En ${esc(x.mun)} el GLP más barato está en <strong>${esc(bm.rotulo)}</strong> (${esc(bm.direccion)}), a ${euro(bm.precio)} el litro. La media del municipio es de ${euro(x.media)}, ${comparar(x.media, mediaNac)}. <a href="../">Ver todas las gasolineras de ${esc(nombre)}</a>.</p>
        <section class="seo-bloque">
            <h2>Gasolineras de GLP en ${esc(x.mun)}</h2>
${tablaEstaciones(x.l, pm, { conMunicipio: false, mediaRef: x.media })}
        </section>
${CTA_TELEGRAM}
${faqHTML(faqM)}
        <p class="seo-cta"><a class="btn btn--primario" href="${pm}index.html">Abrir el mapa de precios</a></p>`,
        },
      });
      await mkdir(path.join(PUBLIC, rutaMun), { recursive: true });
      await writeFile(path.join(PUBLIC, rutaMun, "index.html"), htmlMunP);
      urls.push({ loc: SITE_URL + rutaMun, mod: ultimoDe(x.l) });
    }
  }

  // ---------- fichas de gasolinera ----------
  for (const e of estaciones) {
    await fichaEstacion(e, { estaciones, infoProv, infoMun, mediaNac, fecha, hoyISO, porCarretera });
    urls.push({ loc: `${SITE_URL}gasolinera/${e.slug}/`, mod: e.cambio });
  }


  // ---------- guías ----------
  const guias = construirGuias({ medias: datos.medias, nGLP: estaciones.length, totalEstaciones: datos.totalEstaciones, fecha, esc, hoy: HOY });
  const itemsGu = [{ nombre: "Guías", href: "../", ruta: "guias/" }];
  for (const g of guias) {
    const ruta = `guias/${g.slug}/`;
    const items = [...itemsGu, { nombre: g.corto, href: "./", ruta }];
    const html = pagina({
      prefijo: "../../", ruta, seccion: "guias", title: g.title, description: g.description, h1: g.h1, lead: esc(g.lead),
      jsonld: [jsonMigas(items), {
        "@context": "https://schema.org", "@type": "Article", headline: g.h1, description: g.description,
        inLanguage: "es-ES", datePublished: "2026-10-21", dateModified: modGlobal || "2026-10-21", mainEntityOfPage: SITE_URL + ruta,
        image: `${SITE_URL}img/og.png`, author: { "@type": "Organization", name: "glpfinder", url: SITE_URL },
        publisher: { "@type": "Organization", name: "glpfinder", logo: { "@type": "ImageObject", url: `${SITE_URL}img/icono-512.png` } },
      }, jsonFAQ(g.faq)],
      cuerpo: {
        migas: migas("../../", items),
        html: `${g.html}
        <section class="seo-bloque">
            <h2>Otras guías</h2>
            <ul class="lista-enlaces">
${guias.filter((o) => o !== g).map((o) => `                <li><a href="../${o.slug}/">${esc(o.corto)}</a><span>${esc(o.resumen)}</span></li>`).join("\n")}
            </ul>
        </section>
${CTA_TELEGRAM}
${faqHTML(g.faq)}
        <p class="seo-cta"><a class="btn btn--primario" href="../../index.html">Buscar el GLP más barato</a></p>`,
      },
    });
    await mkdir(path.join(PUBLIC, ruta), { recursive: true });
    await writeFile(path.join(PUBLIC, ruta, "index.html"), html);
    urls.push({ loc: SITE_URL + ruta, mod: modGlobal });
  }
  const htmlGu = pagina({
    prefijo: "../", ruta: "guias/", seccion: "guias",
    title: "Guías del GLP: ahorro, etiqueta ECO y transformación | glpfinder",
    description: "Guías prácticas sobre el GLP (autogás): cuánto se ahorra, la etiqueta ECO y las zonas de bajas emisiones, cómo pasar el coche a GLP y cómo usar glpfinder.",
    h1: "Guías del GLP",
    lead: "Todo lo que necesitas saber sobre el autogás, con cifras actualizadas cada día con los precios oficiales.",
    jsonld: [jsonMigas(itemsGu)],
    cuerpo: {
      migas: migas("../", itemsGu),
      html: `        <div class="guias-rejilla">
${guias.map((g) => `            <a class="guia-tarjeta" href="${g.slug}/"><strong>${esc(g.corto)}</strong><span>${esc(g.resumen)}</span><em>Leer la guía →</em></a>`).join("\n")}
        </div>
${CTA_TELEGRAM}`,
    },
  });
  await writeFile(path.join(PUBLIC, "guias", "index.html"), htmlGu);
  urls.push({ loc: SITE_URL + "guias/", mod: modGlobal });
  const bloqueGuias = `        <section class="seo-bloque">
            <h2>Guías del GLP</h2>
            <ul class="lista-enlaces">
${guias.map((g) => `                <li><a href="../guias/${g.slug}/">${esc(g.corto)}</a><span>${esc(g.resumen)}</span></li>`).join("\n")}
            </ul>
        </section>`;


  // ---------- carreteras ----------
  const codigos = Object.keys(porCarretera).sort(ordenCarretera);
  const itemsCa = [{ nombre: "Precios del GLP", href: "../../", ruta: "glp/" }, { nombre: "Por carretera", href: "../", ruta: "glp/carreteras/" }];
  const resumenCa = [];
  for (const cod of codigos) {
    const lista = porCarretera[cod].slice().sort((a, b) => (a.carretera.km ?? 1e9) - (b.carretera.km ?? 1e9) || a.prov.localeCompare(b.prov));
    const sc = slug(cod), ruta = `glp/carreteras/${sc}/`;
    const m = media(lista.map((e) => e.precio));
    const barata = lista.reduce((x, y) => (y.precio < x.precio ? y : x));
    const provs = [...new Set(lista.map((e) => PROVINCIAS[e.prov][0]))];
    resumenCa.push({ cod, sc, n: lista.length, min: barata.precio });
    const desc = DESCRIPCION[cod];
    const kmTxt = (e) => (e.carretera.km != null ? `km ${String(e.carretera.km).replace(".", ",")}` : "");
    const filas = lista.map((e) => {
      const cls = e.precio <= m - 0.015 ? "barato" : e.precio >= m + 0.015 ? "caro" : "medio";
      return `            <tr>
                <td class="t-pos">${e.carretera.km != null ? Math.round(e.carretera.km) : "—"}</td>
                <td class="t-est"><div class="t-est-in"><img src="../../../img/marcas/${logo(e.rotulo)}" alt="" width="22" height="22" loading="lazy"><span><a class="t-ficha" href="../../../gasolinera/${e.slug}/"><strong>${esc(e.rotulo)}</strong></a><small>${e.carretera.km != null ? `${kmTxt(e)} · ` : ""}${esc(e.municipio)} (${esc(PROVINCIAS[e.prov][0])})</small></span></div></td>
                <td class="t-precio"><span class="tag tag--${cls}">${euro(e.precio)}</span></td>
                <td class="t-mapa"><a href="../../../index.html?id=${encodeURIComponent(e.id)}&amp;lat=${e.lat}&amp;lng=${e.lng}" aria-label="Ver ${esc(e.rotulo)} en el mapa">Ver en el mapa</a></td>
            </tr>`;
    }).join("\n");
    const faq = [
      [`¿Dónde repostar GLP en la ${cod}?`, `En la ${cod} hay ${lista.length} gasolineras con GLP (autogás) en ${provs.length === 1 ? "la provincia de " + provs[0] : provs.length + " provincias: " + provs.join(", ")}. La lista de esta página las ordena por punto kilométrico.`],
      [`¿Cuál es la gasolinera de GLP más barata de la ${cod}?`, `${barata.rotulo} en ${barata.municipio} (${PROVINCIAS[barata.prov][0]})${kmTxt(barata) ? ", " + kmTxt(barata) : ""}, a ${euro(barata.precio)} el litro según los precios oficiales del ${fecha}.`],
      [`¿Cuánto cuesta el GLP en la ${cod}?`, `De media ${euro(m)} el litro, frente a ${euro(mediaNac)} de media en España.`],
    ];
    const html = pagina({
      prefijo: "../../../", ruta,
      title: `Gasolineras de GLP en la ${cod}: precios por kilómetro | glpfinder`,
      description: `Las ${lista.length} gasolineras con GLP de la ${cod}${desc ? ", " + desc : ""}, ordenadas por kilómetro con su precio ${HOY === "hoy" ? "de hoy" : "del " + HOY.slice(3)}. La más barata: ${barata.rotulo} ${barata.municipio}, ${euro(barata.precio)}/L.`,
      h1: `Gasolineras de GLP en la ${cod}`,
      lead: `${desc ? esc(desc) + ". " : ""}${lista.length} gasolineras con autogás ordenadas por punto kilométrico. Precios oficiales del ${esc(fecha)}.`,
      jsonld: [jsonMigas([...itemsCa.map((it) => ({ ...it, href: "../" + it.href })), { nombre: cod, href: "./", ruta }]), jsonFAQ(faq)],
      cuerpo: {
        migas: migas("../../../", [...itemsCa.map((it) => ({ ...it, href: "../" + it.href })), { nombre: cod, href: "./", ruta }]),
        html: `${resumen([[euro(barata.precio), "La más barata de la " + cod], [euro(m), "Media en la " + cod], [String(lista.length), "Gasolineras con GLP"]])}
        <p class="seo-texto">Si viajas por la ${esc(cod)}, la gasolinera con el GLP más barato es <strong>${esc(barata.rotulo)}</strong> en ${esc(barata.municipio)} (${esc(PROVINCIAS[barata.prov][0])})${kmTxt(barata) ? ", " + kmTxt(barata) : ""}, a ${euro(barata.precio)} el litro. Las gasolineras sin punto kilométrico en su dirección aparecen al final. Para planificar el viaje con paradas, usa las <a href="../../../index.html">rutas del mapa</a>.</p>
        <section class="seo-bloque">
            <h2>Gasolineras de GLP en la ${esc(cod)} por kilómetro</h2>
        <div class="tabla-envoltorio">
        <table class="tabla-precios">
            <thead><tr><th scope="col">Km</th><th scope="col">Gasolinera</th><th scope="col">Precio GLP</th><th scope="col"><span class="sr-only">Mapa</span></th></tr></thead>
            <tbody>
${filas}
            </tbody>
        </table>
        </div>
        </section>
${CTA_TELEGRAM}
${faqHTML(faq)}
        <p class="seo-cta"><a class="btn btn--primario" href="../">Ver otras carreteras</a></p>`,
      },
    });
    await mkdir(path.join(PUBLIC, ruta), { recursive: true });
    await writeFile(path.join(PUBLIC, ruta, "index.html"), html);
    urls.push({ loc: SITE_URL + ruta, mod: ultimoDe(lista) });
  }
  if (codigos.length) {
    const lista = resumenCa.map((c) => `                <li><a href="${c.sc}/">${esc(c.cod)}</a><span>${c.n} gasolineras · desde ${euro(c.min)}</span></li>`).join("\n");
    const htmlCa = pagina({
      prefijo: "../../", ruta: "glp/carreteras/",
      title: "Gasolineras de GLP por carretera y autovía | glpfinder",
      description: `Dónde repostar GLP en las autovías y carreteras nacionales de España: ${codigos.length} carreteras con sus gasolineras de autogás ordenadas por kilómetro y su precio ${HOY === "hoy" ? "de hoy" : "del " + HOY.slice(3)}.`,
      h1: "Gasolineras de GLP por carretera",
      lead: `Para viajar con GLP: las gasolineras de autogás de cada autovía y carretera nacional, ordenadas por kilómetro. Precios del ${esc(fecha)}.`,
      jsonld: [jsonMigas(itemsCa.map((it) => ({ ...it, href: it.ruta === "glp/" ? "../" : "./" })))],
      cuerpo: {
        migas: migas("../../", itemsCa.map((it) => ({ ...it, href: it.ruta === "glp/" ? "../" : "./" }))),
        html: `        <section class="seo-bloque">
            <ul class="lista-enlaces lista-carreteras">
${lista}
            </ul>
        </section>
${CTA_TELEGRAM}`,
      },
    });
    await mkdir(path.join(PUBLIC, "glp", "carreteras"), { recursive: true });
    await writeFile(path.join(PUBLIC, "glp", "carreteras", "index.html"), htmlCa);
    urls.push({ loc: SITE_URL + "glp/carreteras/", mod: ultimoDe(codigos.flatMap((c) => porCarretera[c])) });
  }
  const bloqueCarreteras = codigos.length ? `        <section class="seo-bloque">
            <h2>GLP por carretera</h2>
            <p class="seo-texto">¿Vas de viaje? Consulta las gasolineras de GLP de cada autovía ordenadas por kilómetro: ${resumenCa.slice(0, 8).map((c) => `<a href="carreteras/${c.sc}/">${esc(c.cod)}</a>`).join(", ")} y <a href="carreteras/">todas las carreteras</a>.</p>
        </section>` : "";


  // ---------- evolución del precio (informe siempre actualizado) ----------
  const hists = new Map();
  for (const e of estaciones) hists.set(e.id, await leerHistorial(e.id));
  const porDia = {};
  for (const h of hists.values()) for (const r of h) (porDia[r.fecha] ||= []).push(r.precio);
  const serie = Object.keys(porDia).sort().filter((f) => porDia[f].length >= 100).map((f) => ({ fecha: f, precio: +media(porDia[f]).toFixed(4) }));
  let bloqueEvolucion = "";
  if (serie.length >= 7) {
    const dias = Math.min(30, serie.length - 1);
    const ref = serie[serie.length - 1 - dias];
    const actual = serie[serie.length - 1];
    const variaciones = estaciones.map((e) => {
      const antes = precioHace(hists.get(e.id), actual.fecha, dias);
      return antes ? { ...e, antes, dif: e.precio - antes } : null;
    }).filter(Boolean);
    const cambiaron = variaciones.filter((v) => Math.abs(v.dif) >= 0.0005);
    const bajadas = cambiaron.filter((v) => v.dif < 0).sort((a, b) => a.dif - b.dif).slice(0, 10);
    const subidas = cambiaron.filter((v) => v.dif > 0).sort((a, b) => b.dif - a.dif).slice(0, 10);
    const porC = {};
    for (const v of variaciones) (porC[CCAA_DE_PROV(v.prov)] ||= []).push(v);
    const filasCCAA = Object.entries(porC).filter(([c]) => CCAA[c]).map(([c, l]) => ({ c, ahora: media(l.map((v) => v.precio)), antes: media(l.map((v) => v.antes)) }))
      .sort((a, b) => (a.ahora - a.antes) - (b.ahora - b.antes));
    const dNac = actual.precio - ref.precio;
    const ctsTxt = (d) => { const c = Math.round(Math.abs(d) * 1000) / 10; return (Number.isInteger(c) ? String(c) : c.toFixed(1).replace(".", ",")) + (c === 1 ? " céntimo" : " céntimos"); };
    const flecha = (d) => (Math.abs(d) < 0.0005 ? "=" : d < 0 ? "▼ " + ctsTxt(d) : "▲ " + ctsTxt(d));
    const listaVar = (l) => l.length ? `            <ul class="lista-cercanas">
${l.map((v) => `                <li><img src="../../img/marcas/${logo(v.rotulo)}" alt="" width="22" height="22" loading="lazy"><span class="cerca-txt"><a href="../../gasolinera/${v.slug}/">${esc(v.rotulo)}</a><small>${esc(v.municipio)} (${esc(PROVINCIAS[v.prov][0])}) · antes ${euro(v.antes)}</small></span><span class="tag tag--${v.dif < 0 ? "barato" : "caro"}">${euro(v.precio)}</span></li>`).join("\n")}
            </ul>` : `            <p class="seo-texto">Ninguna en este periodo.</p>`;
    const periodo = `del ${fechaCorta(ref.fecha)} al ${fechaCorta(actual.fecha)}`;
    const faqE = [
      ["¿Ha subido o bajado el GLP este mes?", `En los últimos ${dias} días (${periodo}) la media nacional del GLP ha ${Math.abs(dNac) < 0.0005 ? "seguido igual" : (dNac < 0 ? "bajado " : "subido ") + ctsTxt(dNac)}: de ${euro(ref.precio)} a ${euro(actual.precio)} el litro.`],
      ["¿Cada cuánto cambia el precio del GLP?", `Bastante menos que el de la gasolina o el diésel. En los últimos ${dias} días cambió el precio el ${Math.round(cambiaron.length / Math.max(variaciones.length, 1) * 100)} % de las gasolineras con GLP; el resto lo mantuvo.`],
    ];
    const itemsE = [{ nombre: "Precios del GLP", href: "../", ruta: "glp/" }, { nombre: "Evolución", href: "./", ruta: "glp/evolucion/" }];
    const htmlE = pagina({
      prefijo: "../../", ruta: "glp/evolucion/",
      title: `Evolución del precio del GLP en España: últimos ${dias} días | glpfinder`,
      description: `El precio medio del GLP ha ${Math.abs(dNac) < 0.0005 ? "seguido igual" : (dNac < 0 ? "bajado " : "subido ") + ctsTxt(dNac)} en ${dias} días (${euro(actual.precio)}/L). Evolución diaria, comunidades donde más cambia y mayores bajadas y subidas.`,
      h1: "Evolución del precio del GLP",
      lead: `Cómo ha cambiado el precio del autogás en España ${esc(periodo)}, con los datos oficiales que glpfinder guarda cada día.`,
      jsonld: [jsonMigas(itemsE), jsonFAQ(faqE)],
      cuerpo: {
        migas: migas("../../", itemsE),
        html: `${resumen([[euro(actual.precio), `Media nacional ${HOY}`], [flecha(dNac), `En ${dias} días`], [`${cambiaron.length}`, "Gasolineras que han cambiado el precio"]])}
        <section class="seo-bloque">
            <h2>Media nacional día a día</h2>
            ${graficaSVG(serie.slice(-180))}
        </section>
        <section class="seo-bloque">
            <h2>Por comunidad autónoma</h2>
        <div class="tabla-envoltorio">
        <table class="tabla-precios">
            <thead><tr><th scope="col">Comunidad</th><th scope="col">Hace ${dias} días</th><th scope="col">${HOY_M}</th><th scope="col">Cambio</th></tr></thead>
            <tbody>
${filasCCAA.map((f) => `            <tr><td>${esc(CCAA[f.c])}</td><td>${euro(f.antes)}</td><td>${euro(f.ahora)}</td><td>${flecha(f.ahora - f.antes)}</td></tr>`).join("\n")}
            </tbody>
        </table>
        </div>
        </section>
        <section class="seo-bloque">
            <h2>Las mayores bajadas</h2>
${listaVar(bajadas)}
        </section>
        <section class="seo-bloque">
            <h2>Las mayores subidas</h2>
${listaVar(subidas)}
        </section>
${CTA_TELEGRAM}
${faqHTML(faqE)}
        <p class="seo-cta"><a class="btn btn--primario" href="../../index.html">Buscar el GLP más barato</a></p>`,
      },
    });
    await mkdir(path.join(PUBLIC, "glp", "evolucion"), { recursive: true });
    await writeFile(path.join(PUBLIC, "glp", "evolucion", "index.html"), htmlE);
    urls.push({ loc: SITE_URL + "glp/evolucion/", mod: modGlobal });
    bloqueEvolucion = `        <p class="seo-texto">En los últimos ${dias} días la media nacional ha ${Math.abs(dNac) < 0.0005 ? "seguido igual" : (dNac < 0 ? "bajado " : "subido ") + ctsTxt(dNac)}. <a href="evolucion/">Ver la evolución del precio del GLP</a>.</p>`;
  }

  // ---------- página general ----------
  const porCCAA = {};
  for (const p of resumenProv) (porCCAA[p.ccaa] ||= []).push(p);
  const bloquesCCAA = Object.entries(porCCAA).sort((a, b) => CCAA[a[0]].localeCompare(CCAA[b[0]], "es")).map(([c, ps]) => `            <div class="ccaa-bloque">
                <h3>${esc(CCAA[c])}</h3>
                <ul class="lista-enlaces">
${ps.sort((a, b) => a.nombre.localeCompare(b.nombre, "es")).map((p) => `                    <li><a href="${p.sp}/">${esc(p.nombre)}</a><span>${p.n} gasolineras · media ${euro(p.media)}</span></li>`).join("\n")}
                </ul>
            </div>`).join("\n");
  const provBarata = [...resumenProv].sort((a, b) => a.media - b.media)[0];
  const provCara = [...resumenProv].sort((a, b) => b.media - a.media)[0];
  const top = ordenadas.slice(0, 15).map((e) => ({ ...e, municipio: `${e.municipio} (${PROVINCIAS[e.prov][0]})` }));
  const faqG = [
    [`¿Cuál es el precio medio del GLP en España ${HOY}?`, `El precio medio del GLP (autogás) en España es de ${euro(mediaNac)} el litro según los datos oficiales del ${fecha}.`],
    ["¿Dónde está el GLP más barato de España?", `La gasolinera con el GLP más barato es ${ordenadas[0].rotulo} en ${ordenadas[0].municipio} (${PROVINCIAS[ordenadas[0].prov][0]}), a ${euro(ordenadas[0].precio)} el litro. Por provincias, la media más baja es la de ${provBarata.nombre} (${euro(provBarata.media)}).`],
    ["¿Cuántas gasolineras venden GLP en España?", `Hay ${estaciones.length} gasolineras con autogás en España según el registro del Ministerio.`],
    ["¿De dónde salen los precios?", "De la base de datos oficial del Ministerio para la Transición Ecológica, a la que las gasolineras están obligadas a comunicar sus precios. glpfinder la consulta varias veces al día."],
  ];
  const itemsG = [{ nombre: "Precios del GLP", href: "./", ruta: "glp/" }];
  const htmlG = pagina({
    prefijo: "../", ruta: "glp/",
    title: `Precio del GLP ${HOY} en España por provincias | glpfinder`,
    description: `Precio medio del autogás ${HOY} en España: ${euro(mediaNac)}/L. Consulta el GLP más barato de cada provincia y las ${estaciones.length} gasolineras con GLP, con precios oficiales actualizados.`,
    h1: `Precio del GLP ${HOY} en España`,
    lead: `Media nacional, las gasolineras más baratas y el precio del autogás en cada provincia. Actualizado el ${esc(fecha)}.`,
    jsonld: [jsonMigas(itemsG), jsonFAQ(faqG)],
    cuerpo: {
      migas: migas("../", itemsG),
      html: `${resumen([[euro(mediaNac), "Media nacional"], [euro(ordenadas[0].precio), "La más barata de España"], [String(estaciones.length), "Gasolineras con GLP"]])}
${bloqueEvolucion}
        <p class="seo-texto">${HOY_M} el GLP cuesta de media ${euro(mediaNac)} el litro en España. La provincia con el autogás más barato es <strong>${esc(provBarata.nombre)}</strong> (${euro(provBarata.media)} de media) y la más cara, ${esc(provCara.nombre)} (${euro(provCara.media)}).</p>
        <section class="seo-bloque">
            <h2>Las 15 gasolineras de GLP más baratas de España</h2>
${tablaEstaciones(top, "../", { mediaRef: mediaNac })}
        </section>
        <section class="seo-bloque">
            <h2>Precio del GLP por provincia</h2>
            <div class="ccaa-rejilla">
${bloquesCCAA}
            </div>
        </section>
${bloqueCarreteras}
${bloqueGuias}
${CTA_TELEGRAM}
${faqHTML(faqG)}
        <p class="seo-cta"><a class="btn btn--primario" href="../index.html">Abrir el mapa de precios</a></p>`,
    },
  });
  await mkdir(path.join(PUBLIC, "glp"), { recursive: true });
  await writeFile(path.join(PUBLIC, "glp", "index.html"), htmlG);

  // Páginas legales: sin lastmod (no se conoce la fecha de su última edición desde aquí)
  for (const pg of ["contacto.html", "aviso-legal.html", "privacidad.html", "cookies.html"]) urls.push({ loc: SITE_URL + pg });
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u.loc}</loc>${u.mod ? `<lastmod>${u.mod}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`;
  await writeFile(path.join(PUBLIC, "sitemap.xml"), sitemap);
  await writeFile(path.join(PUBLIC, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}sitemap.xml\n`);
  console.log(`Páginas generadas: ${urls.length - 1} (provincias: ${resumenProv.length}, fichas: ${estaciones.length}, carreteras: ${codigos.length}).`);
  await writeFile(path.join(PUBLIC, "data", "estado-paginas.txt"), `${new Date().toISOString()}\npáginas: ${urls.length - 1}\nfichas: ${estaciones.length}\ncarreteras: ${resumenCa.map((c) => `${c.cod} (${c.n})`).join(", ")}\nsin km: ${estaciones.filter((e) => e.carretera && e.carretera.km == null).length} de ${estaciones.filter((e) => e.carretera).length}\n`);
}

main().catch((e) => { console.error("Error generando páginas:", e); process.exit(1); });
