// Oberfläche der Handy-App: Einrichtung, App-Sperre, Heute (Stoppuhr, Tagesliste), Formular
// (Start, Wechseln, Nachtragen, Bearbeiten, Telefonat zuordnen), Klärung, Übermittlung.
// Alle Inhalte werden als Text gesetzt (kein innerHTML mit Daten).

import { Handy, EinrichtungFehler, codeAus, faellig } from "./kern.js";
import { IdbSpeicher } from "./speicher.js";
import * as dienst from "./dienst.js";
import * as stamm from "./stamm.js";
import * as zeit from "./zeit.js";
import * as abgleich from "./abgleich.js";
import { Takte } from "./rundung.js";
import { VERSION } from "./version.js";
import { ARTEN_TEXT } from "./journal.js";

const SPERRE_NACH_MS = 5 * 60 * 1000;
const ABGLEICH_ALLE_MS = 15 * 60 * 1000;
const NACH_AKTION_MS = 3000;
const UPDATE_ALLE_MS = 60 * 60 * 1000;
const HINWEIS_RUHE_MS = 700;

const $ = (sel) => document.querySelector(sel);

/** Element mit Text und Eigenschaften bauen. */
function el(tag, eigenschaften = {}, ...kinder) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(eigenschaften)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "text") e.textContent = v;
    else if (k === "klasse") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const kind of kinder) if (kind !== null && kind !== undefined && kind !== false) e.append(kind);
  return e;
}

const app = {
  handy: null,
  ansicht: "",
  tag: zeit.heute(),
  form: null, // {modus, buchung}
  einrichtCode: "",
  verstecktSeit: 0,
  entsperrt: false,
  abgleichTimer: null,
  uebertraegt: false,
  ergebnisMelden: false,
  uhrTimer: null,
  infoGezeigt: new Set(), // Firmen, deren Mitarbeiterinformation seit dem Start gezeigt wurde
};

// --- Meldungen --------------------------------------------------------------------------------------

let meldungTimer = null;
function melden(text, fehler = false) {
  const m = $("#meldung");
  m.textContent = text;
  m.className = fehler ? "meldung fehler" : "meldung";
  m.hidden = false;
  clearTimeout(meldungTimer);
  meldungTimer = setTimeout(() => { m.hidden = true; }, fehler ? 7000 : 3500);
}

const SPERR_TEXT = "Zu viele PIN-Fehlversuche: Die Schlüssel dieses Handys wurden gelöscht, die Buchungen sind noch da. "
  + "Bitte den BISHERIGEN Einrichtungscode mit seinem Einmalpasswort erneut eingeben – das stellt die Schlüssel wieder her. "
  + "Ein neuer Code vom Büro beginnt dagegen neu; nicht übermittelte Buchungen gingen dabei verloren.";

/** Fehlertext auf Deutsch – Meldungen des Browsers kommen sonst oft auf Englisch. */
function fehlerText(e) {
  const name = e && e.name;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Der Zugriff wurde nicht erlaubt. Bitte Kamera bzw. Zwischenablage in den Einstellungen des Browsers für diese App freigeben – oder den Code von Hand einfügen.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Keine Kamera gefunden.";
  if (name === "NotReadableError") return "Die Kamera wird gerade von einer anderen App benutzt.";
  if (name === "QuotaExceededError") return "Der Speicher des Handys ist voll. Bitte Platz schaffen und erneut versuchen.";
  if (name === "InvalidStateError" || name === "UnknownError") return "Der Speicher des Browsers ist gerade nicht erreichbar. Bitte die App schließen und neu öffnen.";
  return e && e.message ? e.message : String(e);
}

async function ausfuehren(arbeit, { erfolg = "" } = {}) {
  try {
    const r = await arbeit();
    if (erfolg) melden(erfolg);
    return r;
  } catch (e) {
    if (e instanceof dienst.KlaerungNoetig) {
      melden(e.message, true);
      klaerenZeigen();
      return undefined;
    }
    if (!(e instanceof dienst.Fehler) && !(e instanceof EinrichtungFehler)) console.error(e);
    melden(fehlerText(e), true);
    return undefined;
  }
}

// --- Ansichten ------------------------------------------------------------------------------------

/** Erste Ansicht nach Entsperren, Einrichten oder Firmenwechsel. 1.4.3: wie der PC beim Start –
 *  eine noch nicht bestätigte Mitarbeiterinformation einmal je Start und Firma zeigen („Später“
 *  erlaubt, der Hinweis bleibt unter „Heute“). */
function startAnsicht() {
  const zz = app.handy && app.handy.z;
  if (zz && stamm.infoOffen(zz) && !app.infoGezeigt.has(zz.firma)) {
    app.infoGezeigt.add(zz.firma);
    zeigen("info");
  } else {
    zeigen("heute");
  }
}

function zeigen(name) {
  app.ansicht = name;
  for (const s of document.querySelectorAll("section.ansicht")) s.hidden = s.id !== `ansicht-${name}`;
  const mitLeiste = ["heute", "formular", "klaeren", "uebermittlung", "info"].includes(name) && app.entsperrt;
  $("#leiste").hidden = !mitLeiste;
  $("#kopf").hidden = !mitLeiste;
  for (const b of document.querySelectorAll("#leiste button")) {
    const ziel = b.dataset.ziel;
    b.classList.toggle("aktiv", ziel === name || (ziel === "nachtrag" && name === "formular" && app.form && app.form.modus === "nachtrag"));
  }
  window.scrollTo(0, 0);
  if (name === "heute") heuteZeichnen();
  if (name === "uebermittlung") uebermittlungZeichnen();
  if (name === "info") infoZeichnen();
  kopfZeichnen();
}

// --- Information zur Datenverarbeitung (1.4.3) ---------------------------------------------------

function infoZeichnen() {
  const zz = z();
  const i = stamm.info(zz);
  const text = $("#info-text");
  text.replaceChildren();
  if (!i) {
    $("#info-status").textContent = "Das Büro hat noch keine Information zur Datenverarbeitung geschickt. Sie kommt mit der nächsten Übermittlung.";
    $("#info-gelesen").hidden = true;
    $("#info-spaeter").textContent = "Zurück";
    return;
  }
  text.append(stamm.infoKnoten(i.html));
  const b = zz.info_bestaetigt;
  const bestaetigt = b && b.version === i.version;
  $("#info-status").textContent = bestaetigt
    ? `Fassung ${i.version} – Erhalt bestätigt am ${zeit.zeitpunktText(zeit.ausIso(b.zeit))}.`
    : `Fassung ${i.version} – bitte lesen und mit „Gelesen“ bestätigen.`;
  $("#info-gelesen").hidden = bestaetigt;
  $("#info-spaeter").textContent = bestaetigt ? "Zurück" : "Später";
}

function infoVerbinden() {
  $("#info-gelesen").addEventListener("click", async () => {
    const i = stamm.info(z());
    if (!i) return;
    await aktion((zz) => {
      zz.info_bestaetigt = { version: i.version, zeit: zeit.utcIso() };
      dienst.protokoll(zz, "datenschutz", "ok", `Information zur Datenverarbeitung, Fassung ${i.version}, gelesen.`);
    }, "Danke – Erhalt bestätigt.");
    zeigen("heute");
  });
  $("#info-spaeter").addEventListener("click", () => zeigen("heute"));
}

function z() { return app.handy.z; }

// --- Start ----------------------------------------------------------------------------------------

async function start() {
  if (!window.isSecureContext || !window.crypto || !crypto.subtle || !window.indexedDB || typeof CompressionStream === "undefined") {
    $("#fehlt-text").textContent = "Dieser Browser kann die App nicht ausführen. Bitte einen aktuellen Browser verwenden (Android: Chrome, iPhone: Safari ab iOS 16.4) und die App über https öffnen.";
    zeigen("fehlt");
    return;
  }
  codeAusAdresse();
  serviceWorker();
  app.handy = new Handy(new IdbSpeicher(), { api: testBriefkasten(), herkunft: location.origin });
  try {
    await app.handy.laden();
  } catch (e) {
    $("#fehlt-text").textContent = e.message;
    zeigen("fehlt");
    return;
  }
  ereignisseVerbinden();
  if (!app.handy.z) {
    einrichtenZeigen();
  } else if (!(await app.handy.pinGesetzt())) {
    if (app.handy.z.gesperrt) einrichtenZeigen();
    else pinSetzenZeigen(false);
  } else {
    sperreZeigen();
  }
}

/** Nur für die automatischen Tests am eigenen PC (http://127.0.0.1/…?api=test): Briefkasten des
 *  Testservers statt GitHub. Auf GitHub Pages nie wirksam (anderer Rechnername). */
function testBriefkasten() {
  const lokal = ["127.0.0.1", "localhost"].includes(location.hostname);
  return lokal && new URLSearchParams(location.search).get("api") === "test" ? `${location.origin}/gh` : undefined;
}

/** Code aus dem Link (#e=…) übernehmen und aus der Adresse entfernen. */
function codeAusAdresse() {
  const h = location.hash || "";
  if (h.startsWith("#e=")) {
    try { app.einrichtCode = codeAus(h); } catch { app.einrichtCode = ""; }
    history.replaceState(null, "", location.pathname + location.search);
  }
}

function serviceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Beim allerersten Start übernimmt der Service Worker die Seite ohne Neuladen; neu geladen wird
  // nur nach „Jetzt aktualisieren“ (sonst ginge z. B. der Einrichtungscode aus dem Link verloren).
  const hatteVersion = Boolean(navigator.serviceWorker.controller);
  let hinweisSeit = 0;
  navigator.serviceWorker.register("sw.js").then((reg) => {
    const pruefen = () => {
      const hinweis = $("#neue-version");
      if (!reg.waiting || !navigator.serviceWorker.controller || !hinweis.hidden) return;
      hinweis.hidden = false;
      hinweisSeit = Date.now();
    };
    pruefen();
    reg.addEventListener("updatefound", () => {
      const neu = reg.installing;
      if (neu) neu.addEventListener("statechange", () => { if (neu.state === "installed") pruefen(); });
    });
    $("#neu-laden").addEventListener("click", () => {
      // eben erst erschienen: der Finger galt dem, was darunter liegt – nicht neu laden
      if (Math.abs(Date.now() - hinweisSeit) < HINWEIS_RUHE_MS) return;
      app.aktualisieren = true;
      if (reg.waiting) reg.waiting.postMessage("aktivieren");
    });
    // 1.4.24: beim Öffnen und beim Zurückkehren selbst nach einer neuen Fassung sehen (höchstens
    // stündlich) – der Browser prüft sonst erst irgendwann, eine offen gelassene App gar nicht
    let geprueft = 0;
    const nachsehen = () => {
      if (document.hidden || Date.now() - geprueft < UPDATE_ALLE_MS) return;
      geprueft = Date.now();
      reg.update().catch(() => { geprueft = 0; }); // ohne Netz: beim nächsten Mal
    };
    if (hatteVersion) nachsehen();
    document.addEventListener("visibilitychange", nachsehen);
    setInterval(nachsehen, 5 * 60 * 1000);
  }).catch(() => { /* ohne Offline-Betrieb weiter */ });
  let neuGeladen = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (neuGeladen || !(hatteVersion || app.aktualisieren)) return;
    neuGeladen = true;
    location.reload();
  });
}

function ereignisseVerbinden() {
  document.addEventListener("visibilitychange", async () => {
    if (document.hidden) {
      app.verstecktSeit = Date.now();
      return;
    }
    if (app.entsperrt && app.verstecktSeit && Date.now() - app.verstecktSeit > SPERRE_NACH_MS && (await app.handy.pinGesetzt())) {
      sperreZeigen();
      return;
    }
    // ein anderes Fenster der App (z. B. Chrome-Tab neben der installierten App) kann gebucht haben
    try { await app.handy.neuLesen(); } catch { /* Anzeige bleibt; Aktionen lesen ohnehin neu */ }
    if (app.entsperrt) {
      app.tag = app.tag || zeit.heute();
      if (app.ansicht === "heute") heuteZeichnen();
      abgleichenLeise();
    }
  });
  window.addEventListener("online", () => abgleichenLeise());
  for (const b of document.querySelectorAll("#leiste button")) {
    b.addEventListener("click", () => {
      const ziel = b.dataset.ziel;
      if (ziel === "nachtrag") formularZeigen("nachtrag");
      else zeigen(ziel);
    });
  }
  $("#kopf-firma").addEventListener("click", () => zeigen("uebermittlung"));
  $("#kopf-status").addEventListener("click", () => zeigen("uebermittlung"));
  einrichtenVerbinden();
  pinVerbinden();
  heuteVerbinden();
  formularVerbinden();
  klaerenVerbinden();
  uebermittlungVerbinden();
  infoVerbinden();
}

// --- Einrichtung ----------------------------------------------------------------------------------

const istIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const istEigenstaendig = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function einrichtenZeigen(zurueck = false) {
  $("#einr-code").value = app.einrichtCode || "";
  $("#einr-passwort").value = "";
  // iPhone in Safari: nur Code kopieren – eingerichtet wird in der App vom Home-Bildschirm. Safari und
  // App speichern getrennt; zwei Einrichtungen mit demselben Code führen zu doppelten Nummern.
  const iosBrowser = istIos() && !istEigenstaendig();
  $("#ios-hinweis").hidden = !iosBrowser;
  $("#einr-los").hidden = iosBrowser;
  $("#einr-passwort").hidden = iosBrowser;
  $("label[for=einr-passwort]").hidden = iosBrowser;
  $("#code-kopieren").hidden = !app.einrichtCode;
  $("#code-scannen").hidden = !("BarcodeDetector" in window);
  $("#einr-zurueck").hidden = !zurueck;
  zeigen("einrichten");
}

let scanLauf = null;

function einrichtenVerbinden() {
  $("#code-kopieren").addEventListener("click", () => ausfuehren(async () => {
    await navigator.clipboard.writeText(app.einrichtCode);
  }, { erfolg: "Code kopiert. Jetzt die App vom Home-Bildschirm öffnen und dort einfügen." }));
  $("#code-einfuegen").addEventListener("click", () => ausfuehren(async () => {
    const t = await navigator.clipboard.readText();
    $("#einr-code").value = t.trim();
  }));
  $("#code-scannen").addEventListener("click", () => ausfuehren(scannen));
  $("#scanner-stopp").addEventListener("click", scannenBeenden);
  $("#einr-zurueck").addEventListener("click", () => zeigen("uebermittlung"));
  $("#einr-los").addEventListener("click", () => ausfuehren(async () => {
    const code = $("#einr-code").value;
    const passwort = $("#einr-passwort").value;
    if (!code.trim()) throw new EinrichtungFehler("Bitte den Einrichtungscode einfügen.");
    if (!passwort.trim()) throw new EinrichtungFehler("Bitte das Einmalpasswort eingeben.");
    const knopf = $("#einr-los");
    knopf.disabled = true;
    knopf.textContent = "Wird eingerichtet …";
    try {
      let firma;
      try {
        firma = await app.handy.einrichten(code, passwort);
      } catch (e) {
        if (!(e instanceof EinrichtungFehler) || !e.vorhanden) throw e;
        const frage = e.offen
          ? `${e.message}\n\nNeu einrichten? Die ${e.offen} nicht bestätigten Einträge gehen an diesem Handy verloren.`
          : `${e.message}\n\nNeu einrichten (ersetzt die bisherige Einrichtung dieser Firma)?`;
        if (!window.confirm(frage)) return;
        firma = await app.handy.einrichten(code, passwort, { ersetzen: true });
      }
      app.einrichtCode = "";
      melden(`Firma ${firma} eingerichtet.`);
      if (!(await app.handy.pinGesetzt())) {
        pinSetzenZeigen(false);
      } else {
        app.entsperrt = true;
        app.tag = zeit.heute();
        startAnsicht();
        abgleichenLeise(true);
      }
    } finally {
      knopf.disabled = false;
      knopf.textContent = "Einrichten";
    }
  }));
}

async function scannen() {
  const video = $("#scanner-video");
  const strom = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
  const erkenner = new window.BarcodeDetector({ formats: ["qr_code"] });
  video.srcObject = strom;
  $("#scanner").hidden = false;
  await video.play();
  scanLauf = { strom, aktiv: true };
  const runde = async () => {
    if (!scanLauf || !scanLauf.aktiv) return;
    try {
      const funde = await erkenner.detect(video);
      for (const f of funde) {
        try {
          $("#einr-code").value = codeAus(f.rawValue);
          scannenBeenden();
          melden("Code erkannt – bitte das Einmalpasswort eingeben.");
          $("#einr-passwort").focus();
          return;
        } catch { /* anderer QR-Code */ }
      }
    } catch { /* nächstes Bild */ }
    setTimeout(runde, 250);
  };
  runde();
}

function scannenBeenden() {
  if (scanLauf) {
    scanLauf.aktiv = false;
    for (const t of scanLauf.strom.getTracks()) t.stop();
    scanLauf = null;
  }
  $("#scanner").hidden = true;
}

// --- PIN ------------------------------------------------------------------------------------------

function pinSetzenZeigen(abbrechbar) {
  $("#pin-neu").value = "";
  $("#pin-neu2").value = "";
  $("#pin-setzen-abbrechen").hidden = !abbrechbar;
  zeigen("pin-setzen");
}

/** pinAendern (1.4.21, Fable Handy D8): vor einer neuen PIN zuerst die bisherige eingeben. */
function sperreZeigen(pinAendern = false) {
  app.entsperrt = false;
  app.pinAendern = pinAendern;
  $("#pin").value = "";
  $("#sperre-text").textContent = pinAendern ? "Bitte zuerst die bisherige PIN eingeben." : "";
  zeigen("sperre");
  setTimeout(() => $("#pin").focus(), 50);
}

function pinVerbinden() {
  $("#pin-setzen").addEventListener("click", () => ausfuehren(async () => {
    const a = $("#pin-neu").value;
    if (a !== $("#pin-neu2").value) throw new dienst.Fehler("Die beiden PINs stimmen nicht überein.");
    await app.handy.pinSetzen(a);
    app.entsperrt = true;
    app.tag = zeit.heute();
    startAnsicht();
    abgleichenLeise(true);
  }, { erfolg: "PIN gespeichert." }));
  $("#pin-setzen-abbrechen").addEventListener("click", () => zeigen("uebermittlung"));
  const entsperren = () => ausfuehren(async () => {
    const r = await app.handy.pinPruefen($("#pin").value);
    $("#pin").value = "";
    if (r.ok) {
      app.entsperrt = true;
      app.verstecktSeit = 0;
      app.tag = zeit.heute();
      await app.handy.laden();
      if (app.pinAendern) {
        app.pinAendern = false;
        pinSetzenZeigen(true);
        return;
      }
      // 1.4.21 (Fable Handy D6): 70-Tage-Frist auch ohne neue Antwort des Büros
      try { await app.handy.aufraeumen(); } catch { /* beim nächsten Entsperren */ }
      if (app.einrichtCode) { // Link einer weiteren Firma geöffnet
        einrichtenZeigen(true);
        return;
      }
      startAnsicht();
      abgleichenLeise(true);
      return;
    }
    if (r.gesperrt) {
      app.entsperrt = false;
      melden(SPERR_TEXT, true);
      einrichtenZeigen();
      return;
    }
    $("#sperre-text").textContent = r.warten_s
      ? `PIN falsch. Bitte ${r.warten_s} Sekunden warten (noch ${r.rest} Versuche).`
      : `PIN falsch (noch ${r.rest} Versuche).`;
  });
  $("#entsperren").addEventListener("click", entsperren);
  $("#pin").addEventListener("keydown", (e) => { if (e.key === "Enter") entsperren(); });
}

// --- Kopf und Abgleich ----------------------------------------------------------------------------

function kopfZeichnen() {
  if (!app.handy || !app.handy.z) return;
  const zz = z();
  $("#kopf-firma").textContent = zz.firma_name || zz.firma;
  const st = abgleich.ereignisStatus(zz);
  const punkt = $("#kopf-punkt");
  let text;
  let art;
  if (app.uebertraegt) { text = "übermittelt …"; art = "offen"; }
  else if (zz.letzter_fehler || zz.quittung_fehler || zz.gesperrt) { text = "Fehler"; art = "fehler"; }
  else if (st.lokal_ausstaendig || st.zugestellt_unbestaetigt) { text = `${st.lokal_ausstaendig + st.zugestellt_unbestaetigt} offen`; art = "offen"; }
  else if (st.konflikte_offen) { text = `${st.konflikte_offen} im Büro zu klären`; art = "offen"; } // 1.4.18
  else { text = "im Büro"; art = "ok"; }
  punkt.className = `punkt ${art}`;
  $("#kopf-status-text").textContent = text;
}

function abgleichPlanen() {
  clearTimeout(app.abgleichTimer);
  app.abgleichTimer = setTimeout(() => abgleichenLeise(), NACH_AKTION_MS);
}

async function abgleichenLeise(sofort = false) {
  if (!app.entsperrt || !app.handy || !app.handy.z || app.uebertraegt || !navigator.onLine) return null;
  // 1.4.21 (Fable Handy C3): alle eingerichteten Firmen, nicht nur die gewählte
  let firmen;
  try { firmen = await app.handy.firmen(); } catch { return null; }
  const bereit = firmen.filter((f) => f.zugang && !f.gesperrt);
  if (!bereit.length || (!sofort && !bereit.some(faellig)) || !app.entsperrt) return null;
  return abgleichen(false);
}

async function abgleichen(laut) {
  if (app.uebertraegt) {
    // 1.5.0: Knopf gedrückt, während die App von selbst übermittelt – deren Ergebnis dann melden
    if (laut) app.ergebnisMelden = true;
    return null;
  }
  app.uebertraegt = true;
  app.ergebnisMelden = false;
  kopfZeichnen();
  let bericht;
  try {
    bericht = await app.handy.uebertragenAlle({ still: !laut });
  } finally {
    app.uebertraegt = false;
  }
  laut = laut || app.ergebnisMelden;
  // andere Firmen: Hinweise immer melden, einen Fehlschlag nur auf Knopfdruck (sonst steht er
  // unter „Heute“ und in der Firmenliste)
  for (const b of bericht.andere || []) {
    bericht.hinweise.push(...b.hinweise.map((h) => `Firma ${b.firma}: ${h}`));
    if (laut && !b.ok) bericht.hinweise.push(`Firma ${b.firma}: Übermittlung fehlgeschlagen: ${b.fehler}`);
    if (b.gesendet || b.antworten) bericht.uebermittelt = true;
  }
  if (bericht.anderes_fenster && !laut) {
    // still: ein anderes Fenster übermittelt gerade – keine rote Meldung
  } else if (laut || !bericht.ok || bericht.hinweise.length) {
    const t = [bericht.ok ? (bericht.gesendet || bericht.antworten || bericht.uebermittelt ? "Übermittelt." : "Nichts Neues zu übertragen.") : `Übermittlung fehlgeschlagen: ${bericht.fehler}`, ...bericht.hinweise];
    if (laut || !bericht.ok || bericht.hinweise.length) melden(t.join("\n"), !bericht.ok || bericht.hinweise.length > 0);
  }
  if (app.ansicht === "heute") heuteZeichnen();
  else if (app.ansicht === "uebermittlung") uebermittlungZeichnen();
  kopfZeichnen();
  return bericht;
}

setInterval(() => abgleichenLeise(true), ABGLEICH_ALLE_MS);

/** Aktion am Zustand ausführen, danach neu zeichnen und Abgleich planen. */
async function aktion(arbeit, erfolg = "") {
  const r = await ausfuehren(() => app.handy.aktion(arbeit), { erfolg });
  if (app.ansicht === "heute") heuteZeichnen();
  kopfZeichnen();
  abgleichPlanen();
  return r;
}

// --- Heute ----------------------------------------------------------------------------------------

function heuteVerbinden() {
  $("#tag-zurueck").addEventListener("click", () => { app.tag = zeit.tagPlus(app.tag, -1); heuteZeichnen(); });
  $("#tag-vor").addEventListener("click", () => { app.tag = zeit.tagPlus(app.tag, 1); heuteZeichnen(); });
  $("#tag-heute").addEventListener("click", () => { app.tag = zeit.heute(); heuteZeichnen(); });
  app.uhrTimer = setInterval(() => { if (app.ansicht === "heute" && !document.hidden) laufendZeichnen(); }, 1000);
  setInterval(() => {
    if (app.entsperrt && !document.hidden && app.handy.z && app.handy.z.laufend) {
      app.handy.aktion((zz) => dienst.lebenszeichen(zz)).catch(() => {});
    }
  }, 5 * 60 * 1000);
}

function zuordnungText(zz, x) {
  const teile = [];
  const p = stamm.projekt(zz, x.projekt_id);
  teile.push(stamm.projektText(p));
  const ba = stamm.bauabschnitt(zz, x.bauabschnitt_id);
  if (ba) teile.push(ba.bezeichnung);
  const t = stamm.taetigkeit(zz, x.taetigkeit_id);
  if (t) teile.push(t.bezeichnung);
  return teile.join(" · ");
}

function laufendZeichnen() {
  const zz = z();
  const lf = zz.laufend;
  const karte = $("#laufend");
  if (!lf) {
    karte.className = "karte";
    $("#laufend-art").textContent = "Keine Zeit läuft";
    $("#laufend-uhr").textContent = "0:00:00";
    $("#laufend-text").textContent = "";
    $("#laufend-seit").textContent = "";
    return;
  }
  const beginn = zeit.ausIso(lf.beginn);
  const jetzt = zeit.jetzt();
  const klaerung = dienst.brauchtKlaerung(lf, jetzt);
  karte.className = `karte ${klaerung ? "klaerung" : lf.typ}`;
  $("#laufend-art").textContent = klaerung ? "Bitte klären" : { arbeit: "Arbeit", pause: "Pause", telefonat: "Telefonat" }[lf.typ];
  $("#laufend-uhr").textContent = zeit.stoppuhrText((jetzt - beginn) / 1000);
  $("#laufend-text").textContent = lf.typ === "pause" ? "" : zuordnungText(zz, lf);
  const minuten = zeit.minuten(beginn, zeit.aufMinute(jetzt));
  let seit = `seit ${zeit.tag(beginn) === zeit.heute() ? zeit.uhrzeitText(beginn) : zeit.zeitpunktText(beginn)}`;
  if (lf.typ !== "pause" && !klaerung) {
    const gezaehlt = new Takte(zz).laufend(lf, minuten, zeit.tag(beginn));
    if (gezaehlt !== minuten) seit += ` · gezählt ${zeit.dauerText(gezaehlt)}`;
  }
  $("#laufend-seit").textContent = seit;
}

function knoepfeZeichnen() {
  const zz = z();
  const lf = zz.laufend;
  const liste = [];
  const knopf = (text, f, klasse = "") => liste.push({ text, f, klasse });
  knoepfeSammeln(zz, lf, knopf);
  // 1.5.0: Gleiche Knöpfe bleiben stehen. Neu gezeichnet wird nach jeder Übermittlung – ein Tippen
  // genau in diesem Moment ging sonst verloren.
  const stand = JSON.stringify(liste.map((x) => [x.text, x.klasse]));
  const k = $("#knoepfe");
  if (k.dataset.stand === stand) return;
  k.replaceChildren(...liste.map((x) => el("button", { type: "button", text: x.text, klasse: x.klasse, onclick: x.f })));
  k.dataset.stand = stand;
}

function knoepfeSammeln(zz, lf, knopf) {
  if (lf && dienst.brauchtKlaerung(lf)) {
    knopf("Offene Zeit klären …", klaerenZeigen, "haupt");
    return;
  }
  if (!lf) {
    knopf("Arbeit beginnen", () => formularZeigen("start"), "haupt");
    knopf("Telefonat", () => aktion((x) => dienst.telefonatBeginnen(x), "Telefonat läuft."));
    const tel = zz.stamm ? (stamm.telefonatTaetigkeitOderNull(zz) || {}).id ?? null : null;
    const vorher = Object.values(zz.buchungen).some((b) => b.typ === "arbeit" && !b.storniert && b.projekt_id && b.taetigkeit_id !== tel);
    if (vorher) knopf("Vorherige fortsetzen", () => aktion((x) => dienst.vorherigeFortsetzen(x), "Vorherige Arbeit fortgesetzt."));
    return;
  }
  if (lf.typ === "arbeit") {
    knopf("Wechseln …", () => formularZeigen("wechseln"), "haupt");
    knopf("Pause", () => aktion((x) => dienst.pauseBeginnen(x), "Pause läuft."));
    knopf("Telefonat", () => aktion((x) => dienst.telefonatBeginnen(x), "Telefonat läuft."));
    knopf("Ändern …", () => formularZeigen("laufend"));
    knopf("Beenden", () => aktion((x) => dienst.arbeitBeenden(x), "Arbeit beendet."));
  } else if (lf.typ === "pause") {
    if (lf.unterbrochen) knopf("Pause beenden und weiterarbeiten", () => pauseBeenden(true), "haupt");
    knopf("Pause beenden", () => pauseBeenden(false), lf.unterbrochen ? "breit" : "haupt");
  } else {
    knopf("Zuordnen …", () => formularZeigen("telefonat"), "haupt");
    if (lf.unterbrochen) knopf("Beenden und weiterarbeiten", () => telefonatBeenden(true), "breit");
    knopf("Telefonat beenden", () => telefonatBeenden(false), "breit");
  }
}

async function pauseBeenden(fortsetzen) {
  const hinweise = await aktion((x) => dienst.pauseBeenden(x, fortsetzen), fortsetzen ? "Pause beendet – Arbeit läuft." : "Pause beendet.");
  if (hinweise && hinweise.length) melden(hinweise.join("\n"), true);
}

async function telefonatBeenden(fortsetzen) {
  const r = await aktion((x) => dienst.telefonatBeenden(x, fortsetzen), "Telefonat beendet.");
  if (r && r.hinweise.length) melden(r.hinweise.join("\n"), true);
}

// 1.4.3 (Fable-Gesamtprüfung B1): die App kennt die Buchungen anderer Geräte nicht
// 1.4.5: die Buchungen der anderen Geräte werden gespiegelt (nur zur Ansicht)
const WEITERE_GERAETE = (namen) => `Sie buchen auch auf ${namen.join(", ")}. Deren Buchungen erscheinen hier zur Ansicht, sobald sie im Büro angekommen sind; ändern lassen sie sich nur dort oder im Büro. Bis dahin können Tagessumme, gezählte Zeit (Tagesrundung) und Vorgabe-Verbrauch vom Büro abweichen – maßgeblich sind die Zahlen des Büros.`;

function hinweiseZeichnen() {
  const zz = z();
  const box = $("#heute-hinweise");
  box.replaceChildren();
  const hinweis = (text, fehler = false, f = null) => box.append(el("div", { klasse: fehler ? "hinweis fehler" : "hinweis", text, onclick: f || undefined }));
  if (zz.gesperrt) hinweis(SPERR_TEXT, true);
  if (!zz.stamm) hinweis("Noch keine Projekte vom Büro erhalten. Bitte „Übermittlung“ öffnen und den Zugang prüfen.", true, () => zeigen("uebermittlung"));
  else if (!zz.token) hinweis("Kein Zugang eingetragen – die Buchungen bleiben am Handy, bis er unter „Übermittlung“ eingetragen ist.", true, () => zeigen("uebermittlung"));
  if (stamm.infoOffen(zz)) hinweis(`Bitte die Information zur Datenverarbeitung (Fassung ${stamm.info(zz).version}) lesen und bestätigen.`, false, () => zeigen("info"));
  if (zz.quittung_fehler) hinweis(zz.quittung_fehler, true);
  if (zz.konflikte_offen) {
    // 1.4.21 (Fable Handy D7): mit den betroffenen Tagen; Antippen zeigt den ersten davon
    const tage = abgleich.konfliktTage(zz);
    hinweis(`${zz.konflikte_offen} ${zz.konflikte_offen === 1 ? "Eintrag wird" : "Einträge werden"} im Büro geklärt (Überschneidung oder Widerspruch)${tage.length ? `: ${tage.map((t) => zeit.datumText(t)).join(", ")}` : ""}.`,
      false, tage.length ? () => { app.tag = tage[0]; heuteZeichnen(); } : null);
  }
  if ((zz.weitere_geraete || []).length) hinweis(WEITERE_GERAETE(zz.weitere_geraete));
  const letzte = zz.letzte_uebermittlung ? Date.parse(zz.letzte_uebermittlung) : 0;
  const st = abgleich.ereignisStatus(zz);
  // 1.4.19 (Fable Handy C2): vom Büro abgewiesenes Paket sichtbar, solange Einträge offen sind
  if (zz.letzte_ablehnung && zz.ablehnung_bis && st.bestaetigt < zz.ablehnung_bis
      && (st.lokal_ausstaendig || st.zugestellt_unbestaetigt)) {
    hinweis(`Das Büro hat ein Paket dieses Handys abgewiesen (${zz.letzte_ablehnung.slice(zz.letzte_ablehnung.indexOf(" ") + 1)}). Bitte das Büro verständigen.`, true);
  }
  if (st.lokal_ausstaendig && (!letzte || Date.now() - letzte > 24 * 3600 * 1000)) {
    hinweis(`${st.lokal_ausstaendig} Einträge sind noch nicht im Büro – bitte bei Gelegenheit mit Internet öffnen.`);
  }
}

const ART_TEXT = { arbeit: "Arbeit", pause: "Pause", telefonat: "Telefonat" };

/** Stand einer anderen Firma als Text (leer = nichts zu beachten). */
function firmaStand(f) {
  const teile = [];
  if (f.laufend) teile.push(`${ART_TEXT[f.laufend.typ] || "Zeit"} läuft seit ${zeitpunkt(f.laufend.beginn)}`);
  if (f.offen) teile.push(`${f.offen} ${f.offen === 1 ? "Eintrag" : "Einträge"} noch nicht im Büro`);
  if (f.unbestaetigt) teile.push(`${f.unbestaetigt} gesendet, vom Büro noch nicht bestätigt`); // 1.5.0
  if (f.fehler && !f.gesperrt) teile.push("letzte Übermittlung fehlgeschlagen");
  if (!f.zugang && !f.gesperrt) teile.push(`kein ${f.zugang_name} eingetragen`);
  return teile.join(" · ");
}

/** 1.4.21 (Fable Handy C3): laufende Zeit und liegen gebliebene Einträge anderer Firmen. */
async function andereFirmenZeichnen() {
  const lauf = app.andereLauf = (app.andereLauf || 0) + 1;
  let firmen;
  try { firmen = await app.handy.firmen(); } catch { return; }
  if (lauf !== app.andereLauf || !app.handy.z) return;
  const box = $("#heute-andere");
  box.replaceChildren();
  for (const f of firmen) {
    const alt = f.offen && (!f.letzte_uebermittlung || Date.now() - Date.parse(f.letzte_uebermittlung) > 24 * 3600 * 1000);
    if (f.kuerzel === z().firma || !(f.laufend || alt || (f.offen && (f.fehler || !f.zugang)))) continue;
    box.append(el("div", { klasse: "hinweis", text: `Firma ${f.kuerzel}: ${firmaStand(f)}. Antippen zum Wechseln.`, onclick: () => firmaWechseln(f.kuerzel) }));
  }
}

function heuteZeichnen() {
  if (!app.handy || !app.handy.z) return;
  const zz = z();
  hinweiseZeichnen();
  andereFirmenZeichnen();
  laufendZeichnen();
  knoepfeZeichnen();
  const heute = zeit.heute();
  $("#tag-heute").textContent = `${zeit.wochentag(app.tag)}, ${zeit.datumText(app.tag)}${app.tag === heute ? " (heute)" : ""}`;
  $("#tag-vor").disabled = app.tag >= heute;
  const liste = $("#tagliste");
  liste.replaceChildren();
  const buchungen = dienst.tagesbuchungen(zz, app.tag);
  const takte = new Takte(zz);
  const offen = new Set(zz.journal.filter((e) => e.lfd_nr > (zz.bestaetigt_lfd || 0)).map((e) => e.buchung_id));
  // 1.4.18 (Praxistest Teil 4 C1): im Büro als Konflikt offen – wie am Homeoffice-PC
  const konfliktNr = new Set(zz.konflikt_nr || []);
  const klaeren = new Set(zz.journal.filter((e) => konfliktNr.has(e.lfd_nr)).map((e) => e.buchung_id));
  const verrechnet = new Set(zz.verrechnet || []);
  let arbeit = 0;
  let gezaehlt = 0;
  let pause = 0;
  for (const b of buchungen) {
    const gz = takte.buchung(b);
    if (!b.storniert) {
      if (b.typ === "pause") pause += b.minuten;
      else { arbeit += b.minuten; gezaehlt += gz; }
    }
    const zeitText = `${zeit.uhrzeitText(zeit.ausIso(b.beginn))}–${zeit.uhrzeitText(zeit.ausIso(b.ende))}`;
    const dauer = b.typ === "arbeit" && gz !== b.minuten ? `${zeit.dauerText(b.minuten)} → ${zeit.dauerText(gz)}` : zeit.dauerText(b.minuten);
    // 1.4.5: gespiegelte Buchung eines anderen Geräts – nur zur Ansicht
    const marke = b.gespiegelt_von ? el("span", { klasse: "marke", text: `auf ${b.gespiegelt_von}` })
      : klaeren.has(b.id) ? el("span", { klasse: "marke offen", text: "im Büro zu klären" })
      : verrechnet.has(b.id)
        ? el("span", { klasse: "marke", text: "Beleg" })
        : offen.has(b.id) ? el("span", { klasse: "marke offen", text: "offen" }) : el("span", { klasse: "marke ok", text: "im Büro" });
    const text = b.typ === "pause" ? "Pause" : zuordnungText(zz, b);
    const tippen = b.gespiegelt_von ? () => melden(dienst.GESPIEGELT_TEXT(b.gespiegelt_von)) : () => formularZeigen("bearbeiten", b.id);
    const li = el("li", { klasse: `tippbar${b.storniert ? " storniert" : ""}${b.gespiegelt_von ? " gespiegelt" : ""}`, onclick: tippen },
      el("div", { klasse: "buchung-kopf" }, el("span", { text: zeitText }), el("span", {}, dauer, marke)),
      el("div", { klasse: "buchung-text", text }),
      b.beschreibung ? el("div", { klasse: "klein", text: b.beschreibung }) : null);
    liste.append(li);
  }
  $("#tag-leer").hidden = buchungen.length > 0;
  const summe = [`Arbeit ${zeit.dauerText(arbeit)}`];
  if (gezaehlt !== arbeit) summe.push(`gezählt ${zeit.dauerText(gezaehlt)}`);
  if (pause) summe.push(`Pause ${zeit.dauerText(pause)}`);
  $("#tag-summen").textContent = buchungen.length ? summe.join(" · ") : "";
}

// --- Formular -------------------------------------------------------------------------------------

const TITEL = {
  start: ["Arbeit beginnen", "Starten"],
  wechseln: ["Wechseln", "Wechseln"],
  nachtrag: ["Nachtragen", "Nachtrag speichern"],
  bearbeiten: ["Buchung bearbeiten", "Änderung speichern"],
  telefonat: ["Telefonat zuordnen", "Zuordnen"],
  laufend: ["Laufende Arbeit ändern", "Übernehmen"],
};

function option(wert, text, gewaehlt = false) {
  const o = el("option", { value: wert, text });
  if (gewaehlt) o.selected = true;
  return o;
}

function projekteFuellen(gewaehlt) {
  const zz = z();
  const suche = $("#form-suche").value.trim().toLowerCase();
  const sel = $("#form-projekt");
  sel.replaceChildren();
  const alle = stamm.projekte(zz);
  const passt = (p) => !suche || `${p.nummer} ${p.bezeichnung} ${p.ort || ""}`.toLowerCase().includes(suche);
  if (app.form.modus === "telefonat" || (app.form.modus === "bearbeiten" && app.form.telefonat)) {
    sel.append(option("", "Zuordnung offen", !gewaehlt));
  }
  // gewähltes Projekt immer zeigen (auch wenn abgeschlossen oder nicht mehr zugewiesen)
  const aktuell = gewaehlt ? stamm.projekt(zz, gewaehlt) : null;
  if (aktuell && !alle.some((p) => p.id === aktuell.id)) sel.append(option(aktuell.id, stamm.projektText(aktuell), true));
  const zuletzt = (zz.zuletzt || []).map((id) => alle.find((p) => p.id === id)).filter((p) => p && passt(p));
  if (zuletzt.length && !suche) {
    const g = el("optgroup", { label: "Zuletzt verwendet" });
    for (const p of zuletzt) g.append(option(p.id, stamm.projektText(p), p.id === gewaehlt));
    sel.append(g);
  }
  const g = el("optgroup", { label: suche ? "Gefunden" : "Alle Projekte" });
  for (const p of alle.filter(passt)) {
    if (!suche && zuletzt.some((x) => x.id === p.id)) continue;
    g.append(option(p.id, stamm.projektText(p), p.id === gewaehlt && !zuletzt.some((x) => x.id === p.id)));
  }
  sel.append(g);
  if (gewaehlt) sel.value = gewaehlt;
}

function abhaengigeFuellen(werte) {
  const zz = z();
  const pid = $("#form-projekt").value || null;
  const ba = $("#form-ba");
  ba.replaceChildren(option("", "–"));
  for (const b of stamm.bauabschnitte(zz, pid)) ba.append(option(b.id, b.bezeichnung));
  const aktBa = werte.bauabschnitt_id && stamm.bauabschnitt(zz, werte.bauabschnitt_id);
  if (aktBa && aktBa.projekt_id === pid && ![...ba.options].some((o) => o.value === aktBa.id)) ba.append(option(aktBa.id, aktBa.bezeichnung));
  ba.value = aktBa && aktBa.projekt_id === pid ? aktBa.id : "";
  $("#form-ba").disabled = !pid;

  const ta = $("#form-taetigkeit");
  ta.replaceChildren();
  const liste = stamm.taetigkeiten(zz, pid);
  const tel = zz.stamm ? stamm.telefonatTaetigkeitOderNull(zz) : null;
  for (const t of liste) {
    if (tel && t.id === tel.id && ["start", "wechseln", "laufend"].includes(app.form.modus)) continue;
    ta.append(option(t.id, t.bezeichnung));
  }
  const aktT = werte.taetigkeit_id && stamm.taetigkeit(zz, werte.taetigkeit_id);
  if (aktT && ![...ta.options].some((o) => o.value === aktT.id)) ta.append(option(aktT.id, aktT.bezeichnung));
  if (aktT) ta.value = aktT.id;

  const pr = $("#form-programm");
  pr.replaceChildren(option("", "–"));
  for (const p of stamm.programme(zz)) pr.append(option(p.id, p.bezeichnung));
  const aktP = werte.programm_id && stamm.programm(zz, werte.programm_id);
  if (aktP && ![...pr.options].some((o) => o.value === aktP.id)) pr.append(option(aktP.id, aktP.bezeichnung));
  pr.value = aktP ? aktP.id : "";
  verrechenbarSetzen(werte.verrechenbar);
}

function verrechenbarSetzen(wert = null) {
  const zz = z();
  const pid = $("#form-projekt").value || null;
  const p = stamm.projekt(zz, pid);
  const box = $("#form-verrechenbar");
  box.checked = stamm.verrechenbarVorgabe(zz, pid, $("#form-taetigkeit").value || null, wert);
  box.disabled = Boolean(p && p.intern);
}

function formularZeigen(modus, buchungId = null) {
  const zz = z();
  if (!zz.stamm && modus !== "bearbeiten") {
    melden("Noch keine Projekte vom Büro erhalten – bitte zuerst übermitteln.", true);
    zeigen("uebermittlung");
    return;
  }
  const b = buchungId ? zz.buchungen[buchungId] : null;
  const lf = zz.laufend;
  const tel = zz.stamm ? stamm.telefonatTaetigkeitOderNull(zz) : null;
  app.form = { modus, buchung: b, telefonat: Boolean(b && tel && b.taetigkeit_id === tel.id) };
  const [titel, ok] = TITEL[modus];
  $("#form-titel").textContent = titel;
  $("#form-ok").textContent = ok;
  $("#form-suche").value = "";
  const info = $("#form-info");
  info.hidden = true;

  let werte = { projekt_id: null, bauabschnitt_id: null, taetigkeit_id: null, programm_id: null, beschreibung: "", verrechenbar: null };
  if (modus === "wechseln" || modus === "laufend") werte = { ...werte, ...lf, beschreibung: modus === "laufend" ? lf.beschreibung : "" };
  if (modus === "wechseln") werte.verrechenbar = null;
  if (modus === "telefonat") werte = { ...werte, ...lf };
  if (modus === "start" || modus === "nachtrag") {
    const letzte = (zz.zuletzt || [])[0];
    if (letzte && stamm.projekte(zz).some((p) => p.id === letzte)) werte.projekt_id = letzte;
  }
  if (b) werte = { ...b };

  const zeiten = modus === "nachtrag" || modus === "bearbeiten";
  $("#form-zeiten").hidden = !zeiten;
  $("#form-typ").hidden = modus !== "nachtrag";
  for (const r of document.querySelectorAll('input[name="typ"]')) r.checked = r.value === (b ? b.typ : "arbeit");
  $("#form-begruendung-feld").hidden = !zeiten;
  $("#form-begruendung").value = "";
  $("#form-storno").hidden = modus !== "bearbeiten" || !b || b.storniert;
  $("#form-taetigkeit-feld").hidden = modus === "telefonat";
  $("#form-programm-feld").hidden = modus === "telefonat";
  $("#form-verlauf").textContent = "";

  if (modus === "nachtrag") {
    $("#form-tag").value = app.tag || zeit.heute();
    $("#form-beginn").value = "";
    $("#form-ende").value = "";
  }
  if (b) {
    $("#form-tag").value = b.datum;
    $("#form-beginn").value = zeit.uhrzeitText(zeit.ausIso(b.beginn));
    $("#form-ende").value = zeit.uhrzeitText(zeit.ausIso(b.ende));
    const sperre = [];
    if (b.storniert) sperre.push("Die Buchung ist storniert.");
    if ((zz.verrechnet || []).includes(b.id)) sperre.push("Die Buchung steht auf einem Beleg des Büros – Änderungen bitte im Büro beantragen.");
    if (dienst.monatGesperrt(b.datum)) sperre.push("Der Monat ist abgeschlossen – Änderungen bitte im Büro beantragen.");
    if (sperre.length) { info.textContent = sperre.join(" "); info.hidden = false; }
    $("#form-ok").disabled = sperre.length > 0;
    $("#form-storno").disabled = sperre.length > 0;
    const verlauf = zz.journal.filter((e) => e.buchung_id === b.id).map((e) => `${zeit.zeitpunktText(zeit.ausIso(e.erfasst_lokal))} ${ARTEN_TEXT[e.art] || e.art}${e.begruendung ? ` – ${e.begruendung}` : ""}`);
    $("#form-verlauf").textContent = verlauf.length ? `Verlauf am Handy: ${verlauf.join("; ")}` : "";
  } else {
    $("#form-ok").disabled = false;
  }
  formTypAnwenden();
  projekteFuellen(werte.projekt_id);
  $("#form-beschreibung").value = werte.beschreibung || "";
  abhaengigeFuellen(werte);
  zeigen("formular");
}

function formTyp() {
  if (app.form.modus === "bearbeiten") return app.form.buchung.typ;
  const r = document.querySelector('input[name="typ"]:checked');
  return app.form.modus === "nachtrag" && r ? r.value : "arbeit";
}

function formTypAnwenden() {
  $("#form-zuordnung").hidden = formTyp() === "pause";
}

function formWerte() {
  const pid = $("#form-projekt").value || null;
  const w = {
    projekt_id: pid,
    bauabschnitt_id: $("#form-ba").value || null,
    taetigkeit_id: $("#form-taetigkeit").value || null,
    programm_id: $("#form-programm").value || null,
    beschreibung: $("#form-beschreibung").value,
    verrechenbar: $("#form-verrechenbar").checked,
  };
  return w;
}

function zeitLesen(id) {
  const wert = $(id).value;
  if (!wert) throw new dienst.Fehler("Bitte Beginn und Ende angeben.");
  return zeit.uhrzeitLesen(wert);
}

function formularVerbinden() {
  $("#form-suche").addEventListener("input", () => {
    const vorher = $("#form-projekt").value;
    projekteFuellen(vorher);
    const sel = $("#form-projekt");
    if (!sel.value && sel.options.length) {
      const erste = [...sel.options].find((o) => o.value);
      if (erste) sel.value = erste.value;
    }
    abhaengigeFuellen({ ...formWerte(), verrechenbar: null });
  });
  $("#form-projekt").addEventListener("change", () => abhaengigeFuellen({ ...formWerte(), verrechenbar: null }));
  $("#form-taetigkeit").addEventListener("change", () => verrechenbarSetzen(null));
  for (const r of document.querySelectorAll('input[name="typ"]')) r.addEventListener("change", formTypAnwenden);
  $("#form-abbrechen").addEventListener("click", () => zeigen("heute"));
  $("#form-ok").addEventListener("click", formularSpeichern);
  $("#form-storno").addEventListener("click", async () => {
    const b = app.form.buchung;
    const grund = window.prompt("Begründung für das Storno:", "");
    if (grund === null) return;
    const marke = {};
    const r = await aktion(async (x) => { await dienst.stornieren(x, b.id, grund); return marke; }, "Buchung storniert.");
    if (r === marke) zeigen("heute");
  });
}

async function formularSpeichern() {
  const { modus, buchung } = app.form;
  const w = formWerte();
  const typ = formTyp();
  let fertig = false;
  const tun = async (arbeit, erfolg) => {
    const marke = {};
    const r = await aktion(async (x) => { await arbeit(x); return marke; }, erfolg);
    fertig = r === marke;
  };
  if (modus === "start" || modus === "wechseln") {
    await tun((x) => dienst.starten(x, w), modus === "start" ? "Arbeit läuft." : "Gewechselt.");
  } else if (modus === "laufend") {
    await tun((x) => dienst.laufendAendern(x, w), "Übernommen.");
  } else if (modus === "telefonat") {
    // 1.4.19 (Fable Handy B1): das Häkchen „verrechenbar“ mitgeben (wie am PC)
    await tun((x) => dienst.telefonatZuordnen(x, w.projekt_id, w.bauabschnitt_id, w.verrechenbar, w.beschreibung), "Telefonat zugeordnet.");
  } else if (modus === "nachtrag") {
    let beginn; let ende;
    try { beginn = zeitLesen("#form-beginn"); ende = zeitLesen("#form-ende"); } catch (e) { melden(e.message, true); return; }
    const tag = $("#form-tag").value;
    await tun((x) => dienst.nachtragen(x, { ...w, typ, tag, beginn, ende, begruendung: $("#form-begruendung").value }), "Nachtrag gespeichert.");
    if (fertig) app.tag = tag;
  } else if (modus === "bearbeiten") {
    let werte;
    try {
      const tag = $("#form-tag").value;
      // 1.4.21 (Fable Handy D2): in der Nacht der Herbst-Umstellung die gespeicherte Stunde behalten
      const b = zeit.lokalAendern(tag, zeitLesen("#form-beginn"), buchung.beginn);
      let e = zeit.lokalAendern(tag, zeitLesen("#form-ende"), buchung.ende, b);
      if (e <= b) e = zeit.lokalAendern(zeit.tagPlus(tag, 1), zeitLesen("#form-ende"), buchung.ende);
      werte = { beginn: b, ende: e };
      if (buchung.typ === "arbeit") Object.assign(werte, w);
      else werte.beschreibung = w.beschreibung;
      if (zeit.iso(b) === buchung.beginn) delete werte.beginn;
      if (zeit.iso(e) === buchung.ende) delete werte.ende;
    } catch (e) {
      melden(e.message, true);
      return;
    }
    await tun((x) => dienst.aendern(x, buchung.id, werte, $("#form-begruendung").value), "Änderung gespeichert.");
  }
  if (fertig) zeigen("heute");
}

// --- Klärung --------------------------------------------------------------------------------------

function klaerenZeigen() {
  const lf = z().laufend;
  if (!lf) { zeigen("heute"); return; }
  const beginn = zeit.ausIso(lf.beginn);
  const vorschlag = zeit.ausIso(lf.letzte_bedienung || lf.lebenszeichen || lf.beginn);
  const art = { arbeit: "Arbeit", pause: "Pause", telefonat: "Telefonat" }[lf.typ];
  $("#klaeren-text").textContent = `${art} seit ${zeit.zeitpunktText(beginn)}${lf.typ !== "pause" ? ` (${zuordnungText(z(), lf)})` : ""} wurde nicht beendet. Wann war das Ende? Zuletzt bedient: ${zeit.zeitpunktText(vorschlag)}.`;
  $("#klaeren-tag").value = zeit.tag(vorschlag);
  $("#klaeren-uhr").value = zeit.uhrzeitText(vorschlag);
  $("#klaeren-begruendung").value = "";
  app.klaeren = { beginn, vorschlag: zeit.iso(vorschlag) };
  zeigen("klaeren");
}

function klaerenVerbinden() {
  $("#klaeren-abbrechen").addEventListener("click", () => zeigen("heute"));
  $("#klaeren-ok").addEventListener("click", async () => {
    let ende;
    const { beginn = null, vorschlag = "" } = app.klaeren || {};
    try { ende = zeit.lokalAendern($("#klaeren-tag").value, zeit.uhrzeitLesen($("#klaeren-uhr").value), vorschlag, beginn); } catch (e) { melden(e.message, true); return; }
    const marke = {};
    const r = await aktion(async (x) => { await dienst.offenKlaeren(x, ende, $("#klaeren-begruendung").value); return marke; }, "Offene Zeit gebucht.");
    if (r === marke) zeigen("heute");
  });
  $("#klaeren-verwerfen").addEventListener("click", async () => {
    if (!window.confirm("Die offene Zeit wirklich verwerfen? Sie wird nicht gebucht.")) return;
    const marke = {};
    const r = await aktion(async (x) => { await dienst.offenKlaeren(x, null, $("#klaeren-begruendung").value, true); return marke; }, "Offene Zeit verworfen.");
    if (r === marke) zeigen("heute");
  });
}

// --- Übermittlung ---------------------------------------------------------------------------------

function zeitpunkt(utc) { return utc ? zeit.zeitpunktText(zeit.ausIso(utc)) : "–"; }

async function uebermittlungZeichnen() {
  const zz = z();
  if (!zz) return;
  const st = abgleich.ereignisStatus(zz);
  const dl = $("#ueb-status");
  dl.replaceChildren();
  const zeile = (a, b) => dl.append(el("dt", { text: a }), el("dd", { text: b }));
  zeile("Firma", `${zz.firma_name} (${zz.firma})`);
  zeile("Mitarbeiter", zz.mitarbeiter_name);
  zeile("Gerät", zz.bezeichnung);
  zeile("Briefkasten", zz.weg === "server" ? new URL(zz.adresse).host : zz.repo);
  zeile("Letzte Übermittlung", zeitpunkt(zz.letzte_uebermittlung));
  zeile("Im Büro bestätigt", st.bestaetigt ? `bis Nr. ${st.bestaetigt}${st.bestaetigt_am ? ` (${zeitpunkt(st.bestaetigt_am)})` : ""}` : "noch nichts");
  zeile("Noch nicht gesendet", String(st.lokal_ausstaendig));
  zeile("Gesendet, unbestätigt", String(st.zugestellt_unbestaetigt));
  if (zz.konflikte_offen) zeile("Im Büro zu klären", String(zz.konflikte_offen));
  if (zz.letzter_fehler) zeile("Letzter Fehler", zeit.vermerkText(zz.letzter_fehler));
  if (zz.quittung_fehler) zeile("Quittung", zz.quittung_fehler);
  zeile("Projekte", zz.stamm ? `${stamm.projekte(zz).length} buchbar` : "noch keine");
  $("#ueb-token").value = "";
  $("#ueb-token").placeholder = zz.token ? "eingetragen (zum Ändern neu eingeben)" : "Zugang vom Büro";
  const firmen = await app.handy.firmen();
  const ul = $("#ueb-firmen");
  ul.replaceChildren();
  for (const f of firmen) {
    const aktiv = f.kuerzel === zz.firma;
    ul.append(el("li", { klasse: aktiv ? "" : "tippbar", onclick: aktiv ? undefined : () => firmaWechseln(f.kuerzel) },
      el("div", { klasse: "buchung-kopf" }, el("span", { text: `${f.name} (${f.kuerzel})` }), el("span", { text: aktiv ? "gewählt" : "wechseln" })),
      el("div", { klasse: "klein", text: [f.mitarbeiter + (f.gesperrt ? " – gesperrt, neu einrichten" : ""), aktiv ? "" : firmaStand(f)].filter(Boolean).join(" · ") })));
  }
  const pl = $("#ueb-protokoll");
  pl.replaceChildren();
  for (const p of (zz.protokoll || []).slice(0, 30)) {
    pl.append(el("li", { text: `${zeitpunkt(p.zeit)} · ${p.ergebnis === "fehler" ? "Fehler: " : ""}${p.text}` }));
  }
  $("#ueb-version").textContent = `STUAG - Zeiterfassung, Handy-App ${VERSION} · eingerichtet ${zeitpunkt(zz.eingerichtet)}`;
}

async function firmaWechseln(kuerzel) {
  await ausfuehren(async () => {
    await app.handy.firmaWaehlen(kuerzel);
    app.tag = zeit.heute();
    startAnsicht();
    abgleichenLeise(true);
  }, { erfolg: `Firma ${kuerzel} gewählt.` });
}

function uebermittlungVerbinden() {
  $("#ueb-jetzt").addEventListener("click", () => abgleichen(true));
  $("#ueb-token-speichern").addEventListener("click", () => ausfuehren(async () => {
    const t = $("#ueb-token").value.trim();
    if (!t) throw new dienst.Fehler("Bitte den Zugang eingeben.");
    await app.handy.tokenSetzen(t);
    uebermittlungZeichnen();
    abgleichenLeise(true);
  }, { erfolg: "Zugang gespeichert." }));
  $("#ueb-testen").addEventListener("click", () => ausfuehren(async () => {
    const t = $("#ueb-token").value.trim();
    if (t) await app.handy.tokenSetzen(t);
    melden(await app.handy.weg().verbindungTesten());
    uebermittlungZeichnen();
  }));
  $("#ueb-firma-neu").addEventListener("click", () => einrichtenZeigen(true));
  $("#ueb-info").addEventListener("click", () => zeigen("info"));
  $("#ueb-pin").addEventListener("click", async () => { if (await app.handy.pinGesetzt()) sperreZeigen(true); else pinSetzenZeigen(true); });
  $("#ueb-sperren").addEventListener("click", async () => { if (await app.handy.pinGesetzt()) sperreZeigen(); });
}

start();
