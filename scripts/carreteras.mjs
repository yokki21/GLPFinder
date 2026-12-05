// Detecta en qué carretera está una gasolinera a partir de su dirección del Ministerio
// ("AUTOVIA A-3 KM. 71,9", "CR N-400 176,9", "AUTOVIA DE VALENCIA km 186") y su punto kilométrico.
// Solo autovías y autopistas del Estado (A-, AP-) y nacionales (N-): son las que se buscan para viajar.

const NOMBRES = [
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(NORTE|BURGOS)\b/, "A-1"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(NORDESTE|ARAG[OÓ]N|BARCELONA)\b/, "A-2"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(ESTE|VALENCIA)\b/, "A-3"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(SUR|ANDALUC[IÍ]A)\b/, "A-4"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(SUROESTE|EXTREMADURA)\b/, "A-5"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?(NOROESTE|GALICIA)\b/, "A-6"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?MEDITERR[AÁ]NEO\b/, "A-7"],
  [/AUTOV[IÍ]A\s+(DEL?\s+)?CANT[AÁ]BRICO\b/, "A-8"],
  [/RUTA DE LA PLATA\b/, "A-66"],
];

// Descripción de los grandes ejes, para el texto de cada página
export const DESCRIPCION = {
  "A-1": "Autovía del Norte (Madrid–Burgos)",
  "A-2": "Autovía del Nordeste (Madrid–Zaragoza–Barcelona)",
  "A-3": "Autovía del Este (Madrid–Valencia)",
  "A-4": "Autovía del Sur (Madrid–Córdoba–Sevilla–Cádiz)",
  "A-5": "Autovía del Suroeste (Madrid–Badajoz)",
  "A-6": "Autovía del Noroeste (Madrid–A Coruña)",
  "A-7": "Autovía del Mediterráneo",
  "A-8": "Autovía del Cantábrico",
  "A-23": "Autovía Mudéjar (Sagunto–Teruel–Zaragoza–Huesca)",
  "A-31": "Autovía de Alicante (Atalaya del Cañavate–Alicante)",
  "A-30": "Autovía de Murcia (Albacete–Murcia–Cartagena)",
  "A-62": "Autovía de Castilla (Burgos–Valladolid–Salamanca–Portugal)",
  "A-66": "Autovía Ruta de la Plata (Gijón–Sevilla)",
  "AP-7": "Autopista del Mediterráneo",
};

const ROMANOS = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };

export function extraerCarretera(direccion) {
  const d = String(direccion || "").toUpperCase().replace(/\s+/g, " ").trim();
  if (!d) return null;
  let codigo = null, resto = d;
  const m = d.match(/(?:^|[^A-Z0-9])(AP|A|N)\s?-\s?(\d{1,3}|VI|IV|V|I{1,3})(?![0-9A-Z])/);
  // "CL A-3 PARCELA 5" es una calle de polígono, no la autovía
  const calle = m && /\b(CALLE|CL|C\/|AVDA|AVENIDA|PLAZA|PZA|PASEO|PARCELA|NAVE|MANZANA)\.?\s*$/.test(d.slice(0, m.index + 1));
  if (m && !calle) {
    // Las nacionales radiales se escriben a veces en romanos (N-IV): se mantienen así, como en las señales
    codigo = `${m[1]}-${m[2]}`;
    if (m[1] !== "N" && ROMANOS[m[2]]) codigo = `${m[1]}-${ROMANOS[m[2]]}`;
    // N-1 y N-I son la misma carretera: las radiales (1 a 6) se escriben siempre en romanos
    const ARABIGO_A_ROMANO = { 1: "I", 2: "II", 3: "III", 4: "IV", 5: "V", 6: "VI" };
    if (m[1] === "N" && ARABIGO_A_ROMANO[m[2]]) codigo = `N-${ARABIGO_A_ROMANO[m[2]]}`;
    resto = d.slice(m.index + m[0].length);
  } else if (!m) {
    for (const [re, c] of NOMBRES) if (re.test(d)) { codigo = c; break; }
  }
  if (!codigo) return null;
  const k = d.match(/(?:\bKM|\bP\.?\s?K)\.?\s*:?\s*(\d{1,4}(?:[.,]\d{1,3})?)/) || resto.match(/^[\s,]*(\d{1,4}(?:[.,]\d{1,3})?)(?![\d])/);
  let km = k ? parseFloat(k[1].replace(",", ".")) : null;
  if (!(km >= 0 && km < 1500)) km = null;
  return { codigo, km };
}

// Orden natural de carreteras: A-1, A-2 … A-10 …, AP-, N-
export function ordenCarretera(a, b) {
  const p = (c) => { const [t, n] = c.split("-"); return [{ A: 0, AP: 1, N: 2 }[t] ?? 3, ROMANOS[n] ?? parseInt(n, 10)]; };
  const [ta, na] = p(a), [tb, nb] = p(b);
  return ta - tb || na - nb;
}
