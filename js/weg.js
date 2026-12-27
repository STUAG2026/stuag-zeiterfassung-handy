// Grundlage der Übertragungswege (GitHub-Briefkasten, eigener Server auf der NAS): Fächer
// <Installation>/zum_buero | vom_buero | abgelehnt. Die Pakete sind verschlüsselt und signiert;
// der Weg muss nur zustellen.

export const ZUM_BUERO = "zum_buero";
export const VOM_BUERO = "vom_buero";
export const ABGELEHNT = "abgelehnt";
export const NAME = /^[A-Za-z0-9_.-]{1,120}$/;
const ID = /^[A-Za-z0-9-]{1,40}$/;
// 1.4.1: längste Wartezeit je Anfrage; 1.4.2 (Fable C2): Schreiben (PUT/DELETE, samt Hochladen
// des Pakets) bekommt mehr Zeit als Lesen
export const WARTEZEIT_MS = { lesen: 90000, schreiben: 240000 };

export class WegFehler extends Error {}

/** 403 wegen Ratenbegrenzung („x-ratelimit-remaining: 0“ oder „retry-after“), nicht wegen Zugang. */
export function istBegrenzt(kopf) {
  return kopf.get("x-ratelimit-remaining") === "0" || !!kopf.get("retry-after");
}

export function fachPruefen(inst, fach, name) {
  if (!ID.test(inst) || ![ZUM_BUERO, VOM_BUERO, ABGELEHNT].includes(fach)) throw new WegFehler("Ungültiges Postfach.");
  if (name !== undefined && (!NAME.test(name) || name.startsWith("."))) throw new WegFehler("Ungültiger Dateiname.");
}

export class HttpWeg {
  constructor({ dienst, token, wartezeit = WARTEZEIT_MS }) {
    this.dienst = dienst; // Name in den Meldungen
    this.token = token || "";
    this.wartezeit = { ...WARTEZEIT_MS, ...wartezeit }; // Fable 1.4.2 D3: fehlende Werte ergänzen
  }

  async _anfrage(methode, url, { body, kopf = {} } = {}) {
    if (!this.token) throw new WegFehler("Kein Zugang eingetragen (Übermittlung → Zugang).");
    let antwort;
    // 1.4.1 (offener Punkt der Fable-Prüfung 1.4.0): eine hängende Verbindung bricht nach
    // der Wartezeit ab, statt die Übermittlung endlos zu blockieren
    const schreiben = methode === "PUT" || methode === "DELETE";
    const abbruch = new AbortController();
    const uhr = setTimeout(() => abbruch.abort(), schreiben ? this.wartezeit.schreiben : this.wartezeit.lesen);
    const zeitAus = () => new WegFehler(schreiben
      ? `${this.dienst} antwortet nicht oder die Verbindung ist zu langsam (Zeitüberschreitung) – später erneut versuchen.`
      : `${this.dienst} antwortet nicht (Zeitüberschreitung) – später erneut versuchen.`);
    try {
      antwort = await fetch(url, {
        signal: abbruch.signal,
        method: methode,
        cache: "no-store",
        headers: { Authorization: `Bearer ${this.token}`, ...kopf },
        body,
      });
      // Inhalt noch innerhalb der Wartezeit vollständig lesen (Fable 1.4.1 C1): ein später
      // Abbruch beim Lesen wäre sonst kein WegFehler und bräche die ganze Übermittlung ab
      const leer = [101, 204, 205, 304].includes(antwort.status);
      const inhalt = leer ? null : await antwort.arrayBuffer();
      antwort = new Response(inhalt, { status: antwort.status, statusText: antwort.statusText, headers: antwort.headers });
    } catch (e) {
      if (abbruch.signal.aborted) throw zeitAus();
      throw new WegFehler(`Keine Verbindung (offline oder ${this.dienst} nicht erreichbar).`);
    } finally {
      clearTimeout(uhr);
    }
    // 1.4.4 (Fable-Gesamtprüfung Teil 2, D2): Ratenbegrenzung kommt bei GitHub auch als 403
    if (antwort.status === 429 || (antwort.status === 403 && istBegrenzt(antwort.headers))) {
      throw new WegFehler(`Zu viele Anfragen – ${this.dienst} begrenzt vorübergehend. Später erneut versuchen.`);
    }
    if (antwort.status === 401 || antwort.status === 403) throw new WegFehler("Zugang abgelehnt – Zugang prüfen oder erneuern.");
    return antwort;
  }

  _fehler(antwort, was) {
    if (antwort.status === 404) return new WegFehler(`${was}: Briefkasten nicht gefunden oder kein Zugriff.`);
    return new WegFehler(`${was}: ${this.dienst} antwortet ${antwort.status}.`);
  }

  async verschieben(inst, fach, name, nach) {
    const text = await this.holen(inst, fach, name);
    await this.senden(inst, nach, name, text);
    await this.loeschen(inst, fach, name);
  }
}
