// Avisa a Bing (y a los demás buscadores de IndexNow, como Yandex o Seznam) de las páginas de la web
// para que las rastreen antes. Se ejecuta una vez al día desde la Action; si falla, no pasa nada.
// La clave es pública por diseño: el fichero public/<clave>.txt demuestra que el dominio es nuestro.
import { readFile } from "node:fs/promises";

const CLAVE = "8e14989c4370a68ca7d17ff010ae70ab";
const HOST = "glpfinder.es";

const sitemap = await readFile("public/sitemap.xml", "utf8");
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => u.startsWith(`https://${HOST}/`));
if (!urls.length) { console.log("IndexNow: el sitemap no tiene URLs de glpfinder.es"); process.exit(0); }

try {
  const res = await fetch("https://api.indexnow.org/indexnow", {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ host: HOST, key: CLAVE, keyLocation: `https://${HOST}/${CLAVE}.txt`, urlList: urls.slice(0, 10000) }),
    signal: AbortSignal.timeout(30_000),
  });
  console.log(`IndexNow: ${urls.length} URLs enviadas, respuesta HTTP ${res.status}`);
} catch (e) {
  console.log(`IndexNow: no se pudo avisar (${e.message})`);
}
