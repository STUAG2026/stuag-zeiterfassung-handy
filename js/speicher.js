// Speicher am Handy (IndexedDB): je Firma ein Zustand (Buchungen, Journal, Stammdaten, …) und
// die nicht auslesbaren Schlüssel (CryptoKey-Objekte). Jede Aktion schreibt den ganzen Zustand der
// Firma in einem Zug – alles oder nichts, wie eine Transaktion am PC.

const DB_NAME = "stuag-zeiterfassung";
const STORES = ["app", "firma", "schluessel"];

export class IdbSpeicher {
  constructor(name = DB_NAME) { this.name = name; this._db = null; }

  async _offen() {
    if (this._db) return this._db;
    this._db = await new Promise((ok, fehler) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => {
        const db = r.result;
        // iOS trennt die Verbindung im Hintergrund mitunter – dann beim nächsten Zugriff neu öffnen
        db.onclose = () => { if (this._db === db) this._db = null; };
        db.onversionchange = () => { db.close(); if (this._db === db) this._db = null; };
        ok(db);
      };
      r.onerror = () => fehler(new Error("Der Speicher des Browsers ist nicht verfügbar (privater Modus?)."));
      r.onblocked = () => fehler(new Error("Der Speicher ist blockiert – bitte andere Fenster der App schließen."));
    });
    return this._db;
  }

  async _tx(store, modus, arbeit) {
    let db = await this._offen();
    let tx;
    // 1.4.21 (Fable Handy D11): Buchungen sofort auf den Datenträger schreiben (Akku leer …)
    const art = modus === "readwrite" ? { durability: "strict" } : {};
    try {
      tx = db.transaction(store, modus, art);
    } catch (e) {
      if (e.name !== "InvalidStateError") throw e;
      this._db = null; // Verbindung geschlossen: einmal neu öffnen
      db = await this._offen();
      tx = db.transaction(store, modus, art);
    }
    return new Promise((ok, fehler) => {
      let ergebnis;
      const r = arbeit(tx.objectStore(store));
      if (r) r.onsuccess = () => { ergebnis = r.result; };
      tx.oncomplete = () => ok(ergebnis);
      tx.onerror = () => fehler(tx.error || new Error("Speichern fehlgeschlagen."));
      tx.onabort = () => fehler(tx.error || new Error("Speichern abgebrochen (Speicher voll?)."));
    });
  }

  lesen(store, schluessel) { return this._tx(store, "readonly", (s) => s.get(schluessel)); }
  schreiben(store, schluessel, wert) { return this._tx(store, "readwrite", (s) => s.put(wert, schluessel)); }
  loeschen(store, schluessel) { return this._tx(store, "readwrite", (s) => s.delete(schluessel)); }
  schluesselListe(store) { return this._tx(store, "readonly", (s) => s.getAllKeys()); }

  async beantragenDauerhaft() {
    try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch { /* egal */ }
    return false;
  }
}

/** Für Tests: gleicher Aufbau im Arbeitsspeicher. */
export class SpeicherImArbeitsspeicher {
  constructor() { this.daten = { app: new Map(), firma: new Map(), schluessel: new Map() }; }
  async lesen(store, k) { const w = this.daten[store].get(k); return w === undefined ? undefined : structuredClone(w); }
  async schreiben(store, k, w) { this.daten[store].set(k, structuredClone(w)); }
  async loeschen(store, k) { this.daten[store].delete(k); }
  async schluesselListe(store) { return [...this.daten[store].keys()]; }
  async beantragenDauerhaft() { return true; }
}
