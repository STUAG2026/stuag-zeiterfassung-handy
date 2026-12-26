// Zeit wie kern/zeit.py: Wiener Ortszeit (Sommer-/Winterzeit), ISO 8601 mit festem Versatz
// („2026-12-01T08:00:00+01:00“), Dauern in ganzen Minuten über UTC.

export const ZONE = "Europe/Vienna";
let _uhr = null;

/** Nur für Tests: feste oder verschobene Uhr (Funktion, die Millisekunden liefert). */
export function uhrSetzen(funktion) { _uhr = funktion; }

export function jetzt() { return new Date(_uhr ? _uhr() : Date.now()); }

const _fmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: ZONE, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
});

function _teile(d) {
  const t = {};
  for (const p of _fmt.formatToParts(d)) t[p.type] = p.value;
  return {
    j: Number(t.year), mo: Number(t.month), t: Number(t.day),
    h: Number(t.hour) % 24, mi: Number(t.minute), s: Number(t.second),
  };
}

/** Versatz der Wiener Ortszeit zu UTC in Minuten (60 bzw. 120). */
export function versatz(d) {
  const ms = Math.floor(d.getTime() / 1000) * 1000;
  const p = _teile(new Date(ms));
  return Math.round((Date.UTC(p.j, p.mo - 1, p.t, p.h, p.mi, p.s) - ms) / 60000);
}

const zwei = (n) => String(n).padStart(2, "0");

export function iso(d) {
  if (!d) return null;
  const v = versatz(d);
  const p = _teile(d);
  const vz = v < 0 ? "-" : "+";
  return `${p.j}-${zwei(p.mo)}-${zwei(p.t)}T${zwei(p.h)}:${zwei(p.mi)}:${zwei(p.s)}`
    + `${vz}${zwei(Math.floor(Math.abs(v) / 60))}:${zwei(Math.abs(v) % 60)}`;
}

export function utcIso(d = jetzt()) {
  const x = new Date(Math.floor(d.getTime() / 1000) * 1000);
  return x.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export function ausIso(text) {
  if (!text) return null;
  const d = new Date(text);
  if (Number.isNaN(d.getTime())) throw new Error(`Ungültige Zeitangabe: ${text}`);
  return d;
}

export function aufMinute(d) { return new Date(Math.floor(d.getTime() / 60000) * 60000); }

/** Ganze Minuten zwischen zwei Zeitpunkten (abgerundet wie in Python). */
export function minuten(beginn, ende) { return Math.floor((ende.getTime() - beginn.getTime()) / 60000); }

/** Kalendertag in Wiener Ortszeit (JJJJ-MM-TT). */
export function tag(d) {
  const p = _teile(d);
  return `${p.j}-${zwei(p.mo)}-${zwei(p.t)}`;
}

export function heute() { return tag(jetzt()); }

export function tagPlus(tagIso, tage) {
  const [j, m, t] = tagIso.split("-").map(Number);
  const d = new Date(Date.UTC(j, m - 1, t + tage));
  return `${d.getUTCFullYear()}-${zwei(d.getUTCMonth() + 1)}-${zwei(d.getUTCDate())}`;
}

export class UngueltigeUhrzeit extends Error {}

/** Datum + Uhrzeit (HH:MM) in Wiener Ortszeit; bei der Herbst-Umstellung die erste Stunde.
 *  Eine Uhrzeit, die es wegen der Frühjahrsumstellung nicht gibt, wird abgewiesen. */
export function lokal(tagIso, uhrzeit) { return lokalAlle(tagIso, uhrzeit)[0]; }

/** 1.4.21 (Fable Handy D2): wie lokal, aber für eine schon gespeicherte Zeit („bisher“, ISO): Gibt
 *  es die Uhrzeit wegen der Herbst-Umstellung zweimal, bleibt die gespeicherte bzw. dieselbe
 *  Stunde; „nach“ (Zeitpunkt): die Zeit liegt, wenn möglich, danach. */
export function lokalAendern(tagIso, uhrzeit, bisher = "", nach = null) {
  const alle = lokalAlle(tagIso, uhrzeit);
  const spaeter = nach ? alle.filter((d) => d > nach) : alle;
  const liste = spaeter.length ? spaeter : alle;
  const alt = bisher ? ausIso(bisher) : null;
  return (alt && liste.find((d) => versatz(d) === versatz(alt))) || liste[0];
}

/** Alle Zeitpunkte dieser Anzeige, der frühere zuerst (nur bei der Herbst-Umstellung zwei). */
function lokalAlle(tagIso, uhrzeit) {
  // 1.4.19 (Fable Handy D3): leeres oder ungültiges Datum mit deutscher Meldung
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(tagIso || ""))) throw new UngueltigeUhrzeit("Bitte den Tag angeben.");
  if (!/^\d{1,2}:\d{2}$/.test(String(uhrzeit || ""))) throw new UngueltigeUhrzeit("Bitte die Uhrzeit angeben.");
  const [j, m, t] = tagIso.split("-").map(Number);
  const [h, mi] = uhrzeit.split(":").map(Number);
  const alle = [120, 60].map((v) => [v, new Date(Date.UTC(j, m - 1, t, h, mi) - v * 60000)])
    .filter(([v, d]) => versatz(d) === v).map(([, d]) => d);
  if (alle.length) return alle;
  throw new UngueltigeUhrzeit(`${zwei(h)}:${zwei(mi)} Uhr gibt es am ${datumText(tagIso)} wegen der Zeitumstellung nicht.`);
}

// --- Darstellung ----------------------------------------------------------------------------------

export const WOCHENTAGE = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
export const MONATE = ["Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli", "August",
  "September", "Oktober", "November", "Dezember"];

export function datumText(x) {
  if (!x) return "";
  const t = typeof x === "string" ? x.slice(0, 10) : tag(x);
  const [j, m, d] = t.split("-");
  return `${d}.${m}.${j}`;
}

export function wochentag(tagIso) {
  const [j, m, t] = tagIso.split("-").map(Number);
  return WOCHENTAGE[new Date(Date.UTC(j, m - 1, t)).getUTCDay()];
}

export function uhrzeitText(d, sekunden = false) {
  if (!d) return "";
  const p = _teile(d);
  return `${zwei(p.h)}:${zwei(p.mi)}` + (sekunden ? `:${zwei(p.s)}` : "");
}

export function zeitpunktText(d) { return d ? `${datumText(d)} ${uhrzeitText(d)}` : ""; }

/** 1.4.24: Vermerke tragen die Zeit in UTC (2027-01-11T15:00:01+00:00) – lesbar in Ortszeit anzeigen. */
export function vermerkText(text) {
  return String(text || "").replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\+00:00|Z)/g, (t) => {
    try { return `${zeitpunktText(ausIso(t))}:`; } catch { return t; } // unmögliche Zeit: stehen lassen
  });
}

export function dauerText(m) {
  if (m === null || m === undefined) return "";
  const vz = m < 0 ? "-" : "";
  const a = Math.abs(Math.trunc(m));
  return `${vz}${Math.floor(a / 60)}:${zwei(a % 60)}`;
}

export function stoppuhrText(sekunden) {
  const s = Math.max(0, Math.floor(sekunden));
  return `${Math.floor(s / 3600)}:${zwei(Math.floor((s % 3600) / 60))}:${zwei(s % 60)}`;
}

/** „8“, „8:30“, „830“, „8.30“ → „08:30“ (wie zeit.uhrzeit_lesen). */
export function uhrzeitLesen(text) {
  const t = String(text || "").trim().replace(/[.,]/g, ":");
  let m = /^(\d{1,2}):(\d{2})$/.exec(t) || /^(\d{1,2})(\d{2})$/.exec(t) || /^(\d{1,2})()$/.exec(t);
  if (!m) throw new Error(`„${text}“ ist keine Uhrzeit (HH:MM).`);
  const h = Number(m[1]);
  const mi = Number(m[2] || 0);
  if (h > 23 || mi > 59) throw new Error(`„${text}“ ist keine gültige Uhrzeit.`);
  return `${zwei(h)}:${zwei(mi)}`;
}

/** Dateiname wie im Büro-Programm: JJJJMMTT_HHMMSS (Ortszeit). */
export function stempel(d = jetzt()) {
  const p = _teile(d);
  return `${p.j}${zwei(p.mo)}${zwei(p.t)}_${zwei(p.h)}${zwei(p.mi)}${zwei(p.s)}`;
}
