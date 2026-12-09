// GitHub-Briefkasten wie wege.GitHubWeg: privates Repository, Contents-API, Fächer
// <FIRMA>/<Installation>/zum_buero | vom_buero | abgelehnt. Die Pakete sind verschlüsselt und
// signiert; der Weg muss nur zustellen. Der Token gilt nur für den Briefkasten.

import { b64, utf8 } from "./krypto.js";

export const ZUM_BUERO = "zum_buero";
export const VOM_BUERO = "vom_buero";
export const ABGELEHNT = "abgelehnt";
const NAME = /^[A-Za-z0-9_.-]{1,120}$/;
const ID = /^[A-Za-z0-9-]{1,40}$/;
const FIRMA = /^[A-Z][A-Z0-9]{1,9}$/;
// 1.4.1: längste Wartezeit je Anfrage an GitHub; 1.4.2 (Fable C2): Schreiben (PUT/DELETE, samt
// Hochladen des Pakets) bekommt mehr Zeit als Lesen
export const WARTEZEIT_MS = { lesen: 90000, schreiben: 240000 };

export class WegFehler extends Error {}

/** 403 wegen Ratenbegrenzung („x-ratelimit-remaining: 0“ oder „retry-after“), nicht wegen Zugang. */
export function istBegrenzt(kopf) {
  return kopf.get("x-ratelimit-remaining") === "0" || !!kopf.get("retry-after");
}

export class GitHubWeg {
  constructor({ repo, token, zweig = "main", firma, api = "https://api.github.com", wartezeit = WARTEZEIT_MS }) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) throw new WegFehler("Repository als „Konto/Name“ angeben.");
    if (!FIRMA.test(firma || "")) throw new WegFehler("Ungültiges Firmenkürzel.");
    this.repo = repo;
    this.token = token || "";
    this.zweig = zweig;
    this.firma = firma;
    this.api = api.replace(/\/$/, "");
    this.wartezeit = { ...WARTEZEIT_MS, ...wartezeit }; // Fable 1.4.2 D3: fehlende Werte ergänzen
  }

  _pfad(inst, fach, name) {
    if (!ID.test(inst) || ![ZUM_BUERO, VOM_BUERO, ABGELEHNT].includes(fach)) throw new WegFehler("Ungültiges Postfach.");
    if (name !== undefined && (!NAME.test(name) || name.startsWith("."))) throw new WegFehler("Ungültiger Dateiname.");
    return [this.firma, inst, fach, ...(name !== undefined ? [name] : [])].join("/");
  }

  _url(pfad, mitRef = true) {
    return `${this.api}/repos/${this.repo}/contents/${pfad}` + (mitRef ? `?ref=${encodeURIComponent(this.zweig)}` : "");
  }

  async _anfrage(methode, url, { body, accept } = {}) {
    if (!this.token) throw new WegFehler("Kein GitHub-Zugang eingetragen (Übermittlung → Zugang).");
    let antwort;
    // 1.4.1 (offener Punkt der Fable-Prüfung 1.4.0): eine hängende Verbindung bricht nach
    // der Wartezeit ab, statt die Übermittlung endlos zu blockieren
    const schreiben = methode === "PUT" || methode === "DELETE";
    const abbruch = new AbortController();
    const uhr = setTimeout(() => abbruch.abort(), schreiben ? this.wartezeit.schreiben : this.wartezeit.lesen);
    const zeitAus = () => new WegFehler(schreiben
      ? "GitHub antwortet nicht oder die Verbindung ist zu langsam (Zeitüberschreitung) – später erneut versuchen."
      : "GitHub antwortet nicht (Zeitüberschreitung) – später erneut versuchen.");
    try {
      antwort = await fetch(url, {
        signal: abbruch.signal,
        method: methode,
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: accept || "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      // Inhalt noch innerhalb der Wartezeit vollständig lesen (Fable 1.4.1 C1): ein später
      // Abbruch beim Lesen wäre sonst kein WegFehler und bräche die ganze Übermittlung ab
      const leer = [101, 204, 205, 304].includes(antwort.status);
      const inhalt = leer ? null : await antwort.arrayBuffer();
      antwort = new Response(inhalt, { status: antwort.status, statusText: antwort.statusText, headers: antwort.headers });
    } catch (e) {
      if (abbruch.signal.aborted) throw zeitAus();
      throw new WegFehler("Keine Verbindung (offline oder GitHub nicht erreichbar).");
    } finally {
      clearTimeout(uhr);
    }
    // 1.4.4 (Fable-Gesamtprüfung Teil 2, D2): Ratenbegrenzung kommt bei GitHub auch als 403
    if (antwort.status === 429 || (antwort.status === 403 && istBegrenzt(antwort.headers))) {
      throw new WegFehler("Zu viele Anfragen – GitHub begrenzt vorübergehend. Später erneut versuchen.");
    }
    if (antwort.status === 401 || antwort.status === 403) throw new WegFehler("Zugang abgelehnt – GitHub-Zugang prüfen oder erneuern.");
    return antwort;
  }

  _fehler(antwort, was) {
    if (antwort.status === 404) return new WegFehler(`${was}: Briefkasten nicht gefunden oder kein Zugriff.`);
    return new WegFehler(`${was}: GitHub antwortet ${antwort.status}.`);
  }

  async _sha(pfad) {
    const a = await this._anfrage("GET", this._url(pfad));
    if (a.status === 404) return null;
    if (a.status !== 200) throw this._fehler(a, "Abfrage");
    return (await a.json()).sha || null;
  }

  async liste(inst, fach) {
    const a = await this._anfrage("GET", this._url(this._pfad(inst, fach)));
    if (a.status === 404) {
      if (!(await this._repoDa())) throw this._fehler(a, "Abholen");
      return [];
    }
    if (a.status !== 200) throw this._fehler(a, "Abholen");
    const liste = await a.json();
    if (!Array.isArray(liste)) return [];
    return liste.filter((e) => e.type === "file" && NAME.test(e.name) && !e.name.startsWith(".")).map((e) => e.name).sort();
  }

  async _repoDa() {
    const a = await this._anfrage("GET", `${this.api}/repos/${this.repo}`);
    return a.status === 200;
  }

  async holen(inst, fach, name) {
    const a = await this._anfrage("GET", this._url(this._pfad(inst, fach, name)), { accept: "application/vnd.github.raw+json" });
    if (a.status !== 200) throw this._fehler(a, "Abholen");
    return a.text();
  }

  async senden(inst, fach, name, text) {
    const pfad = this._pfad(inst, fach, name);
    const body = { message: `${fach} ${name}`, branch: this.zweig, content: b64(utf8(text)) };
    let a = await this._anfrage("PUT", this._url(pfad, false), { body });
    if (a.status === 422) { // existiert schon (Wiederholung) → überschreiben
      const sha = await this._sha(pfad);
      if (sha) a = await this._anfrage("PUT", this._url(pfad, false), { body: { ...body, sha } });
    }
    if (a.status !== 200 && a.status !== 201) throw this._fehler(a, "Senden");
  }

  async loeschen(inst, fach, name) {
    const pfad = this._pfad(inst, fach, name);
    const sha = await this._sha(pfad);
    if (!sha) return;
    const a = await this._anfrage("DELETE", this._url(pfad, false), { body: { message: `übernommen ${name}`, sha, branch: this.zweig } });
    if (a.status !== 200 && a.status !== 404) throw this._fehler(a, "Löschen");
  }

  async verschieben(inst, fach, name, nach) {
    const text = await this.holen(inst, fach, name);
    await this.senden(inst, nach, name, text);
    await this.loeschen(inst, fach, name);
  }

  async verbindungTesten() {
    const a = await this._anfrage("GET", `${this.api}/repos/${this.repo}`);
    if (a.status !== 200) throw this._fehler(a, "Verbindungstest");
    const info = await a.json();
    if (info.private === false) throw new WegFehler("Der Briefkasten ist öffentlich – nur ein privates Repository verwenden.");
    const rechte = info.permissions || {};
    if (Object.keys(rechte).length && !rechte.push) throw new WegFehler("Der Zugang hat keine Schreibrechte auf den Briefkasten.");
    return `Briefkasten ${this.repo} erreichbar (privat).`;
  }
}
