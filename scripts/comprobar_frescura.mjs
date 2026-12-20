// Último paso de la Action: si los precios publicados tienen más de 24 h, la ejecución termina en error
// para que GitHub avise por correo. La web ya se ha publicado antes (con la copia anterior y el aviso
// de precios desactualizados), así que este fallo no deja la web sin datos.
import { readFile, appendFile } from "node:fs/promises";
import { horasDesde, HORAS_DATOS_VIEJOS } from "./fecha.mjs";

const { Fecha } = JSON.parse(await readFile("public/data/precios.json", "utf8"));
const horas = horasDesde(Fecha);
const resumen = (t) => process.env.GITHUB_STEP_SUMMARY ? appendFile(process.env.GITHUB_STEP_SUMMARY, t + "\n") : null;

if (horas > HORAS_DATOS_VIEJOS) {
  const dias = Math.floor(horas / 24);
  const msg = `Los precios publicados son del ${Fecha} (hace ${dias} ${dias === 1 ? "día" : "días"}): no se han podido descargar del Ministerio por ninguna vía. `
    + "Revisa el registro del paso «Descargar precios y generar JSON», los secretos WORKER_DATOS_URL y WORKER_DATOS_CLAVE, "
    + "y si el ordenador de casa sigue subiendo la copia (scripts/subir_desde_casa.mjs).";
  console.log(`::error::${msg}`);
  await resumen(`❌ ${msg}`);
  process.exit(1);
}
console.log(`Precios del ${Fecha}: hace ${horas.toFixed(1)} h. Correcto.`);
