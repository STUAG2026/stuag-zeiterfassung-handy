// Eigener Empfangsdienst auf der NAS (1.5.0) wie wege.ServerWeg: der Dienst liefert auch diese App
// aus, App und Briefkasten haben dieselbe Adresse. Der Schlüssel öffnet nur das Postfach dieses
// Handys; das Büro legt ihn beim Einrichten an.

import { HttpWeg, WegFehler, NAME, fachPruefen } from "./weg.js";

/** Herkunft (https://name) einer Adresse; http nur am eigenen PC (Tests). */
export function serverHerkunft(adresse) {
  let u;
  try { u = new URL(adresse); } catch { throw new WegFehler("Ungültige Adresse des Briefkastens."); }
  if (u.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(u.hostname)) {
    throw new WegFehler("Die Adresse des Briefkastens muss mit https:// beginnen.");
  }
  return u.origin;
}

export class ServerWeg extends HttpWeg {
  constructor({ adresse, token, wartezeit }) {
    super({ dienst: "Briefkasten", token, wartezeit });
    serverHerkunft(adresse);
    this.adresse = adresse.replace(/\/+$/, "");
  }

  _url(inst, fach, name) {
    fachPruefen(inst, fach, name);
    return `${this.adresse}/api/v1/fach/${inst}/${fach}` + (name !== undefined ? `/${name}` : "");
  }

  _ok(a, was, erlaubt = [200, 201, 204]) {
    if (erlaubt.includes(a.status)) return a;
    if (a.status === 507) throw new WegFehler(`${was}: Das Postfach dieses Handys ist voll – bitte im Büro melden.`);
    throw this._fehler(a, was);
  }

  async _json(a, was) {
    this._ok(a, was);
    let daten = null;
    try { daten = await a.json(); } catch { /* unten */ }
    if (!daten || typeof daten !== "object") throw new WegFehler(`${was}: Unter dieser Adresse antwortet kein Briefkasten.`);
    return daten;
  }

  async liste(inst, fach) {
    const { dateien } = await this._json(await this._anfrage("GET", this._url(inst, fach)), "Abholen");
    if (!Array.isArray(dateien)) throw new WegFehler("Abholen: Unter dieser Adresse antwortet kein Briefkasten.");
    return dateien.filter((n) => NAME.test(n) && !n.startsWith(".")).sort();
  }

  async holen(inst, fach, name) {
    return this._ok(await this._anfrage("GET", this._url(inst, fach, name)), "Abholen").text();
  }

  async senden(inst, fach, name, text) {
    this._ok(await this._anfrage("PUT", this._url(inst, fach, name), { body: text, kopf: { "Content-Type": "application/octet-stream" } }), "Senden");
  }

  async loeschen(inst, fach, name) {
    this._ok(await this._anfrage("DELETE", this._url(inst, fach, name)), "Löschen", [200, 204, 404]);
  }

  async verbindungTesten() {
    await this._json(await this._anfrage("GET", `${this.adresse}/api/v1/zugang`), "Verbindungstest");
    return "Briefkasten erreichbar, Zugang gültig.";
  }
}
