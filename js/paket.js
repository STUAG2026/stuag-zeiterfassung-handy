// Paketformat wie module/austausch/paket.py (Protokoll 2):
//   {"format": "STUAG-Zeiterfassung-Paket", "version": 1,
//    "kopf": {paket_id, art, absender, empfaenger, erstellt, programmversion, mandant},
//    "verschluesselt": {eph, nonce, inhalt},   // AES-256-GCM, Kopf als AAD
//    "signatur": "…"}                           // ECDSA über Kopf (kompakt, sortiert) + inhalt

import * as k from "./krypto.js";
import { dumps } from "./pyjson.js";
import * as zeit from "./zeit.js";
import { VERSION } from "./version.js";

export const FORMAT = "STUAG-Zeiterfassung-Paket";
export const PROTOKOLL = 2;
export const ENDUNG = ".stzx";

export class PaketFehler extends Error {}

export function kopfBytes(kopf) { return k.utf8(dumps(kopf, { sortieren: true, kompakt: true })); }

/** Liefert {paket_id, text}. */
export async function bauen(ident, art, inhalt) {
  const kopf = {
    paket_id: k.neueId(),
    art,
    absender: ident.installation_id,
    empfaenger: ident.buero_id,
    erstellt: zeit.utcIso(),
    programmversion: VERSION,
  };
  if (ident.mandant) kopf.mandant = ident.mandant;
  const klar = await k.gzip(k.utf8(JSON.stringify({ ...inhalt, protokoll: PROTOKOLL })));
  const aad = kopfBytes(kopf);
  const teile = await k.verschluesseln(ident.buero_enc, klar, aad);
  const signatur = await k.signieren(ident.sig, k.verbinden(aad, k.utf8(teile.inhalt)));
  const datei = { format: FORMAT, version: 1, kopf, verschluesselt: teile, signatur };
  return { paket_id: kopf.paket_id, text: JSON.stringify(datei) };
}

export function kopfLesen(text) {
  let datei;
  try { datei = JSON.parse(text); } catch { throw new PaketFehler("Die Datei ist kein Paket von STUAG - Zeiterfassung."); }
  if (!datei || typeof datei !== "object" || datei.format !== FORMAT) throw new PaketFehler("Die Datei ist kein Paket von STUAG - Zeiterfassung.");
  return datei;
}

function neuer(version) {
  const eigen = Number(String(VERSION).split(".")[0]);
  const fremd = Number(String(version).split(".")[0]);
  return Number.isFinite(fremd) && fremd > eigen;
}

/** Prüft Signatur (nur das Büro ist Absender), Empfänger und Firma; entschlüsselt. */
export async function oeffnen(ident, text) {
  const datei = kopfLesen(text);
  const kopf = datei.kopf;
  const teile = datei.verschluesselt;
  const istText = (x) => typeof x === "string";
  if (!kopf || typeof kopf !== "object" || !teile || typeof teile !== "object" || !istText(datei.signatur)
      || !["paket_id", "art", "absender"].every((f) => istText(kopf[f]))
      || !istText(teile.inhalt) || !/^[\x00-\x7f]*$/.test(teile.inhalt)) {
    throw new PaketFehler("Das Paket ist beschädigt (unbekannter Aufbau).");
  }
  // 1.4.17 (Fable 1.4.17 D6): wie am PC zuerst die Firma, dann der Empfänger
  if (kopf.mandant !== undefined && kopf.mandant !== null && (!istText(kopf.mandant) || kopf.mandant !== ident.mandant)) {
    throw new PaketFehler(`Das Paket gehört zur Firma „${kopf.mandant}“, nicht zu „${ident.mandant}“.`);
  }
  if (kopf.empfaenger !== ident.installation_id) throw new PaketFehler("Das Paket ist für eine andere Installation bestimmt.");
  if (kopf.absender !== ident.buero_id) throw new PaketFehler("Der Absender des Pakets ist hier nicht registriert.");
  const aad = kopfBytes(kopf);
  if (!(await k.signaturPruefen(ident.buero_sig, k.verbinden(aad, k.utf8(teile.inhalt)), datei.signatur))) {
    throw new PaketFehler("Die Signatur des Pakets ist ungültig (verändert oder beschädigt).");
  }
  let inhalt;
  try {
    const klar = await k.entschluesseln(ident.enc, teile, aad);
    inhalt = JSON.parse(k.ausUtf8(await k.gunzip(klar)));
  } catch {
    throw new PaketFehler("Das Paket ist beschädigt.");
  }
  if (!inhalt || typeof inhalt !== "object" || Array.isArray(inhalt)) throw new PaketFehler("Das Paket ist beschädigt (unbekannter Inhalt).");
  if (neuer(kopf.programmversion)) throw new PaketFehler(`Das Paket stammt aus einer neueren Programmversion (${kopf.programmversion}) – bitte die App neu laden.`);
  return { kopf, inhalt };
}
