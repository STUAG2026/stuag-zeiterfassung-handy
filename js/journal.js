// Journal wie module/buchung/journal.py: unveränderliche Ereignisse, je Installation fortlaufend
// nummeriert und mit SHA-256 verkettet. Prüfsumme über die Liste der HASH_FELDER (kompaktes JSON).

import { sha256hex, neueId } from "./krypto.js";
import { bereinigen, dumps } from "./pyjson.js";
import * as zeit from "./zeit.js";

export const FELDER = ["mitarbeiter_id", "typ", "beginn", "ende", "projekt_id", "bauabschnitt_id",
  "taetigkeit_id", "programm_id", "beschreibung", "verrechenbar", "storniert"];
export const NEU_ARTEN = new Set(["stoppuhr", "nachtrag", "aufteilung"]);
export const HASH_FELDER = ["id", "installation_id", "lfd_nr", "buchung_id", "mitarbeiter_id",
  "version", "basis_version", "art", "daten", "benutzer", "rechner", "erfasst", "erfasst_lokal",
  "begruendung", "vorher_hash"];
export const ARTEN_TEXT = {
  stoppuhr: "Stoppuhr", nachtrag: "Nachtrag", aufteilung: "Aufteilung", korrektur: "Korrektur",
  zuordnung: "Zuordnung", storno: "Storno", admin: "Admin-Änderung", buero_stand: "Büro-Stand",
};

export async function hashBerechnen(e) {
  // json.dumps([…], ensure_ascii=False, separators=(",", ":")) – Liste aus Texten und Zahlen
  return sha256hex(dumps(HASH_FELDER.map((f) => e[f]), { kompakt: true }));
}

export function stand(b) {
  const s = {};
  for (const f of FELDER) s[f] = b[f] === undefined ? null : b[f];
  return s;
}

function _minutenUndDatum(b) {
  const beginn = zeit.ausIso(b.beginn);
  const ende = zeit.ausIso(b.ende);
  if (!beginn || !ende) throw new Error("Beginn und Ende sind erforderlich.");
  b.minuten = zeit.minuten(beginn, ende);
  b.datum = zeit.tag(beginn);
}

/** Wendet ein Ereignis auf die Buchungen an (wie journal.anwenden). */
export function anwenden(z, e, erzwingen = false) {
  const daten = JSON.parse(e.daten);
  let b = z.buchungen[e.buchung_id];
  if (daten.neu) {
    if (b && !erzwingen) throw new Error("Buchung existiert bereits.");
    if (!b) { b = { id: e.buchung_id }; z.buchungen[e.buchung_id] = b; }
    for (const f of FELDER) if (f in daten.neu) b[f] = daten.neu[f];
    b.storniert = Boolean(daten.neu.storniert);
    b.erfassungsart = e.art === "nachtrag" ? "nachtrag" : "stoppuhr";
    if (e.art === "aufteilung") b.erfassungsart = (daten.zusatz || {}).erfassungsart || "nachtrag";
    b.herkunft_installation = e.installation_id;
  } else if (daten.stand) {
    if (!b) {
      b = { id: e.buchung_id };
      z.buchungen[e.buchung_id] = b;
      b.erfassungsart = (daten.zusatz || {}).erfassungsart || "stoppuhr";
      b.herkunft_installation = (daten.zusatz || {}).herkunft || e.installation_id;
    }
    for (const f of FELDER) if (f in daten.stand) b[f] = daten.stand[f];
  } else {
    if (!b) throw new Error("Buchung zum Ereignis fehlt.");
    for (const [f, [, neu]] of Object.entries(daten.felder || {})) {
      if (!FELDER.includes(f)) throw new Error(`Unbekanntes Feld ${f}`);
      b[f] = neu;
    }
  }
  for (const f of FELDER) if (b[f] === undefined) b[f] = f === "beschreibung" ? "" : f === "verrechenbar" ? true : f === "storniert" ? false : null;
  _minutenUndDatum(b);
  b.version = e.version;
  b.geaendert_installation = e.installation_id;
  return b;
}

/** Legt ein eigenes Ereignis an (fortlaufend, verkettet) und wendet es an. */
export async function ereignis(z, buchungId, art, daten, basisVersion, begruendung = "") {
  const jetzt = zeit.jetzt();
  const e = {
    id: neueId(),
    installation_id: z.installation_id,
    lfd_nr: z.kette.lfd + 1,
    buchung_id: buchungId,
    mitarbeiter_id: z.mitarbeiter_id,
    version: basisVersion + 1,
    basis_version: basisVersion,
    art,
    daten: dumps(daten, { sortieren: true }),
    // 1.4.21 (Fable Handy D10): beim Kürzen kein halbes Zeichenpaar (Emoji) übrig lassen
    benutzer: bereinigen(z.mitarbeiter_name),
    rechner: bereinigen(z.bezeichnung.slice(0, 80)),
    erfasst: zeit.utcIso(jetzt),
    erfasst_lokal: zeit.iso(jetzt),
    begruendung: begruendung || "",
    vorher_hash: z.kette.hash,
  };
  e.hash = await hashBerechnen(e);
  anwenden(z, e);
  z.journal.push(e);
  z.kette = { lfd: e.lfd_nr, hash: e.hash };
  return e;
}

export function alsDict(e) {
  const d = {};
  for (const f of HASH_FELDER) d[f] = e[f];
  d.hash = e.hash;
  return d;
}

/** Prüft die eigene Kette (Nummern lückenlos, Verkettung, Prüfsummen). */
export async function kettePruefen(z) {
  const fehler = [];
  const liste = [...z.journal].sort((a, b) => a.lfd_nr - b.lfd_nr);
  const platz = new Map((z.platzhalter || []).map((p) => [p.lfd_nr, p]));
  let vorher = "";
  let erwartet = 1;
  const alle = [...liste.map((e) => [e.lfd_nr, e]), ...[...platz.entries()].map(([n, p]) => [n, p])]
    .sort((a, b) => a[0] - b[0]);
  for (const [nr, e] of alle) {
    if (nr !== erwartet) fehler.push(`Lücke vor Nr. ${nr}`);
    if (e.vorher_hash !== vorher) fehler.push(`Verkettung bei Nr. ${nr} unterbrochen`);
    if (e.id && (await hashBerechnen(e)) !== e.hash) fehler.push(`Eintrag Nr. ${nr} wurde verändert`);
    vorher = e.hash;
    erwartet = nr + 1;
  }
  return fehler;
}
