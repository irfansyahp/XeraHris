// Konteks database per-request: 'demo' untuk sesi demo, 'real' untuk sisanya.
// SeraCore membungkus SATU request penuh di dalam run() (lihat setContextResolver),
// sehingga semua db.* di dalam handler request itu otomatis mengarah ke database
// yang benar. Di luar request (startup, job interval) store = undefined -> 'real'.
const { AsyncLocalStorage } = require('async_hooks');
module.exports = new AsyncLocalStorage();
