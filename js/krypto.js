// Kryptographie der Handy-App – gleiches Verfahren wie kern/krypto.py im Büro-Programm:
// Signatur ECDSA P-256 mit SHA-256 (Signatur als r||s, Base64), Verschlüsselung ECDH P-256 +
// HKDF-SHA256 (ohne Salz, Info „STUAG-Zeiterfassung Paket v1“) + AES-256-GCM, Inhalt gzip.
// Einrichtungscode: PBKDF2-SHA256 + AES-256-GCM (WebCrypto kennt kein scrypt).
// Private Schlüssel werden nur als „nicht auslesbar“ (extractable = false) eingelesen.

const ENC = new TextEncoder();
const DEC = new TextDecoder("utf-8", { fatal: true });
export const HKDF_INFO = ENC.encode("STUAG-Zeiterfassung Paket v1");
const subtle = () => {
  if (!globalThis.crypto || !crypto.subtle) {
    throw new Error("Dieser Browser bietet keine sichere Verschlüsselung (nur über https:// nutzbar).");
  }
  return crypto.subtle;
};

export function utf8(text) { return ENC.encode(text); }
export function ausUtf8(bytes) { return DEC.decode(bytes); }

export function b64(bytes) {
  let s = "";
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function unb64(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4) {
    throw new Error("Ungültige Base64-Daten.");
  }
  const s = atob(text);
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
}

export function b64url(bytes) { return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }

export function unb64url(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Ungültiger Code.");
  const s = text.replace(/-/g, "+").replace(/_/g, "/");
  return unb64(s + "=".repeat((4 - (s.length % 4)) % 4));
}

export function verbinden(...teile) {
  const laenge = teile.reduce((n, t) => n + t.length, 0);
  const out = new Uint8Array(laenge);
  let pos = 0;
  for (const t of teile) { out.set(t, pos); pos += t.length; }
  return out;
}

export async function sha256hex(text) {
  const h = new Uint8Array(await subtle().digest("SHA-256", typeof text === "string" ? utf8(text) : text));
  return Array.from(h, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function zufall(n) { return crypto.getRandomValues(new Uint8Array(n)); }

export function neueId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = zufall(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// --- Signaturformat: r||s (WebCrypto, Büro-Programm) ↔ DER (ASN.1) ------------------------------

function _ganzzahlDer(bytes) {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  let b = bytes.subarray(i);
  if (b[0] & 0x80) b = verbinden(new Uint8Array([0]), b);
  return verbinden(new Uint8Array([0x02, b.length]), b);
}

export function rsZuDer(rs) {
  if (rs.length !== 64) throw new Error("Signatur hat nicht 64 Bytes.");
  const r = _ganzzahlDer(rs.subarray(0, 32));
  const s = _ganzzahlDer(rs.subarray(32));
  return verbinden(new Uint8Array([0x30, r.length + s.length]), r, s);
}

export function derZuRs(der) {
  const fehler = () => { throw new Error("Ungültige DER-Signatur."); };
  if (der[0] !== 0x30 || der[1] !== der.length - 2) fehler();
  let pos = 2;
  const teil = () => {
    if (der[pos] !== 0x02) fehler();
    const n = der[pos + 1];
    let b = der.subarray(pos + 2, pos + 2 + n);
    pos += 2 + n;
    while (b.length > 32 && b[0] === 0) b = b.subarray(1);
    if (b.length > 32) fehler();
    const out = new Uint8Array(32);
    out.set(b, 32 - b.length);
    return out;
  };
  const r = teil();
  const s = teil();
  if (pos !== der.length) fehler();
  return verbinden(r, s);
}

// --- Schlüssel ------------------------------------------------------------------------------------

const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const ECDH = { name: "ECDH", namedCurve: "P-256" };

/** Privater Schlüssel aus {d, x, y} (Base64url) – nicht auslesbar. */
export async function privatEinlesen(teile, art) {
  const jwk = { kty: "EC", crv: "P-256", d: teile.d, x: teile.x, y: teile.y, ext: false };
  return art === "signatur"
    ? subtle().importKey("jwk", jwk, ECDSA, false, ["sign"])
    : subtle().importKey("jwk", jwk, ECDH, false, ["deriveBits"]);
}

/** Öffentlicher Schlüssel als unkomprimierter Punkt (Base64url, 65 Bytes). */
export async function oeffentlichRoh(text, art) {
  const roh = unb64url(text);
  return art === "signatur"
    ? subtle().importKey("raw", roh, ECDSA, true, ["verify"])
    : subtle().importKey("raw", roh, ECDH, true, []);
}

/** Öffentlicher Schlüssel als Base64-DER (SubjectPublicKeyInfo, wie im Büro gespeichert). */
export async function oeffentlichSpki(text, art) {
  const der = unb64(text);
  return art === "signatur"
    ? subtle().importKey("spki", der, ECDSA, true, ["verify"])
    : subtle().importKey("spki", der, ECDH, true, []);
}

export async function signieren(privat, daten) {
  const sig = await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, privat, daten);
  return b64(new Uint8Array(sig)); // WebCrypto liefert bereits r||s
}

export async function signaturPruefen(oeffentlich, daten, signatur) {
  try {
    const roh = unb64(signatur);
    if (roh.length !== 64) return false;
    return await subtle().verify({ name: "ECDSA", hash: "SHA-256" }, oeffentlich, roh, daten);
  } catch {
    return false;
  }
}

async function _aesSchluessel(geteilt) {
  const basis = await subtle().importKey("raw", geteilt, "HKDF", false, ["deriveKey"]);
  return subtle().deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: HKDF_INFO },
    basis, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Wie krypto.verschluesseln: {eph (Base64-DER), nonce, inhalt} für den Empfänger. */
export async function verschluesseln(empfaenger, klartext, aad) {
  const eph = await subtle().generateKey(ECDH, true, ["deriveBits"]);
  const geteilt = await subtle().deriveBits({ name: "ECDH", public: empfaenger }, eph.privateKey, 256);
  const schluessel = await _aesSchluessel(geteilt);
  const nonce = zufall(12);
  const ct = await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, schluessel, klartext);
  const ephDer = await subtle().exportKey("spki", eph.publicKey);
  return { eph: b64(new Uint8Array(ephDer)), nonce: b64(nonce), inhalt: b64(new Uint8Array(ct)) };
}

export async function entschluesseln(privat, teile, aad) {
  try {
    const eph = await oeffentlichSpki(teile.eph, "verschluesselung");
    const geteilt = await subtle().deriveBits({ name: "ECDH", public: eph }, privat, 256);
    const schluessel = await _aesSchluessel(geteilt);
    const klar = await subtle().decrypt(
      { name: "AES-GCM", iv: unb64(teile.nonce), additionalData: aad }, schluessel, unb64(teile.inhalt));
    return new Uint8Array(klar);
  } catch (e) {
    throw new Error("Das Paket ist beschädigt oder nicht für dieses Handy bestimmt.");
  }
}

// --- gzip -----------------------------------------------------------------------------------------

async function _strom(bytes, strom) {
  const antwort = new Response(new Blob([bytes]).stream().pipeThrough(strom));
  return new Uint8Array(await antwort.arrayBuffer());
}

export async function gzip(bytes) {
  if (typeof CompressionStream === "undefined") throw new Error("Dieser Browser ist zu alt (keine Komprimierung).");
  return _strom(bytes, new CompressionStream("gzip"));
}

export async function gunzip(bytes) {
  if (typeof DecompressionStream === "undefined") throw new Error("Dieser Browser ist zu alt (keine Komprimierung).");
  return _strom(bytes, new DecompressionStream("gzip"));
}

// --- Passwortschutz (Einrichtungscode, PIN) -------------------------------------------------------

export async function pbkdf2(passwort, salz, runden, laengeBits = 256) {
  const basis = await subtle().importKey("raw", utf8(passwort), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salz, iterations: runden }, basis, laengeBits));
}

export async function aesEntschluesseln(schluesselRoh, nonce, daten, aad) {
  const k = await subtle().importKey("raw", schluesselRoh, { name: "AES-GCM" }, false, ["decrypt"]);
  return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, k, daten));
}

export async function aesVerschluesseln(schluesselRoh, nonce, daten, aad) {
  const k = await subtle().importKey("raw", schluesselRoh, { name: "AES-GCM" }, false, ["encrypt"]);
  return new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, k, daten));
}

/** Vergleich in konstanter Zeit (PIN-Prüfwert). */
export function gleich(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}
