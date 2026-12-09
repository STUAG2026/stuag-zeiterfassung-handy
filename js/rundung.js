// Abrechnungstakt wie module/rundung.py: je Tätigkeit minutengenau oder 5/10/15/30/60 Minuten,
// jede begonnene Einheit zählt ganz; ab 1.3.8 (TAG_ZUSAMMEN_AB) je Mitarbeiter, Tag, Projekt,
// Tätigkeit und Verrechenbarkeit zusammen gerundet und in zeitlicher Reihenfolge zugeteilt.
// Pausen werden nie gerundet; Beginn, Ende und Minuten bleiben die erfasste Zeit.

import { taetigkeit } from "./stamm.js";

export const EINHEITEN = [1, 5, 10, 15, 30, 60];
export const TAG_ZUSAMMEN_AB = "2026-12-09";

export function verlauf(roh) {
  let d;
  try { d = roh ? JSON.parse(roh) : []; } catch { return []; }
  const out = [];
  if (Array.isArray(d)) {
    for (const e of d) {
      if (Array.isArray(e) && e.length === 2 && typeof e[0] === "string"
          && typeof e[1] === "number" && EINHEITEN.includes(e[1])) out.push([e[0].slice(0, 10), e[1]]);
    }
  }
  return out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));
}

export function einheit(roh, tag) {
  const t = (tag || "9999-12-31").slice(0, 10);
  let gilt = 1;
  for (const [ab, e] of verlauf(roh)) if (ab <= t) gilt = e;
  return gilt;
}

export function aufrunden(minuten, takt) {
  if (takt <= 1 || minuten <= 0) return minuten;
  return Math.ceil(minuten / takt) * takt;
}

export function zuteilen(minuten, takt) {
  const out = [];
  let bisher = 0;
  for (const m0 of minuten) {
    const m = Math.max(0, Math.trunc(m0 || 0));
    out.push(aufrunden(bisher + m, takt) - aufrunden(bisher, takt));
    bisher += m;
  }
  return out;
}

/** Sortierschlüssel eines Beginns: Zeitpunkt in ganzen Sekunden, unlesbar oder leer zuerst.
 *  1.4.2 (Fable C3): gleich wie das Büro (`rundung._zeitpunkt`, auf Sekunden, unlesbar = leer). */
export function zeitpunkt(beginn) {
  const t = beginn ? Date.parse(beginn) : NaN;
  return Number.isNaN(t) ? -Infinity : Math.floor(t / 1000);
}

const schluessel = (mid, tag, pid, tid, verr) => JSON.stringify([mid || "", tag.slice(0, 10), pid || "", tid || "", Boolean(verr)]);

export class Takte {
  constructor(z) {
    this.z = z;
  }

  takt(taetigkeitId, tag) {
    const t = taetigkeit(this.z, taetigkeitId);
    return t && t.rundung ? einheit(t.rundung, tag) : 1;
  }

  zusammen(taetigkeitId, tag) {
    return Boolean(tag) && tag.slice(0, 10) >= TAG_ZUSAMMEN_AB && this.takt(taetigkeitId, tag) > 1;
  }

  _tag(k) {
    // Teilstücke eines Schlüssels aus den Buchungen am Handy, nach Beginn sortiert
    const teile = [];
    for (const b of Object.values(this.z.buchungen)) {
      if (b.typ !== "arbeit" || b.storniert || !b.datum) continue;
      if (schluessel(b.mitarbeiter_id, b.datum, b.projekt_id, b.taetigkeit_id, b.verrechenbar) === k) {
        // 1.4.1 (C5): nach dem Zeitpunkt sortieren, nicht nach dem ISO-Text mit Versatz
        teile.push([zeitpunkt(b.beginn), b.id, b.minuten]);
      }
    }
    teile.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1));
    return teile;
  }

  /** Gezählte Minuten einer Buchung. */
  buchung(b) {
    if (b.typ !== "arbeit" || b.storniert) return b.minuten; // 1.4.1 (C3): Stornos wie erfasst
    if (!b.datum || !this.zusammen(b.taetigkeit_id, b.datum)) {
      return aufrunden(b.minuten, this.takt(b.taetigkeit_id, b.datum));
    }
    const k = schluessel(b.mitarbeiter_id, b.datum, b.projekt_id, b.taetigkeit_id, b.verrechenbar);
    const teile = this._tag(k);
    const werte = zuteilen(teile.map((t) => t[2]), this.takt(b.taetigkeit_id, b.datum));
    const i = teile.findIndex((t) => t[1] === b.id);
    return i < 0 ? aufrunden(b.minuten, this.takt(b.taetigkeit_id, b.datum)) : werte[i];
  }

  /** Gezählte Minuten einer laufenden Arbeit (letztes Teilstück des Tages). */
  laufend(lf, minuten, tag) {
    if (lf.typ === "pause") return minuten;
    const takt = this.takt(lf.taetigkeit_id, tag);
    if (!this.zusammen(lf.taetigkeit_id, tag)) return aufrunden(minuten, takt);
    const k = schluessel(this.z.mitarbeiter_id, tag, lf.projekt_id, lf.taetigkeit_id, lf.verrechenbar);
    const bisher = this._tag(k).reduce((s, t) => s + Math.max(0, t[2]), 0);
    return aufrunden(bisher + Math.max(0, minuten), takt) - aufrunden(bisher, takt);
  }
}
