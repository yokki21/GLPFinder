// Respaldo para cuando el Ministerio no responde a GitHub ni al Worker de Cloudflare: un ordenador de casa
// (donde la web del Ministerio sí carga) descarga los precios y los sube a la release "datos-casa" del
// repositorio como ministerio.json.gz. scripts/actualizar_datos.mjs la usa si tiene menos de 6 horas.
// Se sustituye siempre el mismo fichero, así que no hace crecer el repositorio.
//
// Requisitos: Node.js 18 o posterior, y un token de GitHub en la variable de entorno GLP_GITHUB_TOKEN:
//   GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token
//   Repository access: solo yokki21/GLPFinder · Permissions → Contents: Read and write
// Uso:      node scripts/subir_desde_casa.mjs
// Prueba:   node scripts/subir_desde_casa.mjs --prueba   (descarga y comprueba, pero no sube nada)
// Programarlo cada 2 horas: ver docs/DESCARGA_PRECIOS.md

import { gzipSync } from "node:zlib";

const REPO = process.env.GLP_REPO || "yokki21/GLPFinder";
const TAG = "datos-casa";
const FICHERO = "ministerio.json.gz";
const API = (process.env.GLP_GITHUB_API || "https://api.github.com").replace(/\/+$/, "");
const SERVIDORES = (process.env.GLP_MINISTERIO || [
  "https://energia.serviciosmin.gob.es/ServiciosRestCarburantes/PreciosCarburantes/",
  "https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/",
].join(",")).split(",");
const prueba = process.argv.includes("--prueba");
const token = (process.env.GLP_GITHUB_TOKEN || "").trim();

const hora = () => new Date().toLocaleString("es-ES");
const motivo = (e) => (e?.cause ? `${e.message} (${e.cause.code || e.cause.message})` : String(e?.message || e));

async function descargar() {
  const errores = [];
  for (const base of SERVIDORES) {
    try {
      const res = await fetch(`${base}EstacionesTerrestres/`, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const texto = await res.text();
      const datos = JSON.parse(texto);
      if (!Array.isArray(datos.ListaEESSPrecio) || datos.ListaEESSPrecio.length < 1000) throw new Error("respuesta incompleta");
      return { texto, datos };
    } catch (e) {
      errores.push(`${new URL(base).host}: ${motivo(e)}`);
    }
  }
  throw new Error(`El Ministerio no responde: ${errores.join("; ")}`);
}

async function github(ruta, opciones = {}) {
  const res = await fetch(ruta.startsWith("http") ? ruta : `${API}${ruta}`, {
    ...opciones,
    headers: {
      Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "glpfinder-subir-desde-casa", ...opciones.headers,
    },
    signal: AbortSignal.timeout(120_000),
  });
  if (res.status === 404 && opciones.permitir404) return null;
  if (!res.ok) throw new Error(`GitHub ${opciones.method || "GET"} ${ruta.split("?")[0]}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? {} : res.json();
}

async function main() {
  if (!token && !prueba) throw new Error("Falta la variable de entorno GLP_GITHUB_TOKEN (ver el comentario al principio del script).");

  const { texto, datos } = await descargar();
  const gz = gzipSync(texto);
  console.log(`${hora()} · Precios del ${datos.Fecha}: ${datos.ListaEESSPrecio.length} gasolineras (${(gz.length / 1e6).toFixed(1)} MB comprimido).`);
  if (prueba) return console.log("Modo prueba: no se sube nada.");

  let release = await github(`/repos/${REPO}/releases/tags/${TAG}`, { permitir404: true });
  if (!release) {
    release = await github(`/repos/${REPO}/releases`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tag_name: TAG, name: "Datos subidos desde casa", prerelease: true, make_latest: "false",
        body: "Copia automática de los precios del Ministerio subida por scripts/subir_desde_casa.mjs. No borrar.",
      }),
    });
    console.log("Creada la release datos-casa.");
  }
  for (const a of release.assets || []) {
    if (a.name === FICHERO) await github(`/repos/${REPO}/releases/assets/${a.id}`, { method: "DELETE" });
  }
  const subida = release.upload_url.replace(/\{.*\}$/, "") + `?name=${FICHERO}`;
  await github(subida, { method: "POST", headers: { "Content-Type": "application/gzip" }, body: gz });
  console.log(`${hora()} · Subido a https://github.com/${REPO}/releases/download/${TAG}/${FICHERO}`);
}

main().catch((e) => {
  console.error(`${hora()} · Error: ${motivo(e)}`);
  process.exit(1);
});
