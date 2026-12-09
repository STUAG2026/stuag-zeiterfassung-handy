// JSON genau wie Pythons json.dumps(…, ensure_ascii=False[, sort_keys=True][, separators]).
// Wichtig für Prüfsummen und Signaturen, die das Büro-Programm nachrechnet: Journal-Feld „daten“
// (Standard-Trennzeichen „, “ und „: “, Schlüssel sortiert) und Paketkopf (kompakt, sortiert).
// Erlaubt sind nur null, true/false, ganze Zahlen, Texte, Listen und Objekte.

function _text(s) {
  // JSON.stringify maskiert dieselben Zeichen wie Python (\" \\ \n \r \t \b \f, sonst \u00xx)
  return JSON.stringify(String(s).replace(/[\uD800-\uDFFF]/g, (z, i, ganz) => {
    const c = z.charCodeAt(0);
    const n = ganz.charCodeAt(i + 1);
    const v = ganz.charCodeAt(i - 1);
    if (c <= 0xdbff && n >= 0xdc00 && n <= 0xdfff) return z;
    if (c >= 0xdc00 && v >= 0xd800 && v <= 0xdbff) return z;
    return "�"; // einzelne Ersatzzeichen sind in UTF-8 nicht darstellbar
  }));
}

export function dumps(wert, { sortieren = true, kompakt = false } = {}) {
  const komma = kompakt ? "," : ", ";
  const doppel = kompakt ? ":" : ": ";
  const aus = (w) => {
    if (w === null || w === undefined) return "null";
    if (w === true) return "true";
    if (w === false) return "false";
    if (typeof w === "number") {
      if (!Number.isInteger(w)) throw new Error("Nur ganze Zahlen erlaubt.");
      return String(w);
    }
    if (typeof w === "string") return _text(w);
    if (Array.isArray(w)) return "[" + w.map(aus).join(komma) + "]";
    if (typeof w === "object") {
      let schluessel = Object.keys(w).filter((k) => w[k] !== undefined);
      if (sortieren) schluessel = schluessel.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      return "{" + schluessel.map((k) => _text(k) + doppel + aus(w[k])).join(komma) + "}";
    }
    throw new Error("Unbekannter Wert für JSON.");
  };
  return aus(wert);
}

export function bereinigen(text) {
  return String(text ?? "").replace(/[\uD800-\uDFFF]/g, (z, i, ganz) => {
    const c = z.charCodeAt(0);
    const n = ganz.charCodeAt(i + 1);
    const v = ganz.charCodeAt(i - 1);
    if (c <= 0xdbff && n >= 0xdc00 && n <= 0xdfff) return z;
    if (c >= 0xdc00 && v >= 0xd800 && v <= 0xdbff) return z;
    return "�";
  });
}
