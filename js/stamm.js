// Stammdaten am Handy (schlanke Fassung aus dem Büro, module/austausch/handy.stammdaten) und
// die Auswahl wie am PC: module/stammdaten.projekte_fuer, taetigkeiten, bauabschnitte, programme
// und taetigkeitsbaum.fuer_projekt / geordnet.

const leer = { mitarbeiter: [], projekt: [], zugewiesen: [], bauabschnitt: [], phase: [],
  taetigkeit: [], programm: [], projekt_taetigkeit: [], sichtbar: [] };

export function daten(z) { return (z.stamm && z.stamm.daten) || leer; }

/** Mitarbeiterinformation vom Büro (1.4.3): {version, html} oder null (älteres Büro). */
export function info(z) {
  const i = z && z.stamm && z.stamm.daten && z.stamm.daten.info;
  return i && typeof i.version === "string" && i.version && typeof i.html === "string" ? i : null;
}

/** Muss die aktuelle Fassung noch bestätigt werden? */
export function infoOffen(z) {
  const i = info(z);
  return Boolean(i) && !(z.info_bestaetigt && z.info_bestaetigt.version === i.version);
}

// Erlaubte Elemente der Mitarbeiterinformation; alles andere wird zu Text (kein innerHTML)
const INFO_ELEMENTE = new Set(["H2", "H3", "H4", "P", "UL", "OL", "LI", "B", "STRONG", "I", "EM", "BR"]);

/** Baut die Mitarbeiterinformation sicher nach: nur erlaubte Elemente, nur Text, keine Attribute. */
export function infoKnoten(html, dok = document) {
  const quelle = new DOMParser().parseFromString(String(html), "text/html").body;
  const ziel = dok.createDocumentFragment();
  const nachbauen = (von, nach) => {
    for (const k of von.childNodes) {
      if (k.nodeType === 3) nach.append(k.textContent);
      else if (k.nodeType === 1 && !["SCRIPT", "STYLE", "TEMPLATE"].includes(k.tagName)) {
        if (INFO_ELEMENTE.has(k.tagName)) {
          const e = dok.createElement(k.tagName.toLowerCase());
          nachbauen(k, e);
          nach.append(e);
        } else nachbauen(k, nach);
      }
    }
  };
  nachbauen(quelle, ziel);
  return ziel;
}

const nachId = (liste) => Object.fromEntries(liste.map((x) => [x.id, x]));

export function projekt(z, id) { return id ? nachId(daten(z).projekt)[id] || null : null; }
export function taetigkeit(z, id) { return id ? nachId(daten(z).taetigkeit)[id] || null : null; }
export function bauabschnitt(z, id) { return id ? nachId(daten(z).bauabschnitt)[id] || null : null; }
export function programm(z, id) { return id ? nachId(daten(z).programm)[id] || null : null; }

export function projektText(p) { return p ? `${p.nummer} ${p.bezeichnung}` : "Zuordnung offen"; }

/** Buchbare Projekte: nicht abgeschlossen, intern oder zugewiesen – nach Nummer. */
export function projekte(z) {
  const d = daten(z);
  const zugewiesen = new Set(d.zugewiesen);
  return d.projekt.filter((p) => p.status !== "abgeschlossen" && (p.intern || zugewiesen.has(p.id)))
    .sort((a, b) => (a.nummer < b.nummer ? -1 : a.nummer > b.nummer ? 1 : 0));
}

export function bauabschnitte(z, projektId) {
  if (!projektId) return [];
  return daten(z).bauabschnitt.filter((b) => b.projekt_id === projektId && b.aktiv)
    .sort((a, b) => a.reihenfolge - b.reihenfolge || vergl(a.bezeichnung, b.bezeichnung));
}

export function programme(z) {
  return daten(z).programm.filter((p) => p.aktiv)
    .sort((a, b) => (a.bezeichnung < b.bezeichnung ? -1 : a.bezeichnung > b.bezeichnung ? 1 : 0));
}

const eigenerName = (t) => t.name || t.bezeichnung;
const vergl = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Position jeder Tätigkeit im Baum (Phasen, darunter Tätigkeiten, dann „ohne Phase“). */
export function reihenfolge(z) {
  const d = daten(z);
  const alle = nachId(d.taetigkeit);
  const kinder = new Map();
  for (const t of d.taetigkeit) {
    const ober = t.ober_id && alle[t.ober_id] ? t.ober_id : null;
    if (!kinder.has(ober)) kinder.set(ober, []);
    kinder.get(ober).push(t);
  }
  for (const liste of kinder.values()) {
    liste.sort((a, b) => a.reihenfolge - b.reihenfolge || vergl(eigenerName(a).toLowerCase(), eigenerName(b).toLowerCase()));
  }
  const pos = {};
  let i = 0;
  const gesehen = new Set();
  const zweig = (t) => {
    if (gesehen.has(t.id)) return;
    gesehen.add(t.id);
    pos[t.id] = i++;
    for (const k of kinder.get(t.id) || []) zweig(k);
  };
  const phasen = [...d.phase].sort((a, b) => a.reihenfolge - b.reihenfolge || vergl(a.kuerzel, b.kuerzel));
  const bekannt = new Set(phasen.map((p) => p.id));
  const oben = kinder.get(null) || [];
  for (const p of phasen) {
    i++; // Zeile der Phase
    for (const t of oben) if (t.phase_id === p.id) zweig(t);
  }
  i++;
  for (const t of oben) if (!bekannt.has(t.phase_id)) zweig(t);
  return pos;
}

export function telefonatTaetigkeit(z) {
  const t = telefonatTaetigkeitOderNull(z);
  if (!t) throw new Error("Es ist keine Tätigkeit „Telefonat“ angelegt – bitte das Büro verständigen.");
  return t;
}

/** 1.4.19 (Fable Handy C1): für die Anzeige – ohne Telefonat-Tätigkeit bleibt die App bedienbar. */
export function telefonatTaetigkeitOderNull(z) {
  const t = daten(z).taetigkeit.filter((x) => x.ist_telefonat)
    .sort((a, b) => a.reihenfolge - b.reihenfolge || vergl(a.bezeichnung, b.bezeichnung));
  return t.length ? t[0] : null;
}

/** Tätigkeiten eines Projekts für den Mitarbeiter (wie stammdaten.taetigkeiten). */
export function taetigkeiten(z, projektId) {
  const d = daten(z);
  const pos = reihenfolge(z);
  const n = Object.keys(pos).length;
  let liste = d.taetigkeit.filter((t) => t.aktiv)
    .sort((a, b) => ((pos[a.id] ?? n) - (pos[b.id] ?? n)) || vergl(a.bezeichnung.toLowerCase(), b.bezeichnung.toLowerCase()));
  if (projektId) {
    const auswahl = new Set(d.projekt_taetigkeit.filter(([p]) => p === projektId).map(([, t]) => t));
    if (auswahl.size && liste.some((t) => auswahl.has(t.id) && !t.ist_telefonat)) {
      const tel = liste.filter((t) => t.ist_telefonat);
      const standard = new Set();
      if (tel.length && !tel.some((t) => auswahl.has(t.id))) {
        standard.add([...tel].sort((a, b) => a.reihenfolge - b.reihenfolge || vergl(a.bezeichnung, b.bezeichnung))[0].id);
      }
      liste = liste.filter((t) => auswahl.has(t.id) || standard.has(t.id));
    }
  }
  const sichtbar = new Set(d.sichtbar);
  const gefiltert = liste.filter((t) => sichtbar.has(t.id));
  return gefiltert.length ? gefiltert : liste;
}

/** Verrechenbar-Vorgabe wie dienst._verrechenbar_vorgabe. */
export function verrechenbarVorgabe(z, projektId, taetigkeitId, verrechenbar) {
  const p = projekt(z, projektId);
  if (p && p.intern) return false;
  if (verrechenbar !== null && verrechenbar !== undefined) return Boolean(verrechenbar);
  const t = taetigkeit(z, taetigkeitId);
  return t ? Boolean(t.verrechenbar) : true;
}
