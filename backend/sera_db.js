// SeraDB: Lightweight file-backed JSON database engine with ACID-like atomic writes, indexing & query helpers
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const requestContext = require('./request_context');

class SeraDB {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    this.cache = {};
  }

  _getFilePath(collection) {
    return path.join(this.dataDir, `${collection}.json`);
  }

  load(collection) {
    if (this.cache[collection]) return this.cache[collection];
    const file = this._getFilePath(collection);
    if (fs.existsSync(file)) {
      try {
        const raw = fs.readFileSync(file, 'utf8');
        this.cache[collection] = JSON.parse(raw);
      } catch (e) {
        // Never silently discard a corrupt data file: quarantine it first so the
        // original bytes survive for manual recovery, then start from empty.
        if (fs.statSync(file).size > 0) {
          const quarantine = `${file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
          try {
            fs.renameSync(file, quarantine);
            console.error(`[SeraDB] Corrupt JSON quarantined: ${file} -> ${quarantine} (${e.message})`);
          } catch (renameErr) {
            console.error(`[SeraDB] Corrupt JSON in ${file} and quarantine failed (${e.message}); starting empty WITHOUT overwriting until next save.`);
          }
        }
        this.cache[collection] = [];
      }
    } else {
      this.cache[collection] = [];
      this.save(collection);
    }
    return this.cache[collection];
  }

  save(collection) {
    const file = this._getFilePath(collection);
    const data = JSON.stringify(this.cache[collection] || [], null, 2);
    // Atomic write using temp file
    const tempFile = `${file}.tmp.${Date.now()}`;
    fs.writeFileSync(tempFile, data, 'utf8');
    fs.renameSync(tempFile, file);
  }

  find(collection, filterFn = () => true) {
    const items = this.load(collection);
    return items.filter(filterFn);
  }

  findOne(collection, filterFn = () => true) {
    const items = this.load(collection);
    return items.find(filterFn) || null;
  }

  findById(collection, id) {
    return this.findOne(collection, item => item.id === id);
  }

  insert(collection, doc) {
    const items = this.load(collection);
    const newDoc = {
      id: doc.id || 'id_' + crypto.randomBytes(6).toString('hex'),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      ...doc
    };
    items.unshift(newDoc);
    this.save(collection);
    return newDoc;
  }

  update(collection, id, updates) {
    const items = this.load(collection);
    // Never mutate the caller's object: callers often pass the cached record
    // itself (same reference), and deleting its id would make the lookup fail.
    const { id: _ignoredId, createdAt: _ignoredCreatedAt, updatedAt: _ignoredUpdatedAt, ...safeUpdates } = updates || {};
    const idx = items.findIndex(item => item.id === id);
    if (idx === -1) return null;

    items[idx] = {
      ...items[idx],
      ...safeUpdates,
      updatedAt: new Date().toISOString()
    };
    this.save(collection);
    return items[idx];
  }

  delete(collection, id) {
    let items = this.load(collection);
    const initialLen = items.length;
    items = items.filter(item => item.id !== id);
    if (items.length !== initialLen) {
      this.cache[collection] = items;
      this.save(collection);
      return true;
    }
    return false;
  }

  seedIfEmpty(collection, defaultData) {
    const items = this.load(collection);
    if (items.length === 0) {
      this.cache[collection] = defaultData;
      this.save(collection);
    }
  }

  // Drop every cached collection so the next load reads fresh bytes from disk
  // (used after a restore replaces the data files underneath the server).
  invalidateAll() {
    this.cache = {};
  }
}

// Database ganda: data asli (real) + database khusus demo (demo).
// Objek routed meneruskan semua metode ke instance yang sesuai dengan konteks
// request (requestContext). Akses eksplisit tersedia lewat .real / .demo —
// dipakai login (belum ada sesi) dan endpoint admin demo.
const DB_METHODS = ['find', 'findOne', 'findById', 'insert', 'update', 'delete', 'seedIfEmpty', 'load', 'save', 'invalidateAll'];
function createRoutedDb(realDir, demoDir) {
  const real = new SeraDB(realDir);
  const demo = new SeraDB(demoDir);
  const routed = { real, demo };
  for (const m of DB_METHODS) {
    routed[m] = (...args) => (requestContext.getStore() === 'demo' ? demo : real)[m](...args);
  }
  return routed;
}

module.exports = SeraDB;
module.exports.createRoutedDb = createRoutedDb;
