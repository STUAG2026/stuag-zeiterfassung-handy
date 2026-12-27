// Kern der Handy-App: Einrichtung, App-Sperre, Zustand je Firma, Aktionen, Übermittlung.
// Die Oberfläche (app.js) und die Tests (test/) benutzen nur diese Klasse.

import * as k from "./krypto.js";
import * as zeit from "./zeit.js";
import * as abgleich from "./abgleich.js";
import { protokoll } from "./dienst.js";
import { GitHubWeg } from "./github.js";
import { ServerWeg, serverHerkunft } from "./server.js";
import { WegFehler, ZUM_BUERO, VOM_BUERO, ABGELEHNT } from "./weg.js";
import { PaketFehler } from "./paket.js";

export const CODE_PRAEFIX = "STZH1.";
export const CODE_RUNDEN = 600000; // wie module/austausch/handy.py
const CODE_AAD = k.utf8("STZ-Handy-Einrichtung");
export const PIN_RUNDEN = 210000;
export const PIN_MIN = 6;
export const WARTEN_AB = 5; // Fehlversuche, ab denen gewartet werden muss
export const SPERRE_AB = 10; // Fehlversuche, nach denen die Schlüssel gelöscht werden

export const CODE_GUELTIG_TAGE = 14; // ein neuer Einrichtungscode gilt so lange
const SPERRE_ZUSTAND = "stuag-ze-zustand";
const SPERRE_UEBERMITTLUNG = "stuag-ze-uebermittlung";

export class EinrichtungFehler extends Error {}

/** Arbeit exklusiv über alle Fenster der App ausführen (Web Locks; ohne sie nur in diesem). */
function exklusiv(name, arbeit, optionen) {
  const locks = globalThis.navigator && globalThis.navigator.locks;
  if (locks && locks.request) return optionen ? locks.request(name, optionen, arbeit) : locks.request(name, arbeit);
  return arbeit(true);
}

async function schluesselAus(p) {
  return {
    sig: await k.privatEinlesen(p.s, "signatur"),
    enc: await k.privatEinlesen(p.e, "verschluesselung"),
    buero_sig: await k.oeffentlichRoh(p.bs, "signatur"),
    buero_enc: await k.oeffentlichRoh(p.be, "verschluesselung"),
  };
}

/** Code aus Link, Code-Text oder eingefügtem Text mit Leerzeichen/Zeilenumbrüchen. */
export function codeAus(text) {
  let t = String(text || "").replace(/\s+/g, "");
  const i = t.indexOf("#e=");
  if (i >= 0) t = t.slice(i + 3);
  if (!t.startsWith(CODE_PRAEFIX)) throw new EinrichtungFehler("Das ist kein Einrichtungscode für das Handy.");
  return t;
}

/** „k7qf 2m9d xh4p“ oder „K7QF2M9DXH4P“ → „K7QF-2M9D-XH4P“ (wie handy.passwort_normalisieren). */
export function passwortNormalisieren(passwort) {
  const roh = String(passwort || "");
  const t = roh.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (t.length === 12) return `${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8)}`;
  return roh.trim().toUpperCase();
}

export async function codeLesen(text, passwort) {
  const code = codeAus(text);
  let roh;
  try { roh = k.unb64url(code.slice(CODE_PRAEFIX.length)); } catch { throw new EinrichtungFehler("Der Einrichtungscode ist unvollständig oder beschädigt."); }
  if (roh.length < 28 + 16) throw new EinrichtungFehler("Der Einrichtungscode ist unvollständig oder beschädigt.");
  const schluessel = await k.pbkdf2(passwortNormalisieren(passwort), roh.subarray(0, 16), CODE_RUNDEN);
  let klar;
  try {
    klar = await k.aesEntschluesseln(schluessel, roh.subarray(16, 28), roh.subarray(28), CODE_AAD);
  } catch {
    throw new EinrichtungFehler("Einmalpasswort falsch oder Code beschädigt.");
  }
  const p = JSON.parse(k.ausUtf8(klar));
  if (p.v !== 1 || !p.i || !p.m || !p.s || !p.e || !p.bi || !p.bs || !p.be || !p.f || !(p.w === "server" ? p.a : p.r)) {
    throw new EinrichtungFehler("Der Einrichtungscode stammt aus einer anderen Programmversion.");
  }
  return p;
}

function neuerZustand(p) {
  return {
    version: 1,
    firma: p.f,
    firma_name: p.fn || p.f,
    installation_id: p.i,
    bezeichnung: p.b,
    mitarbeiter_id: p.m,
    mitarbeiter_name: p.n,
    buero_id: p.bi,
    weg: p.w || "github",
    adresse: p.a || "", // eigener Server (1.5.0)
    repo: p.r || "",
    zweig: p.z || "main",
    token: p.t || "",
    eingerichtet: zeit.utcIso(),
    journal: [],
    kette: { lfd: 0, hash: "" },
    platzhalter: [],
    buero_kette: 0,
    buero_ereignisse: {},
    buchungen: {},
    laufend: null,
    bestaetigt_lfd: 0,
    antwort_nr: 0,
    stamm: null,
    stamm_hash: "",
    verrechnet: [],
    geloescht: [],
    versand: [],
    rueck_gemeldet: "",
    protokoll: [],
    zuletzt: [],
  };
}

/** Name des Zugangs in Meldungen – ein vor 1.5.0 eingerichtetes Handy hat kein Feld „weg“. */
export function zugangName(z) {
  return z.weg === "server" ? "Zugang" : "GitHub-Zugang";
}

export class Handy {
  /** herkunft: Adresse, unter der die App läuft (location.origin) – mit dem eigenen Server darf
   *  sie sich nur dorthin verbinden. */
  constructor(speicher, { api, herkunft = "" } = {}) {
    this.speicher = speicher;
    this.herkunft = herkunft;
    this.api = api || "https://api.github.com";
    this.z = null; // Zustand der gewählten Firma
    this._schluessel = null;
    this._warteschlange = Promise.resolve();
    this._uebertraegt = false;
  }

  // --- Firmen ------------------------------------------------------------------------------------

  async firmen() {
    const liste = [];
    for (const f of await this.speicher.schluesselListe("firma")) {
      const z = await this.speicher.lesen("firma", f);
      if (!z) continue;
      // 1.4.21 (Fable Handy C3): Stand je Firma – für die Firmenliste und die Hinweise unter „Heute“
      const st = abgleich.ereignisStatus(z);
      liste.push({
        kuerzel: f,
        name: z.firma_name,
        mitarbeiter: z.mitarbeiter_name,
        gesperrt: Boolean(z.gesperrt),
        zugang: Boolean(z.token),
        zugang_name: zugangName(z),
        offen: st.lokal_ausstaendig,
        unbestaetigt: st.zugestellt_unbestaetigt,
        laufend: z.laufend ? { typ: z.laufend.typ, beginn: z.laufend.beginn } : null,
        letzte_uebermittlung: z.letzte_uebermittlung || "",
        fehler: z.letzter_fehler || "",
      });
    }
    return liste.sort((a, b) => (a.kuerzel < b.kuerzel ? -1 : 1));
  }

  async laden() {
    const firmen = await this.firmen();
    if (!firmen.length) { this.z = null; return null; }
    const gewaehlt = await this.speicher.lesen("app", "firma");
    const f = firmen.find((x) => x.kuerzel === gewaehlt) ? gewaehlt : firmen[0].kuerzel;
    await this.firmaWaehlen(f);
    return f;
  }

  async firmaWaehlen(kuerzel) {
    const z = await this.speicher.lesen("firma", kuerzel);
    if (!z) throw new Error(`Die Firma ${kuerzel} ist an diesem Handy nicht eingerichtet.`);
    this.z = z;
    await this.speicher.schreiben("app", "firma", kuerzel);
  }

  /** Zustand der gewählten Firma neu aus dem Speicher lesen (ein anderes Fenster der App kann
   *  inzwischen gebucht haben – z. B. Chrome-Tab und installierte App am selben Android-Handy). */
  async neuLesen() {
    if (!this.z) return null;
    const z = await this.speicher.lesen("firma", this.z.firma);
    if (z) this.z = z;
    return this.z;
  }

  async einrichten(codeText, passwort, { ersetzen = false } = {}) {
    const p = await codeLesen(codeText, passwort);
    const vorhanden = await this.speicher.lesen("firma", p.f);
    if (vorhanden && vorhanden.installation_id === p.i) {
      // Derselbe Code ein zweites Mal: nie mit leerem Journal neu beginnen (das Büro kennt die
      // Nummern schon und wiese jedes weitere Paket ab). Nach der PIN-Sperre stellt derselbe Code
      // nur die Schlüssel wieder her; die Buchungen bleiben und werden weiter übermittelt.
      if (!vorhanden.gesperrt && await this.speicher.lesen("schluessel", p.f)) {
        const err = new EinrichtungFehler(`Dieser Einrichtungscode ist an diesem Handy bereits eingerichtet (Firma ${p.f}). `
          + "Für eine neue Einrichtung erstellt das Büro einen neuen Code.");
        err.gleich = true;
        throw err;
      }
      await this.speicher.schreiben("schluessel", p.f, await schluesselAus(p));
      await this.aktion((z) => {
        delete z.gesperrt;
        if (p.t) z.token = p.t;
        protokoll(z, "einrichtung", "hinweis", "Schlüssel mit dem bisherigen Einrichtungscode wiederhergestellt.");
      }, p.f);
      await this.firmaWaehlen(p.f);
      return p.f;
    }
    const erstellt = Date.parse(p.x || "");
    if (!Number.isNaN(erstellt) && zeit.jetzt().getTime() - erstellt > CODE_GUELTIG_TAGE * 86400000) {
      throw new EinrichtungFehler(`Der Einrichtungscode ist älter als ${CODE_GUELTIG_TAGE} Tage und gilt nicht mehr. Bitte im Büro einen neuen Code erstellen lassen.`);
    }
    if (vorhanden && !ersetzen) {
      const offen = vorhanden.journal.filter((e) => e.lfd_nr > (vorhanden.bestaetigt_lfd || 0)).length;
      const err = new EinrichtungFehler(`Die Firma ${p.f} ist an diesem Handy schon eingerichtet`
        + (offen ? ` – ${offen} Einträge sind noch nicht im Büro bestätigt.` : "."));
      err.vorhanden = true;
      err.offen = offen;
      throw err;
    }
    if (p.w === "server" && this.herkunft && serverHerkunft(p.a) !== this.herkunft) {
      throw new EinrichtungFehler(`Dieser Einrichtungscode gehört zur App unter ${serverHerkunft(p.a)}. Bitte den QR-Code mit der Kamera öffnen und die App von dort neu zum Startbildschirm hinzufügen.`);
    }
    const schluessel = await schluesselAus(p);
    // wie eine Aktion: in der Warteschlange und über alle Fenster gesperrt (Gegenprüfung N2)
    const lauf = this._warteschlange.then(() => exklusiv(SPERRE_ZUSTAND, async () => {
      await this.speicher.schreiben("schluessel", p.f, schluessel);
      await this.speicher.schreiben("firma", p.f, neuerZustand(p));
    }));
    this._warteschlange = lauf.catch(() => {});
    await lauf;
    this.dauerhaft = await this.speicher.beantragenDauerhaft();
    await this.firmaWaehlen(p.f);
    return p.f;
  }

  /** Identität einer Firma (Vorgabe: die gewählte). Liest Zustand und Schlüssel immer aus dem
   *  Speicher – so passen sie zusammen, auch wenn inzwischen die Firma gewechselt wurde. */
  async ident(firma) {
    const f = firma || (this.z && this.z.firma);
    if (!f) throw new Error("Keine Firma eingerichtet.");
    const z = await this.speicher.lesen("firma", f);
    if (!z) throw new Error(`Die Firma ${f} ist an diesem Handy nicht eingerichtet.`);
    const schluessel = await this.speicher.lesen("schluessel", f);
    if (!schluessel) throw new Error("Die Schlüssel dieses Handys fehlen (PIN-Sperre) – bitte den bisherigen Einrichtungscode mit seinem Einmalpasswort erneut eingeben.");
    return { installation_id: z.installation_id, buero_id: z.buero_id, mandant: f, ...schluessel };
  }

  /** Führt eine Änderung am Zustand einer Firma (Vorgabe: die gewählte) als Ganzes aus:
   *  Erfolg → gespeichert, Fehler → verworfen. Gearbeitet wird immer auf dem gespeicherten Stand,
   *  nie auf dem im Arbeitsspeicher – ein zweites Fenster der App kann inzwischen gebucht haben.
   *  Lesen, Ändern und Schreiben sind über alle Fenster hinweg gesperrt (Web Locks). */
  aktion(arbeit, firma) {
    const f = firma || (this.z && this.z.firma);
    const lauf = this._warteschlange.then(() => exklusiv(SPERRE_ZUSTAND, async () => {
      if (!f) throw new Error("Keine Firma eingerichtet.");
      const gespeichert = await this.speicher.lesen("firma", f);
      if (!gespeichert) throw new Error(`Die Firma ${f} ist an diesem Handy nicht eingerichtet.`);
      const kopie = structuredClone(gespeichert);
      const ergebnis = await arbeit(kopie);
      kopie.stand = (gespeichert.stand || 0) + 1;
      await this.speicher.schreiben("firma", f, kopie);
      if (this.z && this.z.firma === f) this.z = kopie;
      return ergebnis;
    }));
    this._warteschlange = lauf.catch(() => {});
    return lauf;
  }

  async tokenSetzen(token) {
    await this.aktion((z) => { z.token = String(token || "").trim(); protokoll(z, "uebermittlung", "hinweis", `${zugangName(z)} neu eingetragen.`); });
  }

  weg(z = this.z) {
    if (z.weg === "server") return new ServerWeg({ adresse: z.adresse, token: z.token });
    return new GitHubWeg({ repo: z.repo, token: z.token, zweig: z.zweig, firma: z.firma, api: this.api });
  }

  // --- Übermittlung ------------------------------------------------------------------------------

  /** Übermittelt für die beim Aufruf gewählte Firma. Ein Firmenwechsel während der Übermittlung
   *  ändert daran nichts (alle Schritte arbeiten mit dieser Firma). Läuft in einem anderen Fenster
   *  der App gerade eine Übermittlung, wird nicht gewartet. */
  async uebertragen() {
    return this._allein((firma) => this._uebertragen(firma));
  }

  /** 1.4.21 (Anwender 12.12.2026, Fable Handy C3): zuerst die gewählte Firma, danach alle anderen
   *  eingerichteten Firmen mit Zugang – ihre Buchungen blieben sonst bis zum Firmenwechsel am
   *  Handy. Der Bericht gilt für die gewählte Firma; „andere“ enthält die Berichte der übrigen.
   *  still: Automatik – eine Firma ohne Zugang auslassen und andere Firmen nur, wenn etwas offen
   *  ist oder die letzte Übermittlung länger als eine Minute her ist. */
  async uebertragenAlle({ still = false } = {}) {
    return this._allein(async (firma) => {
      const firmen = await this.firmen();
      const eigene = firmen.find((f) => f.kuerzel === firma);
      const bericht = still && eigene && (eigene.gesperrt || !eigene.zugang)
        ? { ok: true, gesendet: "", antworten: 0, hinweise: [], fehler: "" }
        : await this._uebertragen(firma);
      bericht.andere = [];
      for (const f of firmen) {
        if (f.kuerzel === firma || f.gesperrt || !f.zugang || (still && !faellig(f))) continue;
        const b = await this._uebertragen(f.kuerzel);
        bericht.andere.push({ firma: f.kuerzel, ...b });
      }
      return bericht;
    });
  }

  /** 70-Tage-Frist auch ohne Antwort des Büros einhalten (1.4.21, Fable Handy D6). */
  async aufraeumen() {
    for (const f of await this.speicher.schluesselListe("firma")) {
      const z = await this.speicher.lesen("firma", f);
      if (!z) continue;
      const groesse = (x) => `${x.journal.length}:${Object.keys(x.buchungen).length}`;
      const vorher = groesse(z);
      abgleich.aufraeumen(z); // Probe an der gelesenen Kopie
      if (groesse(z) !== vorher) await this.aktion((x) => { abgleich.aufraeumen(x); }, f);
    }
  }

  async _allein(arbeit) {
    const leer = { ok: true, gesendet: "", antworten: 0, hinweise: [], fehler: "" };
    if (this._uebertraegt) return { ...leer, ok: false, fehler: "Die Übermittlung läuft bereits." };
    if (!this.z) return { ...leer, ok: false, fehler: "Keine Firma eingerichtet." };
    const firma = this.z.firma;
    this._uebertraegt = true;
    try {
      return await exklusiv(SPERRE_UEBERMITTLUNG, (lock) => (lock === null
        ? { ...leer, ok: false, anderes_fenster: true, fehler: "Die Übermittlung läuft bereits in einem anderen Fenster der App." }
        : arbeit(firma)), { ifAvailable: true });
    } finally {
      this._uebertraegt = false;
    }
  }

  async _uebertragen(firma) {
    const bericht = { ok: true, gesendet: "", antworten: 0, hinweise: [], fehler: "" };
    try {
      const ident = await this.ident(firma);
      const weg = this.weg(await this.speicher.lesen("firma", firma));
      const inst = ident.installation_id;
      // 1. Antworten abholen – ein Fehler hier verhindert das Senden nie
      try {
        for (const name of await weg.liste(inst, VOM_BUERO)) {
          const text = await weg.holen(inst, VOM_BUERO, name);
          try {
            const b = await this.aktion((z) => abgleich.antwortVerarbeiten(z, ident, text), firma);
            bericht.antworten += 1;
            bericht.hinweise.push(...b.fehler);
            for (const t of b.abgelehnt) bericht.hinweise.push(`Das Büro hat ein Paket abgewiesen: ${t}`);
            await weg.loeschen(inst, VOM_BUERO, name);
          } catch (e) {
            if (e instanceof WegFehler) throw e;
            const t = `Antwort ${name} nicht übernommen: ${e.message}`;
            bericht.hinweise.push(t);
            await this.aktion((z) => { z.antwort_fehler = t.slice(0, 500); protokoll(z, "antwort", "fehler", t); }, firma);
            try { await weg.verschieben(inst, VOM_BUERO, name, ABGELEHNT); } catch { await weg.loeschen(inst, VOM_BUERO, name); }
          }
        }
      } catch (e) {
        if (!(e instanceof WegFehler)) throw e;
        bericht.hinweise.push(`Antworten des Büros nicht abrufbar: ${e.message}`);
      }
      // 2. senden – ältere eigene Pakete ersetzt das neue vollständig
      const vorher = await weg.liste(inst, ZUM_BUERO);
      const erg = await this.aktion((z) => abgleich.buchungspaketErstellen(z, ident), firma);
      if (erg) {
        try {
          await weg.senden(inst, ZUM_BUERO, erg.name, erg.text);
        } catch (e) {
          await this.aktion((z) => abgleich.zugestelltVermerken(z, erg.paket_id, e.message), firma);
          throw e;
        }
        await this.aktion((z) => abgleich.zugestelltVermerken(z, erg.paket_id), firma);
        bericht.gesendet = erg.name;
        for (const alt of vorher) {
          if (alt !== erg.name) { try { await weg.loeschen(inst, ZUM_BUERO, alt); } catch { /* vom Büro gerade abgeholt */ } }
        }
      }
      await this.aktion((z) => {
        z.letzte_uebermittlung = zeit.utcIso();
        z.letzter_fehler = "";
        protokoll(z, "uebermittlung", "ok", berichtText(bericht));
      }, firma);
    } catch (e) {
      bericht.ok = false;
      bericht.fehler = e.message || String(e);
      try {
        await this.aktion((z) => {
          z.letzter_fehler = `${zeit.utcIso()} ${bericht.fehler}`;
          protokoll(z, "uebermittlung", "fehler", bericht.fehler);
        }, firma);
      } catch { /* Speicher nicht beschreibbar: Meldung genügt */ }
      if (!(e instanceof WegFehler) && !(e instanceof PaketFehler)) console.error(e);
    }
    return bericht;
  }

  // --- App-Sperre (PIN) --------------------------------------------------------------------------

  async pinGesetzt() { return Boolean(await this.speicher.lesen("app", "sperre")); }

  async pinSetzen(pin) {
    pin = String(pin || "");
    if (!/^\d+$/.test(pin) || pin.length < PIN_MIN) throw new Error(`Die PIN braucht mindestens ${PIN_MIN} Ziffern.`);
    const salz = k.zufall(16);
    const pruef = await k.pbkdf2(pin, salz, PIN_RUNDEN);
    await this.speicher.schreiben("app", "sperre", { salz: k.b64(salz), pruef: k.b64(pruef), runden: PIN_RUNDEN, fehlversuche: 0, warten_bis: 0 });
  }

  /** {ok} oder {ok: false, warten_s, rest, gesperrt}. */
  async pinPruefen(pin) {
    const s = await this.speicher.lesen("app", "sperre");
    if (!s) return { ok: true };
    const jetzt = zeit.jetzt().getTime();
    if (s.warten_bis && jetzt < s.warten_bis) return { ok: false, warten_s: Math.ceil((s.warten_bis - jetzt) / 1000), rest: SPERRE_AB - s.fehlversuche };
    const pruef = await k.pbkdf2(String(pin || ""), k.unb64(s.salz), s.runden);
    if (k.gleich(pruef, k.unb64(s.pruef))) {
      s.fehlversuche = 0;
      s.warten_bis = 0;
      await this.speicher.schreiben("app", "sperre", s);
      return { ok: true };
    }
    s.fehlversuche += 1;
    if (s.fehlversuche >= SPERRE_AB) {
      await this.sperren();
      return { ok: false, gesperrt: true, rest: 0 };
    }
    if (s.fehlversuche >= WARTEN_AB) s.warten_bis = jetzt + 30000 * 2 ** (s.fehlversuche - WARTEN_AB);
    await this.speicher.schreiben("app", "sperre", s);
    return { ok: false, warten_s: s.warten_bis ? Math.ceil((s.warten_bis - jetzt) / 1000) : 0, rest: SPERRE_AB - s.fehlversuche };
  }

  /** Nach zu vielen Fehlversuchen: Schlüssel und Zugänge löschen – das Handy muss im Büro neu
   *  eingerichtet werden. Die Buchungen bleiben im Speicher, lassen sich aber nicht mehr senden. */
  async sperren() {
    for (const f of await this.speicher.schluesselListe("firma")) {
      await this.speicher.loeschen("schluessel", f);
      // über aktion(): kein gleichzeitiges Zurückschreiben eines älteren Stands (Gegenprüfung N1)
      await this.aktion((z) => { z.token = ""; z.gesperrt = zeit.utcIso(); }, f);
    }
    await this.speicher.loeschen("app", "sperre");
    if (this.z) this.z = await this.speicher.lesen("firma", this.z.firma);
  }
}

/** Automatik: lohnt sich für diese Firma (Eintrag aus firmen()) gerade eine Übermittlung? */
export function faellig(f) {
  return f.offen > 0 || !f.letzte_uebermittlung || Math.abs(zeit.jetzt().getTime() - Date.parse(f.letzte_uebermittlung)) >= 60 * 1000;
}

export function berichtText(b) {
  const teile = [];
  if (b.gesendet) teile.push("Buchungen gesendet");
  if (b.antworten) teile.push(`${b.antworten} Antwort(en) des Büros übernommen`);
  if (!b.ok) return `Übermittlung fehlgeschlagen: ${b.fehler}` + (teile.length ? ` Bis dahin: ${teile.join(", ")}.` : "");
  return teile.join(", ") || "Nichts Neues zu übertragen.";
}
