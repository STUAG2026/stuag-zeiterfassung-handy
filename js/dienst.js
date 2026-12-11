// Buchen am Handy – Regeln wie module/buchung/dienst.py (Mitarbeiter, kein Admin):
// - höchstens eine laufende Zeit; Stoppuhr-Zeitpunkte auf die volle Minute abgerundet; Ende der
//   alten und Beginn der neuen Zeit sind derselbe Zeitpunkt;
// - jede Buchung entsteht über ein Journal-Ereignis, Änderungen ebenso;
// - Überschneidungen werden bei jedem Speichern geprüft (auch gegen die laufende Zeit);
// - eine laufende Zeit vom Vortag oder über 10 Stunden wird nie automatisch beendet (Klärung);
// - Zeitänderungen, Umbuchen (ab 1.4.12) und Storno nur mit Begründung; abgeschlossene Monate (ab dem 5. des
//   Folgemonats) und verrechnete Buchungen nur über das Büro.

import { neueId } from "./krypto.js";
import * as journal from "./journal.js";
import * as stamm from "./stamm.js";
import * as zeit from "./zeit.js";
import { bereinigen } from "./pyjson.js";
import { zeitpunkt } from "./rundung.js";

export const KLAERUNG_AB_MINUTEN = 600;
export const MAX_MINUTEN = 24 * 60;
export const SPERRTAG = 5;

export class Fehler extends Error {}
export class KlaerungNoetig extends Fehler {}
export class Ueberschneidung extends Fehler {
  constructor(text, buchungen) { super(text); this.buchungen = buchungen; }
}

// --- Hilfen ---------------------------------------------------------------------------------------

export function projektPruefen(z, projektId, bauabschnittId, neu) {
  if (!projektId) {
    if (bauabschnittId) throw new Fehler("Ein Bauabschnitt setzt ein Projekt voraus.");
    return null;
  }
  const p = stamm.projekt(z, projektId);
  if (!p) throw new Fehler("Das Projekt ist nicht vorhanden.");
  if (neu && p.status === "abgeschlossen") throw new Fehler(`Projekt ${p.nummer} ist abgeschlossen – keine neuen Buchungen.`);
  if (!p.intern && !stamm.daten(z).zugewiesen.includes(p.id)) throw new Fehler(`Projekt ${p.nummer} ist Ihnen nicht zugewiesen.`);
  if (bauabschnittId) {
    const ba = stamm.bauabschnitt(z, bauabschnittId);
    if (!ba || ba.projekt_id !== p.id) throw new Fehler("Der Bauabschnitt gehört nicht zum gewählten Projekt.");
  }
  return p;
}

// 1.4.5 (Anwender 10.12.2026): Buchungen anderer Geräte werden gespiegelt, aber nur dort geändert
export const GESPIEGELT_TEXT = (geraet) => `Diese Buchung wurde auf „${geraet}“ erfasst und ist hier nur zur Ansicht. Ändern bitte dort oder im Büro.`;

/** gespiegelt=false: gespiegelte Buchungen anderer Geräte nicht beachten (Ende der Stoppuhr). */
export function ueberschneidungen(z, beginn, ende, ausser = new Set(), gespiegelt = true) {
  const treffer = [];
  for (const b of Object.values(z.buchungen)) {
    if (b.storniert || b.mitarbeiter_id !== z.mitarbeiter_id || ausser.has(b.id)) continue;
    if (b.gespiegelt_von && !gespiegelt) continue;
    const bb = zeit.ausIso(b.beginn);
    const be = zeit.ausIso(b.ende);
    if (bb < ende && be > beginn) treffer.push(b);
  }
  return treffer.sort((a, b) => zeit.ausIso(a.beginn) - zeit.ausIso(b.beginn));
}

export function dauerPruefen(beginn, ende) {
  if (ende <= beginn) throw new Fehler("Das Ende muss nach dem Beginn liegen.");
  if (zeit.minuten(beginn, ende) > MAX_MINUTEN) throw new Fehler("Eine Buchung darf höchstens 24 Stunden dauern – bitte das Ende prüfen.");
}

function ueberschneidungPruefen(z, beginn, ende, ausser = new Set(), laufendBeachten = true, gespiegelt = true) {
  dauerPruefen(beginn, ende);
  const treffer = ueberschneidungen(z, beginn, ende, ausser, gespiegelt);
  if (treffer.length) {
    const teile = treffer.map((b) => `${zeit.uhrzeitText(zeit.ausIso(b.beginn))}–${zeit.uhrzeitText(zeit.ausIso(b.ende))} (${b.typ === "pause" ? "Pause" : "Buchung"}${b.gespiegelt_von ? ` auf ${b.gespiegelt_von}` : ""})`);
    throw new Ueberschneidung(`Überschneidung mit ${teile.join(", ")}.`, treffer);
  }
  if (laufendBeachten && z.laufend) {
    const lfBeginn = zeit.ausIso(z.laufend.beginn);
    if (ende > lfBeginn) throw new Ueberschneidung(`Überschneidung mit der laufenden Zeit seit ${zeit.zeitpunktText(lfBeginn)}.`, []);
  }
}

export function sperrdatum(tagIso) {
  const [j, m] = tagIso.split("-").map(Number);
  return `${m === 12 ? j + 1 : j}-${String((m % 12) + 1).padStart(2, "0")}-${String(SPERRTAG).padStart(2, "0")}`;
}

export function monatGesperrt(tagIso) { return zeit.heute() >= sperrdatum(tagIso); }

function sperrePruefen(...tage) {
  for (const t of tage) {
    if (!t) continue;
    const tagIso = t.slice(0, 10);
    if (monatGesperrt(tagIso)) {
      const [j, m] = tagIso.split("-").map(Number);
      throw new Fehler(`Der Monat ${zeit.MONATE[m - 1]} ${j} ist abgeschlossen (seit ${zeit.datumText(sperrdatum(tagIso))}). Änderungen bitte beim Büro beantragen.`);
    }
  }
}

function verrechnetPruefen(z, id) {
  if ((z.verrechnet || []).includes(id)) {
    throw new Fehler("Die Buchung steht auf einem Beleg des Büros. Änderungen bitte im Büro beantragen.");
  }
}

// --- laufende Zeit --------------------------------------------------------------------------------

export function brauchtKlaerung(lf, jetzt = zeit.jetzt()) {
  const beginn = zeit.ausIso(lf.beginn);
  return zeit.tag(beginn) !== zeit.tag(jetzt) || zeit.minuten(beginn, jetzt) >= KLAERUNG_AB_MINUTEN;
}

function kontextVon(lf) {
  return {
    projekt_id: lf.projekt_id, bauabschnitt_id: lf.bauabschnitt_id, taetigkeit_id: lf.taetigkeit_id,
    programm_id: lf.programm_id, beschreibung: lf.beschreibung, verrechenbar: lf.verrechenbar,
  };
}

async function laufendBeenden(z, endeKlick, zusatz = null, begruendung = "", erzwingenEnde = null) {
  const lf = z.laufend;
  if (!lf) return { buchung: null, kopie: null };
  if (!erzwingenEnde && brauchtKlaerung(lf, endeKlick)) {
    throw new KlaerungNoetig(`Es läuft noch eine Zeit seit ${zeit.zeitpunktText(zeit.ausIso(lf.beginn))}. Bitte zuerst klären.`);
  }
  const beginn = zeit.ausIso(lf.beginn);
  const ende = erzwingenEnde || zeit.aufMinute(endeKlick);
  const kopie = { ...lf };
  z.laufend = null;
  if (zeit.minuten(beginn, ende) < 1) return { buchung: null, kopie };
  const neu = {
    mitarbeiter_id: z.mitarbeiter_id,
    typ: lf.typ === "pause" ? "pause" : "arbeit",
    beginn: zeit.iso(beginn),
    ende: zeit.iso(ende),
    ...kontextVon(kopie),
    storniert: false,
  };
  if (lf.typ === "pause") Object.assign(neu, { projekt_id: null, bauabschnitt_id: null, taetigkeit_id: null, programm_id: null, verrechenbar: false });
  // 1.4.5: gespiegelte Buchungen blockieren das Beenden nicht (Überschneidung klärt das Büro)
  ueberschneidungPruefen(z, beginn, ende, new Set(), false, false);
  const daten = {
    neu,
    zusatz: {
      beginn_klick: kopie.beginn_klick,
      ende_klick: zeit.iso(endeKlick),
      telefonat: lf.typ === "telefonat",
      ...(lf.typ === "arbeit" && lf.unterbrochen ? { fortgesetzt_nach: lf.unterbrochen.fortgesetzt_nach || "" } : {}),
      ...(zusatz || {}),
    },
  };
  const id = neueId();
  await journal.ereignis(z, id, "stoppuhr", daten, 0, begruendung);
  return { buchung: z.buchungen[id], kopie };
}

function laufendAnlegen(z, typ, klick, kontext, unterbrochen = null) {
  z.laufend = {
    typ,
    beginn: zeit.iso(zeit.aufMinute(klick)),
    beginn_klick: zeit.iso(klick),
    projekt_id: kontext.projekt_id || null,
    bauabschnitt_id: kontext.bauabschnitt_id || null,
    taetigkeit_id: kontext.taetigkeit_id || null,
    programm_id: kontext.programm_id || null,
    beschreibung: bereinigen(kontext.beschreibung || ""),
    verrechenbar: kontext.verrechenbar === undefined ? true : Boolean(kontext.verrechenbar),
    unterbrochen: unterbrochen || null,
    lebenszeichen: zeit.iso(klick),
    letzte_bedienung: zeit.iso(klick),
  };
  return z.laufend;
}

function zuletzt(z, projektId) {
  if (!projektId) return;
  z.zuletzt = [projektId, ...(z.zuletzt || []).filter((x) => x !== projektId)].slice(0, 8);
}

export async function starten(z, w) {
  const klick = zeit.jetzt();
  const p = projektPruefen(z, w.projekt_id, w.bauabschnitt_id, true);
  if (!w.projekt_id) throw new Fehler("Bitte ein Projekt wählen.");
  if (!w.taetigkeit_id) throw new Fehler("Bitte eine Tätigkeit wählen.");
  await laufendBeenden(z, klick);
  laufendAnlegen(z, "arbeit", klick, {
    ...w, verrechenbar: stamm.verrechenbarVorgabe(z, p && p.id, w.taetigkeit_id, w.verrechenbar),
  });
  zuletzt(z, w.projekt_id);
}

export function laufendAendern(z, werte) {
  const lf = z.laufend;
  if (!lf) throw new Fehler("Es läuft keine Zeit.");
  if ("projekt_id" in werte || "bauabschnitt_id" in werte) {
    const p = projektPruefen(z, "projekt_id" in werte ? werte.projekt_id : lf.projekt_id,
      "bauabschnitt_id" in werte ? werte.bauabschnitt_id : lf.bauabschnitt_id, true);
    if (p && p.intern) werte.verrechenbar = false;
  }
  for (const [k, v] of Object.entries(werte)) {
    if (!["projekt_id", "bauabschnitt_id", "taetigkeit_id", "programm_id", "beschreibung", "verrechenbar"].includes(k)) throw new Fehler(`Feld ${k} ist nicht änderbar.`);
    lf[k] = k === "beschreibung" ? bereinigen(v) : v;
  }
  lf.letzte_bedienung = zeit.iso(zeit.jetzt());
}

export async function arbeitBeenden(z) {
  const { buchung } = await laufendBeenden(z, zeit.jetzt());
  return buchung;
}

export async function pauseBeginnen(z) {
  const klick = zeit.jetzt();
  const lf = z.laufend;
  if (lf && lf.typ === "pause") throw new Fehler("Die Pause läuft bereits.");
  let unterbrochen = null;
  if (lf && lf.typ === "arbeit") unterbrochen = kontextVon(lf);
  else if (lf && lf.typ === "telefonat" && lf.unterbrochen) unterbrochen = lf.unterbrochen;
  await laufendBeenden(z, klick);
  laufendAnlegen(z, "pause", klick, { verrechenbar: false }, unterbrochen);
}

function fortsetzenMit(z, kontext, klick, nach = "") {
  const p = projektPruefen(z, kontext.projekt_id, kontext.bauabschnitt_id, true);
  if (!p) throw new Fehler("Die vorherige Arbeit hat kein Projekt.");
  laufendAnlegen(z, "arbeit", klick, kontext, nach ? { fortgesetzt_nach: nach } : null);
}

function fortsetzenSicher(z, kontext, klick, nach, hinweise) {
  try {
    fortsetzenMit(z, kontext, klick, nach);
  } catch (e) {
    if (!(e instanceof Fehler)) throw e;
    hinweise.push(`Die vorherige Arbeit wurde nicht fortgesetzt: ${e.message}`);
  }
}

export async function pauseBeenden(z, fortsetzen = true) {
  const klick = zeit.jetzt();
  const hinweise = [];
  if (!z.laufend || z.laufend.typ !== "pause") throw new Fehler("Es läuft keine Pause.");
  const { kopie } = await laufendBeenden(z, klick);
  if (fortsetzen && kopie && kopie.unterbrochen) fortsetzenSicher(z, kopie.unterbrochen, klick, "Pause", hinweise);
  return hinweise;
}

export async function telefonatBeginnen(z) {
  const klick = zeit.jetzt();
  const lf = z.laufend;
  if (lf && lf.typ === "telefonat") throw new Fehler("Es läuft bereits ein Telefonat.");
  let unterbrochen = null;
  if (lf && lf.typ === "arbeit") unterbrochen = kontextVon(lf);
  else if (lf && lf.typ === "pause" && lf.unterbrochen) unterbrochen = lf.unterbrochen;
  const t = stamm.telefonatTaetigkeit(z);
  await laufendBeenden(z, klick);
  laufendAnlegen(z, "telefonat", klick, { taetigkeit_id: t.id, verrechenbar: t.verrechenbar }, unterbrochen);
}

export function telefonatZuordnen(z, projektId, bauabschnittId = null, verrechenbar = null, beschreibung = null) {
  const lf = z.laufend;
  if (!lf || lf.typ !== "telefonat") throw new Fehler("Es läuft kein Telefonat.");
  const p = projektPruefen(z, projektId, bauabschnittId, true);
  lf.projekt_id = projektId || null;
  lf.bauabschnitt_id = bauabschnittId || null;
  lf.verrechenbar = stamm.verrechenbarVorgabe(z, p && p.id, lf.taetigkeit_id, verrechenbar);
  if (beschreibung !== null && beschreibung !== undefined) lf.beschreibung = bereinigen(beschreibung);
  zuletzt(z, projektId);
}

export async function telefonatBeenden(z, fortsetzen) {
  const klick = zeit.jetzt();
  const hinweise = [];
  if (!z.laufend || z.laufend.typ !== "telefonat") throw new Fehler("Es läuft kein Telefonat.");
  const { buchung, kopie } = await laufendBeenden(z, klick);
  if (fortsetzen && kopie && kopie.unterbrochen) fortsetzenSicher(z, kopie.unterbrochen, klick, "Telefonat", hinweise);
  return { buchung, hinweise };
}

export async function vorherigeFortsetzen(z) {
  const klick = zeit.jetzt();
  if (z.laufend && z.laufend.typ === "arbeit") throw new Fehler("Es läuft bereits eine Arbeit.");
  const tel = stamm.telefonatTaetigkeit(z);
  const letzte = Object.values(z.buchungen)
    .filter((b) => b.mitarbeiter_id === z.mitarbeiter_id && b.typ === "arbeit" && !b.storniert && b.projekt_id && b.taetigkeit_id !== tel.id)
    .sort((a, b) => zeit.ausIso(b.ende) - zeit.ausIso(a.ende))[0];
  if (!letzte) throw new Fehler("Es gibt keine vorherige Arbeit.");
  await laufendBeenden(z, klick);
  fortsetzenMit(z, kontextVon(letzte), klick, "Unterbrechung");
}

export async function offenKlaeren(z, ende, begruendung, stornieren = false) {
  if (!String(begruendung || "").trim()) throw new Fehler("Bitte eine Begründung angeben.");
  const lf = z.laufend;
  if (!lf) throw new Fehler("Es gibt keine offene Zeit.");
  if (stornieren) {
    protokoll(z, "klaerung", "hinweis", `Offene Zeit seit ${zeit.zeitpunktText(zeit.ausIso(lf.beginn))} (${lf.typ}) verworfen: ${begruendung}`);
    z.laufend = null;
    return null;
  }
  if (!ende) throw new Fehler("Bitte das Ende angeben.");
  const beginn = zeit.ausIso(lf.beginn);
  const e = zeit.aufMinute(ende);
  dauerPruefen(beginn, e);
  if (e > zeit.jetzt()) throw new Fehler("Das Ende darf nicht in der Zukunft liegen.");
  const zusatz = { geklaert: true, klaerung_am: zeit.iso(zeit.jetzt()), letzte_bedienung: lf.letzte_bedienung, lebenszeichen: lf.lebenszeichen };
  const { buchung } = await laufendBeenden(z, zeit.jetzt(), zusatz, bereinigen(begruendung), e);
  return buchung;
}

// --- Nachtrag und Änderungen ----------------------------------------------------------------------

export async function nachtragen(z, w) {
  const typ = w.typ || "arbeit";
  if (w.beginn === w.ende) throw new Fehler("Beginn und Ende sind gleich.");
  // 1.4.5 (Anwender 10.12.2026): Begründung beim Nachtrag ist Pflicht (wie am PC).
  if (!String(w.begruendung || "").trim()) throw new Fehler("Bei einem Nachtrag ist eine Begründung erforderlich.");
  let b; let e;
  try {
    b = zeit.lokal(w.tag, w.beginn);
    e = zeit.lokal(w.tag, w.ende);
    if (e <= b) e = zeit.lokal(zeit.tagPlus(w.tag, 1), w.ende); // über Mitternacht
  } catch (f) {
    if (f instanceof zeit.UngueltigeUhrzeit) throw new Fehler(f.message);
    throw f;
  }
  if (e.getTime() > zeit.jetzt().getTime() + 60000) throw new Fehler("Ein Nachtrag darf nicht in der Zukunft enden.");
  sperrePruefen(zeit.tag(b));
  if (typ === "arbeit") {
    if (!w.taetigkeit_id) throw new Fehler("Bitte eine Tätigkeit wählen.");
    const tel = stamm.telefonatTaetigkeit(z);
    if (!w.projekt_id && w.taetigkeit_id !== tel.id) throw new Fehler("Bitte ein Projekt wählen (nur Telefonate dürfen offen bleiben).");
  }
  const p = projektPruefen(z, typ === "arbeit" ? w.projekt_id : null, typ === "arbeit" ? w.bauabschnitt_id : null, true);
  ueberschneidungPruefen(z, b, e, new Set(), true);
  const neu = {
    mitarbeiter_id: z.mitarbeiter_id,
    typ,
    beginn: zeit.iso(b),
    ende: zeit.iso(e),
    projekt_id: typ === "arbeit" ? w.projekt_id || null : null,
    bauabschnitt_id: typ === "arbeit" ? w.bauabschnitt_id || null : null,
    taetigkeit_id: typ === "arbeit" ? w.taetigkeit_id || null : null,
    programm_id: typ === "arbeit" ? w.programm_id || null : null,
    beschreibung: bereinigen(w.beschreibung || ""),
    verrechenbar: typ === "arbeit" ? stamm.verrechenbarVorgabe(z, p && p.id, w.taetigkeit_id, w.verrechenbar) : false,
    storniert: false,
  };
  const id = neueId();
  await journal.ereignis(z, id, "nachtrag", { neu, zusatz: { admin: false } }, 0, bereinigen(w.begruendung || ""));
  zuletzt(z, neu.projekt_id);
  return z.buchungen[id];
}

const ZEITFELDER = new Set(["beginn", "ende"]);
const ZUORDNUNGSFELDER = new Set(["projekt_id", "bauabschnitt_id", "taetigkeit_id"]);

export async function aendern(z, buchungId, werte, begruendung = "") {
  const b = z.buchungen[buchungId];
  if (!b) throw new Fehler("Buchung nicht gefunden.");
  if (b.mitarbeiter_id !== z.mitarbeiter_id) throw new Fehler("Nur eigene Buchungen können bearbeitet werden.");
  if (b.gespiegelt_von) throw new Fehler(GESPIEGELT_TEXT(b.gespiegelt_von));
  if (b.storniert) throw new Fehler("Die Buchung ist storniert.");
  const felder = {};
  for (let [f, v] of Object.entries(werte)) {
    if (ZEITFELDER.has(f) && v instanceof Date) v = zeit.iso(zeit.aufMinute(v));
    if (f === "beschreibung") v = bereinigen(v);
    if (!journal.FELDER.includes(f) || ["mitarbeiter_id", "storniert", "typ"].includes(f)) throw new Fehler(`Feld ${f} ist nicht änderbar.`);
    if ((b[f] ?? null) !== (v ?? null)) felder[f] = [b[f] ?? null, v ?? null];
  }
  if (!Object.keys(felder).length) return b;
  sperrePruefen(b.datum, felder.beginn ? felder.beginn[1] : null);
  verrechnetPruefen(z, b.id);
  const zeitaenderung = Object.keys(felder).some((f) => ZEITFELDER.has(f));
  if (zeitaenderung && !String(begruendung || "").trim()) throw new Fehler("Bei einer Zeitänderung ist eine Begründung erforderlich.");
  const neuProjekt = felder.projekt_id ? felder.projekt_id[1] : b.projekt_id;
  let neuBa = felder.bauabschnitt_id ? felder.bauabschnitt_id[1] : b.bauabschnitt_id;
  if (felder.projekt_id && !felder.bauabschnitt_id && b.bauabschnitt_id) {
    const ba = stamm.bauabschnitt(z, b.bauabschnitt_id);
    if (!ba || ba.projekt_id !== neuProjekt) { felder.bauabschnitt_id = [b.bauabschnitt_id, null]; neuBa = null; }
  }
  const p = projektPruefen(z, neuProjekt, neuBa, "projekt_id" in felder);
  // 1.4.12 (Anwender 10.12.2026, wie am PC): Umbuchen braucht eine Begründung – nicht die erste
  // Zuordnung eines Telefonats („Zuordnung offen“); auf internen Projekten ändert sich die
  // Verrechenbarkeit nicht
  const umbuchung = Object.keys(felder).some((f) => ZUORDNUNGSFELDER.has(f) || (f === "verrechenbar" && !(p && p.intern)));
  if (umbuchung && (b.projekt_id ?? null) !== null && !String(begruendung || "").trim()) {
    throw new Fehler("Beim Umbuchen auf ein anderes Projekt, einen anderen Bauabschnitt, eine andere Tätigkeit oder eine andere Verrechenbarkeit ist eine Begründung erforderlich.");
  }
  // 1.4.19 (Fable Handy D1, wie dienst.py): auf internen Projekten immer intern
  if (p && p.intern) {
    if (b.verrechenbar) felder.verrechenbar = [true, false];
    else delete felder.verrechenbar;
    if (!Object.keys(felder).length) return b;
  }
  if (!p && b.typ === "arbeit") {
    const tel = stamm.telefonatTaetigkeit(z);
    const neuT = felder.taetigkeit_id ? felder.taetigkeit_id[1] : b.taetigkeit_id;
    if (neuT !== tel.id) throw new Fehler("Ohne Projekt sind nur Telefonate („Zuordnung offen“) möglich.");
  }
  const beginn = zeit.ausIso(felder.beginn ? felder.beginn[1] : b.beginn);
  const ende = zeit.ausIso(felder.ende ? felder.ende[1] : b.ende);
  if (zeitaenderung) {
    if (ende.getTime() > zeit.jetzt().getTime() + 60000) throw new Fehler("Das Ende darf nicht in der Zukunft liegen.");
    ueberschneidungPruefen(z, beginn, ende, new Set([b.id]), true);
  }
  const nurZuordnung = !zeitaenderung && Object.keys(felder).every((f) => ZUORDNUNGSFELDER.has(f) || ["beschreibung", "verrechenbar", "programm_id"].includes(f));
  let art = "korrektur";
  if (nurZuordnung && felder.projekt_id && b.projekt_id === null) art = "zuordnung";
  else if (nurZuordnung && Object.keys(felder).every((f) => ZUORDNUNGSFELDER.has(f))) art = "zuordnung";
  await journal.ereignis(z, b.id, art, { felder, zusatz: {} }, b.version, bereinigen(begruendung));
  zuletzt(z, neuProjekt);
  return z.buchungen[b.id];
}

export async function stornieren(z, buchungId, begruendung) {
  if (!String(begruendung || "").trim()) throw new Fehler("Für ein Storno ist eine Begründung erforderlich.");
  const b = z.buchungen[buchungId];
  if (!b) throw new Fehler("Buchung nicht gefunden.");
  if (b.mitarbeiter_id !== z.mitarbeiter_id) throw new Fehler("Nur eigene Buchungen können bearbeitet werden.");
  if (b.gespiegelt_von) throw new Fehler(GESPIEGELT_TEXT(b.gespiegelt_von));
  if (b.storniert) throw new Fehler("Die Buchung ist bereits storniert.");
  sperrePruefen(b.datum);
  verrechnetPruefen(z, b.id);
  await journal.ereignis(z, b.id, "storno", { felder: { storniert: [false, true] }, zusatz: {} }, b.version, bereinigen(begruendung));
}

// --- Abfragen -------------------------------------------------------------------------------------

export function tagesbuchungen(z, tagIso) {
  // 1.4.2 (Fable 1.4.2 C2): nach dem Zeitpunkt, dann ID – wie das Büro (rundung.nach_zeit)
  const schl = (b) => [zeitpunkt(b.beginn), b.id];
  return Object.values(z.buchungen).filter((b) => b.mitarbeiter_id === z.mitarbeiter_id && b.datum === tagIso)
    .map((b) => [schl(b), b])
    .sort(([a], [b]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([, b]) => b);
}

export function protokoll(z, bereich, ergebnis, text) {
  z.protokoll = [{ zeit: zeit.utcIso(), bereich, ergebnis, text }, ...(z.protokoll || [])].slice(0, 60);
}

export function lebenszeichen(z, bedienung = false) {
  if (!z.laufend) return;
  z.laufend.lebenszeichen = zeit.iso(zeit.jetzt());
  if (bedienung) z.laufend.letzte_bedienung = z.laufend.lebenszeichen;
}
