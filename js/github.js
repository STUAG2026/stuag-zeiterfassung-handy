// GitHub-Briefkasten wie wege.GitHubWeg: privates Repository, Contents-API, Fächer
// <FIRMA>/<Installation>/zum_buero | vom_buero | abgelehnt. Der Token gilt nur für den Briefkasten.

import { b64, utf8 } from "./krypto.js";
import { HttpWeg, WegFehler, NAME, fachPruefen } from "./weg.js";

const FIRMA = /^[A-Z][A-Z0-9]{1,9}$/;

export class GitHubWeg extends HttpWeg {
  constructor({ repo, token, zweig = "main", firma, api = "https://api.github.com", wartezeit }) {
    super({ dienst: "GitHub", token, wartezeit });
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) throw new WegFehler("Repository als „Konto/Name“ angeben.");
    if (!FIRMA.test(firma || "")) throw new WegFehler("Ungültiges Firmenkürzel.");
    this.repo = repo;
    this.zweig = zweig;
    this.firma = firma;
    this.api = api.replace(/\/$/, "");
  }

  _pfad(inst, fach, name) {
    fachPruefen(inst, fach, name);
    return [this.firma, inst, fach, ...(name !== undefined ? [name] : [])].join("/");
  }

  _url(pfad, mitRef = true) {
    return `${this.api}/repos/${this.repo}/contents/${pfad}` + (mitRef ? `?ref=${encodeURIComponent(this.zweig)}` : "");
  }

  _anfrage(methode, url, { body, accept } = {}) {
    return super._anfrage(methode, url, {
      body: body ? JSON.stringify(body) : undefined,
      kopf: {
        Accept: accept || "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
    });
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
