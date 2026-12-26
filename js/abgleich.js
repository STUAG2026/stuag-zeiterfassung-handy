// Abgleich Handy ↔ Büro wie am Homeoffice-PC (module/austausch/abgleich.py):
// Handy → Büro (Art „buchungen“): alle noch nicht bestätigten eigenen Journal-Ereignisse.
// Büro → Handy (Art „antwort“): Quittung, Büro-Ereignisse zu Buchungen dieses Mitarbeiters,
// Stammdaten (wenn geändert), verrechnete und endgültig gelöschte Buchungen, Abweisungen.

import * as journal from "./journal.js";
import * as paket from "./paket.js";
import * as zeit from "./zeit.js";
import { VERSION } from "./version.js";
import { protokoll } from "./dienst.js";
import * as stamm from "./stamm.js";

export const AUFBEWAHRUNG_TAGE = 70; // bestätigte Einträge so lange am Handy behalten
export const SPIEGEL_MONATE = 2; // wie abgleich.SPIEGEL_MONATE_HANDY im Büro

/** Paket mit allen unbestätigten Ereignissen – null, wenn nichts Neues zu melden ist. */
export async function buchungspaketErstellen(z, ident, weg = "automatik") {
  const bestaetigt = z.bestaetigt_lfd || 0;
  const liste = z.journal.filter((e) => e.lfd_nr > bestaetigt).sort((a, b) => a.lfd_nr - b.lfd_nr);
  const platzhalter = (z.platzhalter || []).filter((p) => p.lfd_nr > bestaetigt)
    .map((p) => ({ lfd_nr: p.lfd_nr, hash: p.hash, vorher_hash: p.vorher_hash }));
  const rueck = z.buero_kette || 0;
  const stammHash = z.stamm_hash || "";
  // 1.4.5 (Anwender 10.12.2026): Bestätigung der Mitarbeiterinformation ans Büro melden; eine neue
  // Bestätigung löst ein Paket aus, auch ohne neue Buchung
  const ib = z.info_bestaetigt;
  const info = ib && ib.version && ib.zeit ? [{ version: String(ib.version), zeit: String(ib.zeit) }] : [];
  // 1.4.5: Stand der Spiegelung (Buchungen anderer Geräte); „B“ = noch fremde, nicht gespiegelte
  const spiegelHash = Object.values(z.buchungen).some((b) => fremdOhneEigenes(z, b)) ? "B" : (z.spiegel_hash || "");
  const neuGemeldet = `${rueck}:${stammHash}:${info.length ? `${info[0].version}@${info[0].zeit}` : ""}:${spiegelHash}`;
  if (!liste.length && !platzhalter.length && weg === "automatik" && z.rueck_gemeldet === neuGemeldet) return null;
  const inhalt = {
    ereignisse: liste.map(journal.alsDict),
    bestaetigt_vorher: bestaetigt,
    platzhalter,
    rueck_verarbeitet: rueck,
    stammdaten_hash: stammHash,
    zeitraum: null,
    info_bestaetigungen: info,
    spiegel_hash: spiegelHash,
    status: {
      uhrzeit_utc: zeit.utcIso(),
      uhr_abweichung_s: null,
      programmversion: `Handy ${VERSION}`,
      // 1.4.24: ohne z.letzter_fehler – kommt dieses Paket an, ist der Verbindungsfehler überholt
      // (das Büro zeigte sonst nach einem Funkloch weiter „Keine Verbindung“)
      letzter_fehler: [z.antwort_fehler, z.quittung_fehler].filter(Boolean).join("; ").slice(0, 1000),
    },
  };
  const { paket_id: paketId, text } = await paket.bauen(ident, "buchungen", inhalt);
  const von = liste.length ? liste[0].lfd_nr : 0;
  const bis = liste.length ? liste[liste.length - 1].lfd_nr : 0;
  const name = `${zeit.stempel()}_${paketId.slice(0, 8)}${paket.ENDUNG}`;
  // 1.4.21 (Fable Handy D9): „gemeldet“ gilt erst nach dem Senden (zugestelltVermerken) – wird die
  // App dazwischen beendet, geht die Rückmeldung mit dem nächsten Lauf hinaus
  z.versand = [{ id: paketId, name, von, bis, erstellt: zeit.utcIso(), zugestellt: "", fehler: "", weg, gemeldet: neuGemeldet },
    ...(z.versand || [])].slice(0, 30);
  return { name, text, von, bis, paket_id: paketId };
}

export function zugestelltVermerken(z, paketId, fehler = "") {
  const v = (z.versand || []).find((x) => x.id === paketId);
  if (!v) return;
  if (fehler) {
    v.fehler = fehler;
    z.rueck_gemeldet = ""; // Rückmeldung nicht angekommen → beim nächsten Lauf erneut
  } else {
    v.zugestellt = zeit.utcIso();
    if (v.gemeldet) z.rueck_gemeldet = v.gemeldet;
  }
}

const ZAHLEN = new Set(["lfd_nr", "version", "basis_version"]);

function formPruefen(e) {
  const soll = [...journal.HASH_FELDER, "hash"];
  if (!e || typeof e !== "object" || Object.keys(e).length !== soll.length || !soll.every((f) => f in e)) {
    throw new paket.PaketFehler("Ein Ereignis hat ein unbekanntes Format (Programmversionen prüfen).");
  }
  for (const f of soll) {
    const ok = ZAHLEN.has(f) ? Number.isInteger(e[f]) : typeof e[f] === "string";
    if (!ok) throw new paket.PaketFehler(`Ein Ereignis enthält ein ungültiges Feld „${f}“.`);
  }
  let d;
  try { d = JSON.parse(e.daten); } catch { throw new paket.PaketFehler(`Ereignis Nr. ${e.lfd_nr} enthält unlesbare Daten.`); }
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new paket.PaketFehler(`Ereignis Nr. ${e.lfd_nr} enthält unlesbare Daten.`);
  return d;
}

/** Antwort des Büros übernehmen (alles oder nichts: arbeitet auf dem übergebenen Stand). */
export async function antwortVerarbeiten(z, ident, text) {
  const { kopf, inhalt } = await paket.oeffnen(ident, text);
  if (kopf.art !== "antwort") throw new paket.PaketFehler("Unerwartetes Paket (keine Antwort des Büros).");
  const bericht = { quittung: null, ereignisse: 0, stammdaten: false, fehler: [], abgelehnt: [], aelter: false, geloescht: 0 };
  const nr = Number.isInteger(inhalt.nr) ? inhalt.nr : 0;
  const aktuell = nr > (z.antwort_nr || 0);
  bericht.aelter = !aktuell;
  if (aktuell) z.antwort_nr = nr;
  const q = inhalt.quittung;
  if (q && typeof q === "object") {
    const bis = Number.isInteger(q.bis_lfd) ? q.bis_lfd : 0;
    let eigen = bis > 0 ? z.journal.find((e) => e.lfd_nr === bis) : null;
    if (!eigen && bis > 0) eigen = (z.platzhalter || []).find((p) => p.lfd_nr === bis) || null;
    if (bis > 0 && (!eigen || eigen.hash !== q.bis_hash)) {
      const t = `Das Büro bestätigt Einträge bis Nr. ${bis}, die an diesem Handy nicht so vorhanden sind. Bitte das Büro verständigen (Handy neu einrichten).`;
      z.quittung_fehler = t;
      bericht.fehler.push(t);
      protokoll(z, "antwort", "fehler", t);
    } else {
      const bisher = z.bestaetigt_lfd || 0;
      let neu;
      if (aktuell && bis < bisher) {
        neu = bis;
        protokoll(z, "antwort", "hinweis", `Das Büro bestätigt nur noch bis Nr. ${bis} (bisher ${bisher}) – die Einträge danach werden erneut gesendet.`);
      } else {
        neu = Math.max(bisher, bis);
      }
      z.bestaetigt_lfd = neu;
      z.quittung_fehler = "";
      bericht.quittung = neu;
    }
    if (aktuell) {
      z.bestaetigt_am = String(q.zeit || "");
      z.konflikte_offen = Number(q.konflikte_offen || 0) || 0;
      // 1.4.18 (Praxistest Teil 4 C1): Nummern mit offenem Konflikt (ab Büro 1.4.17)
      z.konflikt_nr = Array.isArray(q.konflikt_nr) ? q.konflikt_nr.filter((n) => Number.isInteger(n)) : [];
    }
  }
  const ereignisse = inhalt.ereignisse || [];
  if (!Array.isArray(ereignisse)) throw new paket.PaketFehler("Die Antwort hat ein unbekanntes Format.");
  const gelesen = ereignisse.map((e) => [e, formPruefen(e)]).sort((a, b) => a[0].lfd_nr - b[0].lfd_nr);
  z.buero_ereignisse = z.buero_ereignisse || {};
  for (const [e, d] of gelesen) {
    if (e.installation_id !== ident.buero_id || e.mitarbeiter_id !== z.mitarbeiter_id) continue;
    if ((await journal.hashBerechnen(e)) !== e.hash) throw new paket.PaketFehler("Ein Büro-Ereignis wurde verändert.");
    const belegt = z.buero_ereignisse[e.lfd_nr];
    if (belegt === e.id) continue;
    if (belegt) {
      const t = `Büro-Änderung Nr. ${e.lfd_nr} nicht übernommen: die Nummer ist hier schon mit einer anderen Büro-Änderung belegt. Bitte das Büro verständigen.`;
      bericht.fehler.push(t);
      protokoll(z, "antwort", "fehler", t);
      continue;
    }
    const b = z.buchungen[e.buchung_id];
    const fassung = d.neu || d.stand;
    if ((b && b.mitarbeiter_id !== z.mitarbeiter_id)
        || (fassung && typeof fassung === "object" && (fassung.mitarbeiter_id ?? z.mitarbeiter_id) !== z.mitarbeiter_id)) {
      throw new paket.PaketFehler("Die Antwort enthält Buchungen eines anderen Mitarbeiters.");
    }
    z.buero_ereignisse[e.lfd_nr] = e.id;
    z.buero_kette = Math.max(z.buero_kette || 0, e.lfd_nr);
    // verworfen; 1.4.5: Buchungen anderer Geräte kommen mit der Spiegelung (Prüfbericht C1)
    const herkunft = d.zusatz && typeof d.zusatz === "object" && "herkunft" in d.zusatz ? d.zusatz.herkunft : e.installation_id;
    const fremd = !b && d.stand && ![z.installation_id, ident.buero_id, ""].includes(herkunft);
    if ((!b && d.felder) || (b && d.neu) || (b && b.gespiegelt_von) || fremd || (z.geloescht || []).includes(e.buchung_id)) continue;
    try {
      journal.anwenden(z, e, true);
    } catch (f) {
      throw new paket.PaketFehler(`Büro-Ereignis nicht anwendbar: ${f.message}`);
    }
    bericht.ereignisse += 1;
  }
  // im Büro endgültig gelöschte Buchungen hier ebenso löschen (Journal bleibt für die Kette)
  if (Array.isArray(inhalt.geloescht)) {
    z.geloescht = z.geloescht || [];
    for (const id of inhalt.geloescht) {
      if (typeof id === "string" && z.buchungen[id] && z.buchungen[id].mitarbeiter_id === z.mitarbeiter_id) {
        delete z.buchungen[id];
        if (!z.geloescht.includes(id)) z.geloescht.push(id);
        bericht.geloescht += 1;
      }
    }
    if (bericht.geloescht) protokoll(z, "aufbewahrung", "hinweis", `Vom Büro endgültig gelöscht: ${bericht.geloescht} Buchung${bericht.geloescht === 1 ? "" : "en"}`);
  }
  const st = inhalt.stammdaten;
  if (aktuell && st && typeof st === "object" && st.daten && typeof st.daten === "object") {
    z.stamm = { daten: st.daten, hash: String(st.hash || "") };
    z.stamm_hash = String(st.hash || "");
    z.antwort_fehler = "";
    bericht.stammdaten = true;
  }
  if (aktuell && inhalt.spiegel && typeof inhalt.spiegel === "object") {
    const [neu, ausgelassen, unbekannt] = spiegelEinspielen(z, inhalt.spiegel);
    // 1.4.6 (Prüfbericht 1.4.5 D4): wegen unbekannter Angaben übersprungen → „U“, Büro liefert neu
    z.spiegel_hash = unbekannt ? "U" : String(inhalt.spiegel.hash || "").slice(0, 64);
    bericht.gespiegelt = neu;
    if (ausgelassen) {
      const teile = [];
      if (ausgelassen - unbekannt) teile.push(`${ausgelassen - unbekannt} hier vorhanden, gelöscht oder nicht lesbar`);
      if (unbekannt) teile.push(`${unbekannt} mit hier unbekannten Angaben – kommt mit der nächsten Übermittlung erneut`);
      protokoll(z, "antwort", "hinweis", `Spiegelung: ${ausgelassen} Buchung${ausgelassen === 1 ? "" : "en"} anderer Geräte nicht übernommen (${teile.join("; ")}).`);
    }
  }
  if (aktuell && Array.isArray(inhalt.verrechnet)) z.verrechnet = inhalt.verrechnet.filter((x) => typeof x === "string");
  // 1.4.3 (B1): weitere Geräte desselben Mitarbeiters – deren Buchungen kennt die App nicht
  if (aktuell) z.weitere_geraete = Array.isArray(inhalt.weitere_geraete) ? inhalt.weitere_geraete.map(String) : [];
  if (aktuell) z.antwort_fehler = ""; // 1.4.21 (Fable Handy D5): ein früherer Fehler ist überholt
  const abgelehnt = Array.isArray(inhalt.abgelehnt) ? inhalt.abgelehnt.map(String) : [];
  if (abgelehnt.length) {
    z.letzte_ablehnung = `${zeit.utcIso()} ${abgelehnt.join("; ")}`;
    // 1.4.19 (Fable 1.4.19 C1): Hinweis nur, bis das Büro diesen Stand bestätigt hat
    z.ablehnung_bis = z.kette.lfd;
    bericht.abgelehnt = abgelehnt;
    protokoll(z, "antwort", "fehler", `Das Büro hat ein Paket abgewiesen: ${abgelehnt.join("; ")}`);
  }
  protokoll(z, "antwort", "ok", `Antwort des Büros übernommen: bestätigt bis Nr. ${bericht.quittung}, ${bericht.ereignisse} Büro-Änderungen`
    + (bericht.stammdaten ? ", Stammdaten aktualisiert" : "") + (aktuell ? "" : " (ältere Antwort)"));
  aufraeumen(z);
  return bericht;
}

// --- 1.4.5: Buchungen anderer Geräte spiegeln (wie module/austausch/abgleich.py) ----------------
const SPIEGEL_SCHLUESSEL = [...journal.FELDER, "id", "version", "erfassungsart", "geraet"].sort();

/** "" = in Ordnung, "form" = nie annehmbar, "verweis" = Projekt, Tätigkeit usw. hier noch
 * unbekannt (kommt mit den nächsten Stammdaten) – wie _spiegel_zeile_pruefen am PC. */
function spiegelZeilePruefen(z, x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return "form";
  // 1.4.6: weitere Schlüssel späterer Fassungen werden nicht übernommen, weisen aber nicht ab
  if (SPIEGEL_SCHLUESSEL.some((s) => !Object.prototype.hasOwnProperty.call(x, s))) return "form";
  if (x.mitarbeiter_id !== z.mitarbeiter_id || !["arbeit", "pause"].includes(x.typ)) return "form";
  if (typeof x.id !== "string" || !x.id || x.id.length > 36 || typeof x.geraet !== "string" || !x.geraet.trim()) return "form";
  if (!Number.isInteger(x.version) || !["stoppuhr", "nachtrag"].includes(x.erfassungsart)) return "form";
  if (x.storniert !== false || typeof x.verrechenbar !== "boolean" || typeof x.beschreibung !== "string") return "form";
  let b; let e;
  try { b = zeit.ausIso(x.beginn); e = zeit.ausIso(x.ende); } catch { return "form"; }
  if (!b || !e || Number.isNaN(b.getTime()) || Number.isNaN(e.getTime()) || !(b < e)) return "form";
  // Verweise, die die App nicht kennt (z. B. Projekt nicht zugewiesen): Zeile überspringen
  const prueft = [["projekt_id", stamm.projekt], ["bauabschnitt_id", stamm.bauabschnitt],
    ["taetigkeit_id", stamm.taetigkeit], ["programm_id", stamm.programm]];
  if (prueft.some(([f]) => x[f] !== null && typeof x[f] !== "string")) return "form";
  return prueft.every(([f, finde]) => x[f] === null || finde(z, x[f])) ? "" : "verweis";
}

function fremdOhneEigenes(z, b) {
  return !b.gespiegelt_von && b.mitarbeiter_id === z.mitarbeiter_id
    && ![z.installation_id, z.buero_id, ""].includes(b.herkunft_installation || "")
    && !(z.journal || []).some((e) => e.buchung_id === b.id);
}

/** Bisherige gespiegelte Buchungen durch die neue Spiegelung ersetzen; eigene bleiben. */
export function spiegelEinspielen(z, spiegel) {
  if (!Array.isArray(spiegel.buchungen)) throw new paket.PaketFehler("Die Spiegelung hat ein unbekanntes Format.");
  // auch früher per Büro-Stand angelegte Buchungen anderer Geräte ohne eigenes Ereignis (C2)
  for (const [id, b] of Object.entries(z.buchungen)) if (b.gespiegelt_von || fremdOhneEigenes(z, b)) delete z.buchungen[id];
  let neu = 0; let ausgelassen = 0; let unbekannt = 0;
  for (const x of spiegel.buchungen) {
    // 1.4.7 (Fable 1.4.6 D1): nur unbekannte Verweise lösen eine Nachlieferung („U“) aus
    const pruefung = spiegelZeilePruefen(z, x);
    if (pruefung) { ausgelassen += 1; if (pruefung === "verweis") unbekannt += 1; continue; }
    if (z.buchungen[x.id] || (z.geloescht || []).includes(x.id)) { ausgelassen += 1; continue; }
    const b = { id: x.id };
    for (const f of journal.FELDER) b[f] = x[f];
    b.minuten = zeit.minuten(zeit.ausIso(b.beginn), zeit.ausIso(b.ende));
    b.datum = zeit.tag(zeit.ausIso(b.beginn));
    b.version = x.version;
    b.erfassungsart = x.erfassungsart;
    b.herkunft_installation = "";
    b.geaendert_installation = "";
    b.gespiegelt_von = x.geraet.trim().slice(0, 80);
    z.buchungen[x.id] = b;
    neu += 1;
  }
  return [neu, ausgelassen, unbekannt];
}

/** Beginn des Spiegelzeitraums: Monatsanfang vor SPIEGEL_MONATE (wie spiegel_erstellen im Büro). */
export function spiegelBeginn(heute) {
  const [j, m] = heute.slice(0, 7).split("-").map(Number);
  const n = j * 12 + (m - 1) - SPIEGEL_MONATE;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}-01`;
}

/** Bestätigte, ältere Einträge und alte Buchungen entfernen (Kette bleibt über Platzhalter). */
export function aufraeumen(z, heute = zeit.heute()) {
  const grenze = zeit.tagPlus(heute, -AUFBEWAHRUNG_TAGE);
  const spiegelAb = spiegelBeginn(heute);
  const bestaetigt = z.bestaetigt_lfd || 0;
  const behalten = [];
  z.platzhalter = z.platzhalter || [];
  for (const e of z.journal) {
    if (e.lfd_nr <= bestaetigt && e.erfasst.slice(0, 10) < grenze && e.lfd_nr !== z.kette.lfd) {
      z.platzhalter.push({ lfd_nr: e.lfd_nr, hash: e.hash, vorher_hash: e.vorher_hash });
    } else {
      behalten.push(e);
    }
  }
  z.journal = behalten;
  // Platzhalter braucht das Büro nur nach dem Zurückspielen einer älteren Sicherung
  if (z.platzhalter.length > 3000) z.platzhalter = z.platzhalter.slice(-3000);
  const offen = new Set(z.journal.filter((e) => e.lfd_nr > bestaetigt).map((e) => e.buchung_id));
  for (const [id, b] of Object.entries(z.buchungen)) {
    // 1.4.6 (Prüfbericht 1.4.5 D3): gespiegelte ersetzt die Spiegelung des Büros – nur im
    // Spiegelzeitraum stehen lassen (Prüfbericht 1.4.6 C1)
    if (b.datum && b.datum < grenze && !offen.has(id) && !(b.gespiegelt_von && b.datum >= spiegelAb)) delete z.buchungen[id];
  }
}

/** Tage (JJJJ-MM-TT) der Buchungen, die das Büro gerade klärt (1.4.21, Fable Handy D7). */
export function konfliktTage(z) {
  const nummern = new Set(z.konflikt_nr || []);
  const tage = new Set();
  for (const e of z.journal || []) {
    const b = nummern.has(e.lfd_nr) ? z.buchungen[e.buchung_id] : null;
    if (b && b.datum) tage.add(b.datum);
  }
  return [...tage].sort();
}

export function ereignisStatus(z) {
  const hoechste = z.kette.lfd;
  const bestaetigt = z.bestaetigt_lfd || 0;
  const zugestellt = (z.versand || []).filter((v) => v.zugestellt);
  const zugestelltBis = Math.max(0, ...zugestellt.map((v) => v.bis));
  const letzte = zugestellt.map((v) => v.zugestellt).sort().pop() || "";
  return {
    hoechste,
    bestaetigt,
    zugestellt_bis: zugestelltBis,
    lokal_ausstaendig: Math.max(0, hoechste - Math.max(bestaetigt, zugestelltBis)),
    zugestellt_unbestaetigt: Math.max(0, Math.min(zugestelltBis, hoechste) - bestaetigt),
    letzte_zustellung: letzte,
    bestaetigt_am: z.bestaetigt_am || "",
    konflikte_offen: z.konflikte_offen || 0,
  };
}
