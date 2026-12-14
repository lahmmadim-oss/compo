// Stockage local IndexedDB. Aucune donnée ne quitte l'appareil.
const DB_NAME = 'compo-tracker';
const DB_VERSION = 2; // v2 : ajout du magasin « stats » (Discipline), données existantes conservées
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'date' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('stats')) db.createObjectStore('stats', { keyPath: 'key' });
    };
    req.onblocked = () => reject(new Error('Ferme les autres onglets de l’application puis rouvre-la.'));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function tx(stores, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction annulée'));
  }));
}

function reqP(r) {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}

export const db = {
  async getAll() {
    return tx(['entries'], 'readonly', (t) => reqP(t.objectStore('entries').getAll()));
  },
  async get(date) {
    return tx(['entries'], 'readonly', (t) => reqP(t.objectStore('entries').get(date)));
  },
  // add() échoue si la date existe déjà : protection contre les doublons.
  async add(entry) {
    return tx(['entries'], 'readwrite', (t) => { t.objectStore('entries').add(entry); });
  },
  async put(entry) {
    return tx(['entries'], 'readwrite', (t) => { t.objectStore('entries').put(entry); });
  },
  // Remplace une entrée (éventuellement changement de date) de façon atomique
  async replace(oldDate, entry) {
    return tx(['entries'], 'readwrite', (t) => {
      const st = t.objectStore('entries');
      if (oldDate && oldDate !== entry.date) st.delete(oldDate);
      st.put(entry);
    });
  },
  async remove(date) {
    return tx(['entries'], 'readwrite', (t) => { t.objectStore('entries').delete(date); });
  },
  async getMeta(key) {
    return tx(['meta'], 'readonly', (t) => reqP(t.objectStore('meta').get(key)));
  },
  async setMeta(key, value) {
    return tx(['meta'], 'readwrite', (t) => { t.objectStore('meta').put(value, key); });
  },
  // stats : tableau pour remplacer aussi les statistiques Discipline ;
  // null pour les conserver (ancienne sauvegarde qui n'en contient pas).
  async replaceAll(entries, settings, stats = null) {
    return tx(['entries', 'meta', 'stats'], 'readwrite', (t) => {
      const st = t.objectStore('entries');
      st.clear();
      for (const e of entries) st.put(e);
      const meta = t.objectStore('meta');
      meta.put(settings, 'settings');
      meta.put(true, 'seeded');
      if (Array.isArray(stats)) {
        const ss = t.objectStore('stats');
        ss.clear();
        for (const r of stats) ss.put(r);
      }
    });
  },
  // ---- Discipline : une fiche par jour (AAAA-MM-JJ), semaine (W:lundi) ou mois (M:AAAA-MM)
  async getStats() {
    return tx(['stats'], 'readonly', (t) => reqP(t.objectStore('stats').getAll()));
  },
  async putStat(rec) {
    return tx(['stats'], 'readwrite', (t) => { t.objectStore('stats').put(rec); });
  },
  async putStats(recs) {
    return tx(['stats'], 'readwrite', (t) => { const st = t.objectStore('stats'); for (const r of recs) st.put(r); });
  },
  async removeStat(key) {
    return tx(['stats'], 'readwrite', (t) => { t.objectStore('stats').delete(key); });
  },
  async mergeEntries(entries) {
    return tx(['entries'], 'readwrite', (t) => {
      const st = t.objectStore('entries');
      for (const e of entries) st.put(e);
    });
  },
  async clearAll() {
    return tx(['entries', 'meta', 'stats'], 'readwrite', (t) => {
      t.objectStore('entries').clear();
      t.objectStore('stats').clear();
      t.objectStore('meta').clear();
      t.objectStore('meta').put(true, 'seeded'); // ne pas re-préremplir
    });
  },
};
