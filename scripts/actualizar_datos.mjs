// Descarga los precios del Ministerio y genera los datos estáticos de la web:
//   public/data/precios.json          -> estaciones con GLP (formato compacto: campos + filas) y medias nacionales
//   public/data/historial/<IDEESS>.json -> histórico diario del precio del GLP
// Se ejecuta desde GitHub Actions (ver .github/workflows/actualizar-y-desplegar.yml).
// Uso local: node scripts/actualizar_datos.mjs [fichero_json_del_ministerio]

import { readFile, writeFile, mkdir, readdir, appendFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import path from "node:path";
import { horasDesde } from "./fecha.mjs";

// El Ministerio cambió de servidor en 2026: el antiguo (sedeaplicaciones.minetur.gob.es) responde 503.
// Se prueba primero el nuevo y, si falla, el antiguo. Las rutas y el formato son los mismos.
const SERVIDORES = [
  "https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/",
  "https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/",
];
// Desde diciembre de 2026 el servidor nuevo corta las conexiones que llegan desde GitHub Actions
// (desde una conexión doméstica en España sí responde). Por eso hay dos rutas alternativas:
// 1. El Worker de Cloudflare del bot reenvía la petición (bot/worker.js, ruta /ministerio/).
//    Secretos del repositorio: WORKER_DATOS_URL (https://<tu-worker>.workers.dev) y WORKER_DATOS_CLAVE.
const WORKER_URL = (process.env.WORKER_DATOS_URL || "").trim().replace(/\/+$/, "");
const WORKER_CLAVE = (process.env.WORKER_DATOS_CLAVE || "").trim();
// 2. Una copia que sube un ordenador de casa a la release "datos-casa" (scripts/subir_desde_casa.mjs).
//    Solo se usa si es reciente.
const COPIA_CASA = process.env.COPIA_CASA_URL
  || `https://github.com/${process.env.GITHUB_REPOSITORY || "yokki21/GLPFinder"}/releases/download/datos-casa/ministerio.json.gz`;
const HORAS_COPIA_CASA = 6;
let origen = "";
// Si el Ministerio no responde, se vuelve a publicar la última copia buena de la web en vez de fallar
const COPIA_PUBLICADA = "https://glpfinder.es/data/precios.json";
const DIR_DATOS = path.join("public", "data");
const DIR_HISTORIAL = path.join(DIR_DATOS, "historial");
const DIAS_HISTORIAL = 400;

const CAMPO_GLP = "Precio Gases licuados del petróleo";
// Solo los campos que usa la web. Se guardan como filas (sin repetir nombres) para que el archivo pese menos
const CAMPOS = [
  "IDEESS", "Rótulo", "Dirección", "Localidad", "Municipio", "Provincia", "C.P.",
  "Latitud", "Longitud (WGS84)", "IDProvincia", "IDCCAA", CAMPO_GLP,
];

const aNumero = (txt) => (txt ? parseFloat(String(txt).replace(",", ".")) : NaN);

// Formas de pedir una ruta del servicio del Ministerio, por orden de preferencia
function fuentes(ruta) {
  const lista = SERVIDORES.map((base) => ({ nombre: new URL(base).host, url: base + ruta }));
  if (WORKER_URL && WORKER_CLAVE) {
    lista.push({ nombre: "Worker de Cloudflare", url: `${WORKER_URL}/ministerio/${ruta}`, headers: { "X-Clave": WORKER_CLAVE } });
  }
  return lista;
}

async function pedirJSON(fuente, ms) {
  const res = await fetch(fuente.url, { headers: fuente.headers, signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`HTTP ${res.status}${res.status >= 500 ? " " + (await res.text()).slice(0, 200).replace(/\s+/g, " ") : ""}`);
  return res.json();
}

// fetch solo dice "fetch failed": la causa real (TLS, DNS, conexión cortada…) va en e.cause
const motivo = (e) => {
  const c = e?.cause;
  return c ? `${e.message} (${[c.code, c.message].filter(Boolean).join(": ")})` : String(e?.message || e);
};

function comprobarCompleto(datos) {
  if (!Array.isArray(datos?.ListaEESSPrecio) || datos.ListaEESSPrecio.length < 1000) {
    throw new Error("Respuesta incompleta del Ministerio");
  }
  return datos;
}

async function copiaDeCasa() {
  const res = await fetch(COPIA_CASA, { signal: AbortSignal.timeout(60_000) });
  if (res.status === 404) throw new Error("no hay copia subida");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const datos = comprobarCompleto(JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8")));
  const horas = horasDesde(datos.Fecha);
  if (!(horas <= HORAS_COPIA_CASA)) throw new Error(`la copia es del ${datos.Fecha}, demasiado antigua`);
  return datos;
}

async function descargar() {
  let ultimo;
  for (let ronda = 1; ronda <= 3; ronda++) {
    for (const f of fuentes("EstacionesTerrestres/")) {
      try {
        const datos = comprobarCompleto(await pedirJSON(f, 120_000));
        origen = f.nombre;
        return datos;
      } catch (e) {
        ultimo = e;
        console.warn(`Ronda ${ronda}, ${f.nombre}: ${motivo(e)}`);
      }
    }
    try {
      const datos = await copiaDeCasa();
      origen = "copia subida desde casa";
      return datos;
    } catch (e) {
      console.warn(`Ronda ${ronda}, copia de casa: ${motivo(e)}`);
    }
    if (ronda < 3) await new Promise((r) => setTimeout(r, ronda * 30_000));
  }
  if (!WORKER_URL || !WORKER_CLAVE) console.warn("Aviso: faltan los secretos WORKER_DATOS_URL y WORKER_DATOS_CLAVE; no se ha probado el Worker.");
  throw ultimo;
}

function media(lista, campo) {
  const valores = lista.map((e) => aNumero(e[campo])).filter((v) => v > 0);
  return valores.length ? +(valores.reduce((a, b) => a + b, 0) / valores.length).toFixed(3) : null;
}

// Fecha de hoy en hora peninsular (AAAA-MM-DD)
function hoyMadrid() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
}

// Media nacional del GLP de un día, a partir del historial guardado (para comparar con ayer)
async function mediaHistorial(fecha) {
  let nombres = [];
  try { nombres = await readdir(DIR_HISTORIAL); } catch { return null; }
  const precios = [];
  for (const n of nombres) {
    try {
      const r = JSON.parse(await readFile(path.join(DIR_HISTORIAL, n), "utf8")).find((x) => x.fecha === fecha);
      if (r && r.precio > 0) precios.push(r.precio);
    } catch { /* fichero dañado */ }
  }
  return precios.length > 100 ? +(precios.reduce((a, b) => a + b, 0) / precios.length).toFixed(4) : null;
}

// Guarda el precio de una fecha en el historial de cada gasolinera.
// soloSiFalta: no sobrescribe un registro existente (para rellenar días pasados).
async function guardarEnHistorial(estaciones, fecha, soloSiFalta = false) {
  await mkdir(DIR_HISTORIAL, { recursive: true });
  let n = 0;
  for (const e of estaciones) {
    const precio = aNumero(e[CAMPO_GLP]);
    if (!(precio > 0) || !/^\d+$/.test(e.IDEESS)) continue;
    const fichero = path.join(DIR_HISTORIAL, `${e.IDEESS}.json`);
    let registros = [];
    try { registros = JSON.parse(await readFile(fichero, "utf8")); } catch { /* nuevo */ }
    if (soloSiFalta && registros.some((r) => r.fecha === fecha)) continue;
    registros = registros.filter((r) => r.fecha !== fecha);
    registros.push({ fecha, precio });
    registros.sort((a, b) => a.fecha.localeCompare(b.fecha));
    registros = registros.slice(-DIAS_HISTORIAL);
    await writeFile(fichero, JSON.stringify(registros));
    n++;
  }
  return n;
}

// Gasolineras cuyo precio de hoy es distinto del último registrado antes de hoy (como mucho hace 3 días).
// Devuelve [IDEESS, precio anterior, fecha anterior] para el mensaje de cambios del canal de Telegram.
async function cambiosDesdeAyer(estaciones, hoy) {
  const limite = new Date(Date.parse(hoy + "T12:00:00Z") - 3 * 864e5).toISOString().slice(0, 10);
  const cambios = [];
  for (const e of estaciones) {
    const precio = aNumero(e[CAMPO_GLP]);
    if (!(precio > 0) || !/^\d+$/.test(e.IDEESS)) continue;
    let registros = [];
    try { registros = JSON.parse(await readFile(path.join(DIR_HISTORIAL, `${e.IDEESS}.json`), "utf8")); } catch { continue; }
    const previo = registros.filter((r) => r.fecha < hoy && r.fecha >= limite).pop();
    if (previo && Math.abs(previo.precio - precio) >= 0.0005) cambios.push([e.IDEESS, previo.precio, previo.fecha]);
  }
  return cambios;
}

// Cuántas gasolineras tienen registro en cada fecha
async function fechasEnHistorial() {
  const cuenta = {};
  let nombres = [];
  try { nombres = await readdir(DIR_HISTORIAL); } catch { return cuenta; }
  for (const n of nombres) {
    try { for (const r of JSON.parse(await readFile(path.join(DIR_HISTORIAL, n), "utf8"))) cuenta[r.fecha] = (cuenta[r.fecha] || 0) + 1; } catch { /* dañado */ }
  }
  return cuenta;
}

// Si falta algún día de la última semana (por ejemplo, porque falló una ejecución), se rellena con el
// histórico oficial del Ministerio: EstacionesTerrestresHist/{dd-mm-aaaa}
async function rellenarHuecos(hoy) {
  const cuenta = await fechasEnHistorial();
  const conDatos = Object.keys(cuenta).filter((f) => cuenta[f] >= 100).sort();
  if (!conDatos.length) return;
  const primera = conDatos[0];
  for (let k = 7; k >= 1; k--) {
    const f = new Date(Date.parse(hoy + "T12:00:00Z") - k * 864e5).toISOString().slice(0, 10);
    if (f < primera || (cuenta[f] || 0) >= 100) continue;
    const [a, m, d] = f.split("-");
    const errores = [];
    for (const fuente of fuentes(`EstacionesTerrestresHist/${d}-${m}-${a}`)) {
      try {
        const lista = (await pedirJSON(fuente, 120_000)).ListaEESSPrecio || [];
        const conGLP = lista.filter((e) => aNumero(e[CAMPO_GLP]) > 0);
        if (conGLP.length < 100) throw new Error(`solo ${conGLP.length} con GLP`);
        const n = await guardarEnHistorial(conGLP, f, true);
        console.log(`Historial: rellenado el ${f} con el histórico del Ministerio (${n} gasolineras, vía ${fuente.nombre}).`);
        errores.length = 0;
        break;
      } catch (e) {
        errores.push(`${fuente.nombre}: ${motivo(e)}`);
      }
    }
    if (errores.length) console.warn(`Historial: no se pudo rellenar el ${f}: ${errores.join("; ")}`);
  }
}

// Plan B: el Ministerio no responde. Se reutiliza la última copia publicada (la web avisa sola si tiene
// más de 24 h) y no se toca el historial, para no apuntar como de hoy un precio que no es de hoy.
async function usarCopiaPublicada(motivo) {
  const res = await fetch(COPIA_PUBLICADA, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Tampoco se pudo leer la copia publicada: HTTP ${res.status}`);
  const copia = await res.json();
  if (!Array.isArray(copia.filas) || copia.filas.length < 100) throw new Error("La copia publicada está incompleta");
  await mkdir(DIR_DATOS, { recursive: true });
  await writeFile(path.join(DIR_DATOS, "precios.json"), JSON.stringify({ ...copia, cambios: [] }));
  console.log(`::warning::El Ministerio no responde (${motivo}). Se vuelve a publicar la copia del ${copia.Fecha}.`);
  await resumenAction(`⚠️ El Ministerio no responde por ninguna vía. Se vuelve a publicar la copia del **${copia.Fecha}**.`);
}

// Línea en el resumen de la ejecución de GitHub Actions (se ve sin abrir el registro)
async function resumenAction(texto) {
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, texto + "\n");
}

async function main() {
  let datos;
  if (process.argv[2]) datos = JSON.parse(await readFile(process.argv[2], "utf8"));
  else {
    try { datos = await descargar(); }
    catch (e) { return usarCopiaPublicada(motivo(e)); }
  }
  const todas = datos.ListaEESSPrecio;

  const conGLP = todas
    .filter((e) => aNumero(e[CAMPO_GLP]) > 0)
    .map((e) => Object.fromEntries(CAMPOS.map((c) => [c, (e[c] ?? "").toString().trim()])));

  const hoy = hoyMadrid();
  if (!process.argv[2]) await rellenarHuecos(hoy);
  const n = await guardarEnHistorial(conGLP, hoy);

  const ayer = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date(Date.now() - 864e5));
  const salida = {
    Fecha: datos.Fecha,
    generado: new Date().toISOString(),
    medias: {
      glp: media(todas, CAMPO_GLP),
      gasoleoA: media(todas, "Precio Gasoleo A"),
      gasolina95: media(todas, "Precio Gasolina 95 E5"),
    },
    mediaGlpAyer: await mediaHistorial(ayer),
    totalEstaciones: todas.length,
    cambios: await cambiosDesdeAyer(conGLP, hoy),
    campos: CAMPOS,
    filas: conGLP.map((e) => CAMPOS.map((c) => e[c])),
  };

  await mkdir(DIR_DATOS, { recursive: true });
  await writeFile(path.join(DIR_DATOS, "precios.json"), JSON.stringify(salida));
  console.log(`OK: ${conGLP.length} gasolineras con GLP (de ${todas.length}); historial de ${n}. Fuente: ${origen || "fichero local"}. Medias:`, salida.medias);
  await resumenAction(`✅ Precios del ${datos.Fecha} descargados vía **${origen || "fichero local"}** (${conGLP.length} gasolineras con GLP).`);
}

main().catch((e) => {
  console.error("Error actualizando datos:", e);
  process.exit(1);
});
