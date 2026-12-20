// Antigüedad de los precios del Ministerio. Su campo "Fecha" ("20/12/2026 19:45:12") va en hora
// peninsular y sin zona horaria, así que se compara con la hora actual de Madrid.
// (bot/worker.js tiene una copia de horasDesde porque el Worker se despliega por separado.)

/** Horas a partir de las cuales los precios se consideran desactualizados. */
export const HORAS_DATOS_VIEJOS = 24;

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

/** Horas transcurridas desde una fecha del Ministerio ("dd/mm/aaaa hh:mm[:ss]"). Infinity si no se entiende. */
export function horasDesde(fecha, ahora = new Date()) {
  const m = String(fecha ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
  if (!m) return Infinity;
  const [d, mes, a, h, min] = m.slice(1).map(Number);
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(ahora).map((x) => [x.type, x.value]));
  const ahoraMadrid = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return (ahoraMadrid - Date.UTC(a, mes - 1, d, h, min)) / 36e5;
}

/** true si los precios tienen más de HORAS_DATOS_VIEJOS horas. */
export const datosViejos = (fecha, ahora) => horasDesde(fecha, ahora) > HORAS_DATOS_VIEJOS;

/** "20/12/2026 19:45:12" -> "20 de diciembre" */
export function diaMes(fecha) {
  const m = String(fecha ?? "").match(/^(\d{1,2})\/(\d{1,2})\//);
  return m ? `${+m[1]} de ${MESES[+m[2] - 1]}` : String(fecha ?? "");
}
