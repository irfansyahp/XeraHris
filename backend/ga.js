// General Affairs (Fase B1a): tiket perawatan & helpdesk, kendaraan +
// logbook + pengingat STNK/pajak/servis, ruangan + booking, vendor.
// Aset/inventaris TIDAK di sini — sudah ada sebagai modul 'assets'
// (Inventaris & Aset). Permintaan barang + stok dan reimbursement
// menyusul di B1b/B1c (menumpang approval engine).
// Rute /api/ga/* lewat requireAuth global (bukan prefiks portal), jadi
// req.user selalu ada; pembatasan peran memakai requireRoles dari ctx.
function clean(v, max) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max);
}
function isDateStr(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(String(s) + 'T00:00:00Z'));
}
function isTimeStr(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
}
function daysBetween(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

function registerGA(app, ctx) {
  const { db, jakartaParts, recordAuditEvent, requireRoles } = ctx;
  const hr = requireRoles('HR', 'SUPERADMIN');
  const today = () => jakartaParts().date;

  // ============ TIKET ============
  app.get('/api/ga/tickets', (req, res) => {
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    let list = db.find('ga_tickets');
    if (!isHR) list = list.filter(t => t.requesterId === req.user.id);
    if (req.query.status) list = list.filter(t => t.status === String(req.query.status).toUpperCase());
    if (req.query.category) list = list.filter(t => t.category === String(req.query.category).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });
  app.post('/api/ga/tickets', (req, res) => {
    const title = clean(req.body.title, 200);
    const description = clean(req.body.description, 5000);
    const category = String(req.body.category || 'HELPDESK').toUpperCase();
    const priority = String(req.body.priority || 'SEDANG').toUpperCase();
    if (!title) return res.error('Judul tiket wajib diisi.', 400);
    if (!description) return res.error('Deskripsi tiket wajib diisi.', 400);
    if (!['PERAWATAN', 'HELPDESK'].includes(category)) return res.error('Kategori tiket tidak dikenal.', 400);
    if (!['RENDAH', 'SEDANG', 'TINGGI'].includes(priority)) return res.error('Prioritas tidak dikenal.', 400);
    let assetId = null;
    if (req.body.assetId) {
      const asset = db.findById('assets', req.body.assetId);
      if (!asset) return res.error('Aset tidak ditemukan.', 400);
      assetId = asset.id;
    }
    const ticket = db.insert('ga_tickets', {
      title, description, category, priority, assetId,
      status: 'BARU', requesterId: req.user.id, requesterName: req.user.name || '',
      assigneeName: '', note: ''
    });
    recordAuditEvent(req, 'GA_TICKET_CREATED', 'ga_ticket', ticket.id, { title, category });
    res.success(ticket, 'Tiket GA dibuat.');
  });
  app.patch('/api/ga/tickets/:id', hr, (req, res) => {
    const ticket = db.findById('ga_tickets', req.params.id);
    if (!ticket) return res.error('Tiket tidak ditemukan.', 404);
    const updates = {};
    const terminal = ['SELESAI', 'DITOLAK'].includes(ticket.status);
    if (req.body.status !== undefined) {
      const next = String(req.body.status).toUpperCase();
      if (!['DIPROSES', 'SELESAI', 'DITOLAK'].includes(next)) return res.error('Status tiket tidak dikenal.', 400);
      if (terminal) return res.error('Tiket yang sudah selesai/ditolak tidak bisa diubah statusnya.', 400);
      if (ticket.status === 'BARU' && next === 'SELESAI') return res.error('Tiket baru harus diproses dulu sebelum diselesaikan.', 400);
      updates.status = next;
    }
    if (req.body.assigneeName !== undefined) {
      if (terminal) return res.error('Tiket yang sudah selesai/ditolak tidak bisa diubah pelaksananya.', 400);
      updates.assigneeName = clean(req.body.assigneeName, 100);
    }
    if (req.body.note !== undefined) updates.note = clean(req.body.note, 1000);
    const updated = db.update('ga_tickets', ticket.id, updates);
    recordAuditEvent(req, 'GA_TICKET_UPDATED', 'ga_ticket', ticket.id, { fields: Object.keys(updates) });
    res.success(updated, 'Tiket diperbarui.');
  });

  // ============ KENDARAAN + LOGBOOK + PENGINGAT ============
  app.get('/api/ga/vehicles', (req, res) => {
    res.success(db.find('ga_vehicles').sort((a, b) => String(a.plate || '').localeCompare(String(b.plate || ''))));
  });
  app.post('/api/ga/vehicles', hr, (req, res) => {
    const plate = clean(req.body.plate, 30).toUpperCase();
    if (!plate) return res.error('Plat nomor wajib diisi.', 400);
    if (db.findOne('ga_vehicles', v => String(v.plate || '').toUpperCase() === plate)) return res.error('Plat nomor sudah terdaftar.', 409);
    for (const f of ['stnkExpiry', 'taxExpiry', 'serviceDueDate']) {
      if (req.body[f] && !isDateStr(req.body[f])) return res.error(`Tanggal ${f} tidak valid (YYYY-MM-DD).`, 400);
    }
    const vehicle = db.insert('ga_vehicles', {
      plate, brand: clean(req.body.brand, 100), model: clean(req.body.model, 100),
      year: req.body.year ? Number(req.body.year) : null,
      stnkExpiry: req.body.stnkExpiry || null, taxExpiry: req.body.taxExpiry || null,
      serviceDueDate: req.body.serviceDueDate || null, status: 'AKTIF'
    });
    recordAuditEvent(req, 'GA_VEHICLE_CREATED', 'ga_vehicle', vehicle.id, { plate });
    res.success(vehicle, 'Kendaraan ditambahkan.');
  });
  app.patch('/api/ga/vehicles/:id', hr, (req, res) => {
    const vehicle = db.findById('ga_vehicles', req.params.id);
    if (!vehicle) return res.error('Kendaraan tidak ditemukan.', 404);
    const updates = {};
    if (req.body.plate !== undefined) {
      const plate = clean(req.body.plate, 30).toUpperCase();
      if (!plate) return res.error('Plat nomor wajib diisi.', 400);
      if (db.findOne('ga_vehicles', v => v.id !== vehicle.id && String(v.plate || '').toUpperCase() === plate)) return res.error('Plat nomor sudah terdaftar.', 409);
      updates.plate = plate;
    }
    for (const f of ['brand', 'model']) if (req.body[f] !== undefined) updates[f] = clean(req.body[f], 100);
    if (req.body.year !== undefined) updates.year = req.body.year ? Number(req.body.year) : null;
    for (const f of ['stnkExpiry', 'taxExpiry', 'serviceDueDate']) {
      if (req.body[f] !== undefined) {
        if (req.body[f] && !isDateStr(req.body[f])) return res.error(`Tanggal ${f} tidak valid (YYYY-MM-DD).`, 400);
        updates[f] = req.body[f] || null;
      }
    }
    if (req.body.status !== undefined) {
      if (!['AKTIF', 'NONAKTIF'].includes(String(req.body.status).toUpperCase())) return res.error('Status kendaraan tidak dikenal.', 400);
      updates.status = String(req.body.status).toUpperCase();
    }
    const updated = db.update('ga_vehicles', vehicle.id, updates);
    recordAuditEvent(req, 'GA_VEHICLE_UPDATED', 'ga_vehicle', vehicle.id, { fields: Object.keys(updates) });
    res.success(updated, 'Kendaraan diperbarui.');
  });
  app.delete('/api/ga/vehicles/:id', hr, (req, res) => {
    const vehicle = db.findById('ga_vehicles', req.params.id);
    if (!vehicle) return res.error('Kendaraan tidak ditemukan.', 404);
    db.delete('ga_vehicles', vehicle.id);
    recordAuditEvent(req, 'GA_VEHICLE_DELETED', 'ga_vehicle', vehicle.id, { plate: vehicle.plate });
    res.success(null, 'Kendaraan dihapus.');
  });
  app.get('/api/ga/vehicles/:id/logbook', (req, res) => {
    const vehicle = db.findById('ga_vehicles', req.params.id);
    if (!vehicle) return res.error('Kendaraan tidak ditemukan.', 404);
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    let list = db.find('ga_logbook', l => l.vehicleId === vehicle.id);
    if (!isHR) list = list.filter(l => l.userId === req.user.id);
    list = list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    res.success(list);
  });
  app.post('/api/ga/vehicles/:id/logbook', (req, res) => {
    const vehicle = db.findById('ga_vehicles', req.params.id);
    if (!vehicle) return res.error('Kendaraan tidak ditemukan.', 404);
    if (vehicle.status !== 'AKTIF') return res.error('Kendaraan tidak aktif.', 400);
    const date = req.body.date ? String(req.body.date) : today();
    const purpose = clean(req.body.purpose, 500);
    if (!isDateStr(date)) return res.error('Tanggal tidak valid (YYYY-MM-DD).', 400);
    if (!purpose) return res.error('Keperluan wajib diisi.', 400);
    const kmStart = req.body.kmStart !== undefined && req.body.kmStart !== '' ? Number(req.body.kmStart) : null;
    const kmEnd = req.body.kmEnd !== undefined && req.body.kmEnd !== '' ? Number(req.body.kmEnd) : null;
    if ((kmStart !== null && !Number.isFinite(kmStart)) || (kmEnd !== null && !Number.isFinite(kmEnd))) return res.error('Kilometer tidak valid.', 400);
    if (kmStart !== null && kmEnd !== null && kmEnd < kmStart) return res.error('KM akhir tidak boleh di bawah KM awal.', 400);
    const entry = db.insert('ga_logbook', {
      vehicleId: vehicle.id, date, purpose, kmStart, kmEnd,
      note: clean(req.body.note, 500), userId: req.user.id, userName: req.user.name || ''
    });
    recordAuditEvent(req, 'GA_LOGBOOK_CREATED', 'ga_logbook', entry.id, { plate: vehicle.plate, date });
    res.success(entry, 'Logbook dicatat.');
  });
  // Pengingat: dokumen kendaraan yang jatuh tempo <= 30 hari (termasuk lewat).
  app.get('/api/ga/reminders', hr, (req, res) => {
    const t = today();
    const rows = [];
    for (const v of db.find('ga_vehicles', x => x.status === 'AKTIF')) {
      for (const [field, type] of [['stnkExpiry', 'STNK'], ['taxExpiry', 'PAJAK'], ['serviceDueDate', 'SERVIS']]) {
        if (!v[field]) continue;
        const daysLeft = daysBetween(t, v[field]);
        if (daysLeft <= 30) rows.push({ vehicleId: v.id, plate: v.plate, brand: v.brand || '', type, dueDate: v[field], daysLeft });
      }
    }
    rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    res.success(rows);
  });

  // ============ RUANGAN + BOOKING ============
  app.get('/api/ga/rooms', (req, res) => {
    res.success(db.find('ga_rooms').sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
  });
  app.post('/api/ga/rooms', hr, (req, res) => {
    const name = clean(req.body.name, 100);
    if (!name) return res.error('Nama ruangan wajib diisi.', 400);
    const room = db.insert('ga_rooms', {
      name, capacity: req.body.capacity ? Number(req.body.capacity) : null,
      location: clean(req.body.location, 200), facilities: clean(req.body.facilities, 500)
    });
    recordAuditEvent(req, 'GA_ROOM_CREATED', 'ga_room', room.id, { name });
    res.success(room, 'Ruangan ditambahkan.');
  });
  app.patch('/api/ga/rooms/:id', hr, (req, res) => {
    const room = db.findById('ga_rooms', req.params.id);
    if (!room) return res.error('Ruangan tidak ditemukan.', 404);
    const updates = {};
    if (req.body.name !== undefined) {
      updates.name = clean(req.body.name, 100);
      if (!updates.name) return res.error('Nama ruangan wajib diisi.', 400);
    }
    if (req.body.capacity !== undefined) updates.capacity = req.body.capacity ? Number(req.body.capacity) : null;
    if (req.body.location !== undefined) updates.location = clean(req.body.location, 200);
    if (req.body.facilities !== undefined) updates.facilities = clean(req.body.facilities, 500);
    const updated = db.update('ga_rooms', room.id, updates);
    recordAuditEvent(req, 'GA_ROOM_UPDATED', 'ga_room', room.id, { fields: Object.keys(updates) });
    res.success(updated, 'Ruangan diperbarui.');
  });
  app.delete('/api/ga/rooms/:id', hr, (req, res) => {
    const room = db.findById('ga_rooms', req.params.id);
    if (!room) return res.error('Ruangan tidak ditemukan.', 404);
    db.delete('ga_rooms', room.id);
    recordAuditEvent(req, 'GA_ROOM_DELETED', 'ga_room', room.id, { name: room.name });
    res.success(null, 'Ruangan dihapus.');
  });
  app.get('/api/ga/bookings', (req, res) => {
    let list = db.find('ga_bookings');
    if (req.query.roomId) list = list.filter(b => b.roomId === String(req.query.roomId));
    if (req.query.date) list = list.filter(b => b.date === String(req.query.date));
    const rooms = new Map(db.find('ga_rooms').map(r => [r.id, r]));
    list = list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    res.success(list.map(b => ({ ...b, roomName: (rooms.get(b.roomId) || {}).name || '' })));
  });
  app.post('/api/ga/bookings', (req, res) => {
    const room = db.findById('ga_rooms', req.body.roomId);
    if (!room) return res.error('Ruangan tidak ditemukan.', 404);
    const date = String(req.body.date || '');
    const startTime = String(req.body.startTime || '');
    const endTime = String(req.body.endTime || '');
    const purpose = clean(req.body.purpose, 500);
    if (!isDateStr(date)) return res.error('Tanggal tidak valid (YYYY-MM-DD).', 400);
    if (!isTimeStr(startTime) || !isTimeStr(endTime)) return res.error('Jam tidak valid (HH:MM).', 400);
    if (endTime <= startTime) return res.error('Jam selesai harus setelah jam mulai.', 400);
    if (!purpose) return res.error('Keperluan wajib diisi.', 400);
    // Konflik: ruangan sama + tanggal sama + status AKTIF + irisan waktu
    // [start, end). Slot yang bersebelahan (end == start) TIDAK konflik.
    const clash = db.findOne('ga_bookings', b =>
      b.roomId === room.id && b.date === date && b.status === 'AKTIF' &&
      startTime < b.endTime && endTime > b.startTime);
    if (clash) return res.error('Ruangan sudah dibooking pada jam tersebut.', 409);
    const booking = db.insert('ga_bookings', {
      roomId: room.id, date, startTime, endTime, purpose,
      status: 'AKTIF', userId: req.user.id, userName: req.user.name || ''
    });
    recordAuditEvent(req, 'GA_BOOKING_CREATED', 'ga_booking', booking.id, { room: room.name, date, startTime });
    res.success(booking, 'Ruangan berhasil dibooking.');
  });
  app.post('/api/ga/bookings/:id/cancel', (req, res) => {
    const booking = db.findById('ga_bookings', req.params.id);
    if (!booking) return res.error('Booking tidak ditemukan.', 404);
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    if (!isHR && booking.userId !== req.user.id) return res.error('Hanya pemilik booking atau HR yang bisa membatalkan.', 403);
    if (booking.status === 'BATAL') return res.error('Booking sudah dibatalkan.', 400);
    const updated = db.update('ga_bookings', booking.id, { status: 'BATAL' });
    recordAuditEvent(req, 'GA_BOOKING_CANCELLED', 'ga_booking', booking.id, {});
    res.success(updated, 'Booking dibatalkan.');
  });

  // ============ VENDOR ============
  app.get('/api/ga/vendors', hr, (req, res) => {
    res.success(db.find('ga_vendors').sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
  });
  app.post('/api/ga/vendors', hr, (req, res) => {
    const name = clean(req.body.name, 200);
    if (!name) return res.error('Nama vendor wajib diisi.', 400);
    const vendor = db.insert('ga_vendors', {
      name, category: clean(req.body.category, 100), contact: clean(req.body.contact, 100),
      phone: clean(req.body.phone, 30), email: clean(req.body.email, 200),
      address: clean(req.body.address, 500), note: clean(req.body.note, 1000)
    });
    recordAuditEvent(req, 'GA_VENDOR_CREATED', 'ga_vendor', vendor.id, { name });
    res.success(vendor, 'Vendor ditambahkan.');
  });
  app.patch('/api/ga/vendors/:id', hr, (req, res) => {
    const vendor = db.findById('ga_vendors', req.params.id);
    if (!vendor) return res.error('Vendor tidak ditemukan.', 404);
    const updates = {};
    if (req.body.name !== undefined) {
      updates.name = clean(req.body.name, 200);
      if (!updates.name) return res.error('Nama vendor wajib diisi.', 400);
    }
    for (const f of ['category', 'contact', 'phone', 'email', 'address', 'note']) {
      if (req.body[f] !== undefined) updates[f] = clean(req.body[f], f === 'address' || f === 'note' ? 1000 : f === 'email' ? 200 : 100);
    }
    const updated = db.update('ga_vendors', vendor.id, updates);
    recordAuditEvent(req, 'GA_VENDOR_UPDATED', 'ga_vendor', vendor.id, { fields: Object.keys(updates) });
    res.success(updated, 'Vendor diperbarui.');
  });
  app.delete('/api/ga/vendors/:id', hr, (req, res) => {
    const vendor = db.findById('ga_vendors', req.params.id);
    if (!vendor) return res.error('Vendor tidak ditemukan.', 404);
    db.delete('ga_vendors', vendor.id);
    recordAuditEvent(req, 'GA_VENDOR_DELETED', 'ga_vendor', vendor.id, { name: vendor.name });
    res.success(null, 'Vendor dihapus.');
  });

  // ============ BARANG & STOK (B1b, menumpang approval engine) ============
  app.get('/api/ga/items', (req, res) => {
    res.success(db.find('ga_items').sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''))));
  });
  app.post('/api/ga/items', hr, (req, res) => {
    const name = clean(req.body.name, 200);
    const unit = clean(req.body.unit, 20) || 'pcs';
    const stock = Number(req.body.stock);
    const minStock = Number(req.body.minStock);
    if (!name) return res.error('Nama barang wajib diisi.', 400);
    if (!Number.isFinite(stock) || stock < 0 || Math.floor(stock) !== stock) return res.error('Stok awal harus bilangan bulat >= 0.', 400);
    if (req.body.minStock !== undefined && (!Number.isFinite(minStock) || minStock < 0 || Math.floor(minStock) !== minStock)) return res.error('Stok minimum harus bilangan bulat >= 0.', 400);
    const item = db.insert('ga_items', {
      name, unit, stock, minStock: req.body.minStock !== undefined ? minStock : 0,
      category: clean(req.body.category, 100), note: clean(req.body.note, 500)
    });
    recordAuditEvent(req, 'GA_ITEM_CREATED', 'ga_item', item.id, { name });
    res.success(item, 'Barang ditambahkan.');
  });
  app.patch('/api/ga/items/:id', hr, (req, res) => {
    const item = db.findById('ga_items', req.params.id);
    if (!item) return res.error('Barang tidak ditemukan.', 404);
    const updates = {};
    if (req.body.name !== undefined) {
      updates.name = clean(req.body.name, 200);
      if (!updates.name) return res.error('Nama barang wajib diisi.', 400);
    }
    if (req.body.unit !== undefined) updates.unit = clean(req.body.unit, 20) || 'pcs';
    if (req.body.category !== undefined) updates.category = clean(req.body.category, 100);
    if (req.body.note !== undefined) updates.note = clean(req.body.note, 500);
    if (req.body.minStock !== undefined) {
      const m = Number(req.body.minStock);
      if (!Number.isFinite(m) || m < 0 || Math.floor(m) !== m) return res.error('Stok minimum harus bilangan bulat >= 0.', 400);
      updates.minStock = m;
    }
    let move = null;
    if (req.body.addStock !== undefined) {
      const d = Number(req.body.addStock);
      if (!Number.isFinite(d) || d <= 0 || Math.floor(d) !== d) return res.error('Tambah stok harus bilangan bulat positif.', 400);
      updates.stock = Number(item.stock || 0) + d;
      move = { itemId: item.id, itemName: item.name, requestId: null, kind: 'IN', delta: d, requestedQty: null, fulfilledQty: null, note: 'Penerimaan stok oleh HR', byId: req.user.id, byName: req.user.name || '' };
    } else if (req.body.stock !== undefined) {
      const s = Number(req.body.stock);
      if (!Number.isFinite(s) || s < 0 || Math.floor(s) !== s) return res.error('Stok harus bilangan bulat >= 0.', 400);
      const delta = s - Number(item.stock || 0);
      updates.stock = s;
      if (delta !== 0) move = { itemId: item.id, itemName: item.name, requestId: null, kind: 'ADJUST', delta, requestedQty: null, fulfilledQty: null, note: 'Penyesuaian stok manual oleh HR', byId: req.user.id, byName: req.user.name || '' };
    }
    const updated = db.update('ga_items', item.id, updates);
    if (move) db.insert('ga_stock_moves', move);
    recordAuditEvent(req, 'GA_ITEM_UPDATED', 'ga_item', item.id, { fields: Object.keys(updates) });
    res.success(updated, 'Barang diperbarui.');
  });
  app.delete('/api/ga/items/:id', hr, (req, res) => {
    const item = db.findById('ga_items', req.params.id);
    if (!item) return res.error('Barang tidak ditemukan.', 404);
    db.delete('ga_items', item.id);
    recordAuditEvent(req, 'GA_ITEM_DELETED', 'ga_item', item.id, { name: item.name });
    res.success(null, 'Barang dihapus. Permintaan yang masih berjalan tetap tercatat; pemenuhannya dilewati karena barang sudah tidak terdaftar.');
  });
  app.get('/api/ga/stock-moves', hr, (req, res) => {
    let list = db.find('ga_stock_moves');
    if (req.query.itemId) list = list.filter(m => m.itemId === String(req.query.itemId));
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });
  // Permintaan barang -> approval engine (tipe GA_ITEM) + baris tautan.
  // Alur bawaan GA_ITEM: SPV -> HR (lihat approval_engine.js); HR dapat
  // menimpa lewat modul Approval (approval_flows) seperti tipe lain.
  app.post('/api/ga/item-requests', (req, res) => {
    const item = db.findById('ga_items', req.body.itemId);
    if (!item) return res.error('Barang tidak ditemukan.', 400);
    const qty = Number(req.body.qty);
    if (!Number.isFinite(qty) || qty <= 0 || Math.floor(qty) !== qty) return res.error('Jumlah harus bilangan bulat positif.', 400);
    const purpose = clean(req.body.purpose, 500);
    if (!purpose) return res.error('Keperluan wajib diisi.', 400);
    let request;
    try {
      request = ctx.approvalEngine.createRequest({
        employeeId: req.user.id, employeeName: req.user.name,
        department: req.user.department || 'General', type: 'GA_ITEM',
        title: `Permintaan Barang: ${item.name}`,
        details: `Minta ${qty} ${item.unit} ${item.name} — ${purpose}`,
        amount: 0
      });
    } catch (e) { return res.error(e.message, 400); }
    db.insert('ga_request_links', { requestId: request.id, itemId: item.id, itemName: item.name, unit: item.unit, qty, purpose });
    recordAuditEvent(req, 'CREATE', 'request', request.id, { type: 'GA_ITEM' });
    recordAuditEvent(req, 'GA_ITEM_REQUEST_CREATED', 'ga_item_request', request.id, { item: item.name, qty });
    ctx.notifyApprovers(request);
    ctx.outboxToApprovers(request);
    ctx.dispatchOutbox();
    res.success(ctx.publicRequest(request), 'Permintaan barang masuk antrean approval (Atasan → HR).');
  });
  app.get('/api/ga/item-requests', (req, res) => {
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    let links = db.find('ga_request_links');
    if (!isHR) {
      const mine = new Set(db.find('requests', r => r.employeeId === req.user.id).map(r => r.id));
      links = links.filter(l => mine.has(l.requestId));
    }
    const reqs = new Map(db.find('requests').map(r => [r.id, r]));
    const items = new Map(db.find('ga_items').map(i => [i.id, i]));
    const moveByReq = new Map(db.find('ga_stock_moves', m => m.kind === 'OUT').map(m => [m.requestId, m]));
    const rows = links.map(l => {
      const r = reqs.get(l.requestId);
      const item = items.get(l.itemId);
      return {
        ...l, request: r ? ctx.publicRequest(r) : null,
        currentStock: item ? item.stock : null, itemExists: !!item,
        move: moveByReq.get(l.requestId) || null
      };
    }).sort((a, b) => String((b.request && b.request.createdAt) || '').localeCompare(String((a.request && a.request.createdAt) || '')));
    res.success(rows);
  });
  // ============ REIMBURSEMENT GA (B1c) ============
  // Jembatan GA -> Finance: klaim dari tab GA menjadi request engine
  // tipe REIMBURSEMENT (alur bawaan Manager -> Finance, +Director bila
  // nominal > Rp 5.000.000; bisa ditimpa lewat modul Approval).
  const GA_REIMB_CATEGORIES = ['TRANSPORT', 'KONSUMSI', 'ATK', 'PERAWATAN', 'AKOMODASI', 'LAINNYA'];
  app.post('/api/ga/reimbursements', (req, res) => {
    const purpose = clean(req.body.purpose, 500);
    const amount = Number(req.body.amount);
    const category = String(req.body.category || 'LAINNYA').toUpperCase();
    if (!purpose) return res.error('Keperluan wajib diisi.', 400);
    if (!Number.isFinite(amount) || amount <= 0) return res.error('Nominal harus lebih dari 0.', 400);
    if (!GA_REIMB_CATEGORIES.includes(category)) return res.error('Kategori tidak dikenal.', 400);
    let attachmentName = null;
    let attachmentData = null;
    if (req.body.attachment && req.body.attachment.dataUrl) {
      if (typeof req.body.attachment.dataUrl !== 'string' || !req.body.attachment.dataUrl.startsWith('data:') || req.body.attachment.dataUrl.length > 3_000_000) {
        return res.error('Lampiran tidak valid atau melebihi batas 2 MB.', 400);
      }
      attachmentName = String(req.body.attachment.name || 'lampiran').slice(0, 120);
      attachmentData = req.body.attachment.dataUrl;
    }
    let request;
    try {
      request = ctx.approvalEngine.createRequest({
        employeeId: req.user.id, employeeName: req.user.name,
        department: req.user.department || 'General', type: 'REIMBURSEMENT',
        title: purpose.slice(0, 200),
        details: `Kategori: ${category} — ${purpose}`,
        amount, attachmentName, attachmentData
      });
    } catch (e) { return res.error(e.message, 400); }
    db.insert('ga_reimb_links', { requestId: request.id, category, purpose });
    recordAuditEvent(req, 'CREATE', 'request', request.id, { type: 'REIMBURSEMENT', amount });
    recordAuditEvent(req, 'GA_REIMB_CREATED', 'ga_reimb', request.id, { category, amount });
    ctx.notifyApprovers(request);
    ctx.outboxToApprovers(request);
    ctx.dispatchOutbox();
    res.success(ctx.publicRequest(request), 'Klaim reimbursement masuk antrean approval (Manager → Finance).');
  });
  app.get('/api/ga/reimbursements', (req, res) => {
    const canSeeAll = ['HR', 'FINANCE', 'SUPERADMIN'].includes(req.user.role);
    let links = db.find('ga_reimb_links');
    if (!canSeeAll) {
      const mine = new Set(db.find('requests', r => r.employeeId === req.user.id).map(r => r.id));
      links = links.filter(l => mine.has(l.requestId));
    }
    if (req.query.status) {
      const reqs0 = new Map(db.find('requests').map(r => [r.id, r]));
      links = links.filter(l => (reqs0.get(l.requestId) || {}).overallStatus === String(req.query.status).toUpperCase());
    }
    const reqs = new Map(db.find('requests').map(r => [r.id, r]));
    const rows = links.map(l => ({
      ...l, request: reqs.get(l.requestId) ? ctx.publicRequest(reqs.get(l.requestId)) : null
    })).sort((a, b) => String((b.request && b.request.createdAt) || '').localeCompare(String((a.request && a.request.createdAt) || '')));
    res.success(rows);
  });

  // ============ PEMESANAN TIKET PERJALANAN (baru, 27 Okt 2026) ============
  // Berbeda dari ga_tickets (perawatan & helpdesk): ini pemesanan tiket
  // perjalanan dinas — pesawat, kereta, travel, bus. Karyawan mengajukan,
  // HR memproses, menandai dipesan (dengan kode booking), menyelesaikan,
  // atau menolak. Bukan approval engine — alur status HR seperti tiket.
  const TRAVEL_TYPES = ['PESAWAT', 'KERETA', 'TRAVEL', 'BUS', 'LAINNYA'];
  const TRAVEL_STATUSES = ['DIAJUKAN', 'DIPROSES', 'DIPESAN', 'SELESAI', 'DITOLAK'];
  app.get('/api/ga/travel-tickets', (req, res) => {
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    let list = db.find('ga_travel_tickets');
    if (!isHR) list = list.filter(t => t.requesterId === req.user.id);
    if (req.query.status) list = list.filter(t => t.status === String(req.query.status).toUpperCase());
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list);
  });
  app.post('/api/ga/travel-tickets', (req, res) => {
    const transportType = String(req.body.transportType || 'PESAWAT').toUpperCase();
    const origin = clean(req.body.origin, 200);
    const destination = clean(req.body.destination, 200);
    const departureDate = String(req.body.departureDate || '');
    const returnDate = String(req.body.returnDate || '');
    const purpose = clean(req.body.purpose, 500);
    const passengerName = clean(req.body.passengerName, 200) || (req.user.name || '');
    const estimatedCost = req.body.estimatedCost !== undefined && req.body.estimatedCost !== '' ? Number(req.body.estimatedCost) : null;
    if (!TRAVEL_TYPES.includes(transportType)) return res.error('Jenis transportasi tidak dikenal.', 400);
    if (!origin) return res.error('Kota asal wajib diisi.', 400);
    if (!destination) return res.error('Kota tujuan wajib diisi.', 400);
    if (!isDateStr(departureDate)) return res.error('Tanggal berangkat tidak valid (YYYY-MM-DD).', 400);
    if (returnDate && !isDateStr(returnDate)) return res.error('Tanggal pulang tidak valid (YYYY-MM-DD).', 400);
    if (returnDate && returnDate < departureDate) return res.error('Tanggal pulang tidak boleh sebelum tanggal berangkat.', 400);
    if (!purpose) return res.error('Keperluan perjalanan wajib diisi.', 400);
    if (estimatedCost !== null && (!Number.isFinite(estimatedCost) || estimatedCost < 0)) return res.error('Estimasi biaya tidak valid.', 400);
    const ticket = db.insert('ga_travel_tickets', {
      transportType, origin, destination, departureDate, returnDate: returnDate || null,
      purpose, passengerName, estimatedCost,
      status: 'DIAJUKAN', bookingRef: '', note: '',
      requesterId: req.user.id, requesterName: req.user.name || ''
    });
    recordAuditEvent(req, 'GA_TRAVEL_TICKET_CREATED', 'ga_travel_ticket', ticket.id, { transportType, destination });
    res.success(ticket, 'Pemesanan tiket diajukan.');
  });
  app.patch('/api/ga/travel-tickets/:id', hr, (req, res) => {
    const ticket = db.findById('ga_travel_tickets', req.params.id);
    if (!ticket) return res.error('Pemesanan tiket tidak ditemukan.', 404);
    const updates = {};
    const terminal = ['SELESAI', 'DITOLAK'].includes(ticket.status);
    if (req.body.status !== undefined) {
      const next = String(req.body.status).toUpperCase();
      if (!TRAVEL_STATUSES.includes(next)) return res.error('Status tidak dikenal.', 400);
      if (terminal) return res.error('Pemesanan yang sudah selesai/ditolak tidak bisa diubah statusnya.', 400);
      if (ticket.status === 'DIAJUKAN' && !['DIPROSES', 'DITOLAK'].includes(next)) return res.error('Pemesanan baru harus diproses dulu sebelum dipesan/diselesaikan.', 400);
      if (ticket.status === 'DIPROSES' && !['DIPESAN', 'DITOLAK'].includes(next)) return res.error('Pemesanan yang diproses hanya bisa dipesan atau ditolak.', 400);
      if (ticket.status === 'DIPESAN' && !['SELESAI', 'DITOLAK'].includes(next)) return res.error('Pemesanan yang sudah dipesan hanya bisa diselesaikan atau ditolak.', 400);
      updates.status = next;
    }
    if (req.body.bookingRef !== undefined) updates.bookingRef = clean(req.body.bookingRef, 100);
    if (req.body.note !== undefined) updates.note = clean(req.body.note, 1000);
    const updated = db.update('ga_travel_tickets', ticket.id, updates);
    recordAuditEvent(req, 'GA_TRAVEL_TICKET_UPDATED', 'ga_travel_ticket', ticket.id, { fields: Object.keys(updates) });
    res.success(updated, 'Pemesanan tiket diperbarui.');
  });
  app.delete('/api/ga/travel-tickets/:id', hr, (req, res) => {
    const ticket = db.findById('ga_travel_tickets', req.params.id);
    if (!ticket) return res.error('Pemesanan tiket tidak ditemukan.', 404);
    db.delete('ga_travel_tickets', ticket.id);
    recordAuditEvent(req, 'GA_TRAVEL_TICKET_DELETED', 'ga_travel_ticket', ticket.id, { destination: ticket.destination });
    res.success(null, 'Pemesanan tiket dihapus.');
  });

  // ============ PEMINJAMAN & PENGEMBALIAN KENDARAAN (baru, 27 Okt 2026) ============
  // Terpisah dari logbook: pinjaman adalah janji pakai (status DIPINJAM),
  // pengembalian menutup pinjaman DAN otomatis mencatat logbook, supaya
  // pemakaian tidak dicatat dua kali.
  app.get('/api/ga/vehicle-loans', (req, res) => {
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    let list = db.find('ga_vehicle_loans');
    if (!isHR) list = list.filter(l => l.userId === req.user.id);
    const vehicles = new Map(db.find('ga_vehicles').map(v => [v.id, v]));
    // Pengayaan untuk pinjaman lama (sebelum field divisi/atasan ada):
    // divisi & atasan diambil dari data karyawan peminjam bila belum tersimpan.
    const employees = new Map(db.find('employees').map(e => [e.id, e]));
    const byName = new Map();
    for (const e of db.find('employees')) { const n = String(e.name || '').toLowerCase(); if (n && !byName.has(n)) byName.set(n, e); }
    list = list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.success(list.map(l => {
      const emp = employees.get(l.userId) || byName.get(String(l.userName || '').toLowerCase()) || null;
      const sup = emp && emp.supervisorId ? employees.get(emp.supervisorId) : null;
      return { ...l,
        borrowerName: l.borrowerName || l.userName || '',
        borrowerDivision: l.borrowerDivision || (emp ? emp.department || '' : ''),
        supervisorName: l.supervisorName || (sup ? sup.name || '' : ''),
        plate: (vehicles.get(l.vehicleId) || {}).plate || l.plate || '',
        vehicleName: [ (vehicles.get(l.vehicleId) || {}).brand || '', (vehicles.get(l.vehicleId) || {}).model || '' ].filter(Boolean).join(' ') };
    }));
  });
  app.post('/api/ga/vehicle-loans', (req, res) => {
    const vehicle = db.findById('ga_vehicles', req.body.vehicleId);
    if (!vehicle) return res.error('Kendaraan tidak ditemukan.', 404);
    if (vehicle.status !== 'AKTIF') return res.error('Kendaraan tidak aktif.', 400);
    if (db.findOne('ga_vehicle_loans', l => l.vehicleId === vehicle.id && l.status === 'DIPINJAM')) return res.error('Kendaraan sedang dipinjam.', 409);
    const borrowDate = String(req.body.borrowDate || today());
    const plannedReturnDate = String(req.body.plannedReturnDate || '');
    const purpose = clean(req.body.purpose, 500);
    const kmStart = req.body.kmStart !== undefined && req.body.kmStart !== '' ? Number(req.body.kmStart) : null;
    if (!isDateStr(borrowDate)) return res.error('Tanggal pinjam tidak valid (YYYY-MM-DD).', 400);
    if (plannedReturnDate && !isDateStr(plannedReturnDate)) return res.error('Tanggal rencana kembali tidak valid (YYYY-MM-DD).', 400);
    if (plannedReturnDate && plannedReturnDate < borrowDate) return res.error('Tanggal rencana kembali tidak boleh sebelum tanggal pinjam.', 400);
    if (!purpose) return res.error('Keperluan peminjaman wajib diisi.', 400);
    if (kmStart !== null && (!Number.isFinite(kmStart) || kmStart < 0)) return res.error('KM awal tidak valid.', 400);
    // Peminjam, divisi, dan atasan langsung (27 Okt 2026): nama boleh
    // berbeda dari pembuat (HR meminjamkan untuk orang lain). Bila nama
    // cocok dengan satu karyawan, divisi/atasan diambil dari data karyawan
    // itu bila form kosong; bila tidak cocok, pakai yang diketik di form.
    const borrowerName = clean(req.body.borrowerName, 200) || req.user.name || '';
    let borrowerEmp = null;
    if (borrowerName) {
      const cands = db.find('employees').filter(e => String(e.name || '').toLowerCase() === borrowerName.toLowerCase());
      if (cands.length === 1) borrowerEmp = cands[0];
    }
    const borrowerDivision = clean(req.body.borrowerDivision, 200) || (borrowerEmp ? borrowerEmp.department || '' : (req.user.department || ''));
    let supervisorName = clean(req.body.supervisorName, 200);
    if (!supervisorName && borrowerEmp && borrowerEmp.supervisorId) {
      const sup = db.findById('employees', borrowerEmp.supervisorId);
      if (sup) supervisorName = sup.name || '';
    }
    if (!supervisorName && req.user.supervisorId) {
      const sup = db.findById('employees', req.user.supervisorId);
      if (sup) supervisorName = sup.name || '';
    }
    const loan = db.insert('ga_vehicle_loans', {
      vehicleId: vehicle.id, plate: vehicle.plate,
      userId: borrowerEmp ? borrowerEmp.id : req.user.id, userName: borrowerName,
      borrowerName, borrowerDivision, supervisorName,
      createdById: req.user.id, createdByName: req.user.name || '',
      borrowDate, plannedReturnDate: plannedReturnDate || null, purpose, kmStart,
      status: 'DIPINJAM', returnDate: null, kmEnd: null, returnNote: ''
    });
    recordAuditEvent(req, 'GA_VEHICLE_LOAN_CREATED', 'ga_vehicle_loan', loan.id, { plate: vehicle.plate });
    res.success(loan, 'Kendaraan berhasil dipinjam.');
  });
  app.post('/api/ga/vehicle-loans/:id/return', (req, res) => {
    const loan = db.findById('ga_vehicle_loans', req.params.id);
    if (!loan) return res.error('Peminjaman tidak ditemukan.', 404);
    if (loan.status !== 'DIPINJAM') return res.error('Peminjaman ini sudah ditutup.', 400);
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    if (!isHR && loan.userId !== req.user.id) return res.error('Hanya peminjam atau HR yang bisa mengembalikan.', 403);
    const returnDate = String(req.body.returnDate || today());
    const kmEnd = req.body.kmEnd !== undefined && req.body.kmEnd !== '' ? Number(req.body.kmEnd) : null;
    if (!isDateStr(returnDate)) return res.error('Tanggal kembali tidak valid (YYYY-MM-DD).', 400);
    if (kmEnd !== null && (!Number.isFinite(kmEnd) || kmEnd < 0)) return res.error('KM akhir tidak valid.', 400);
    if (loan.kmStart !== null && kmEnd !== null && kmEnd < loan.kmStart) return res.error('KM akhir tidak boleh di bawah KM awal.', 400);
    const updated = db.update('ga_vehicle_loans', loan.id, { status: 'DIKEMBALIKAN', returnDate, kmEnd, returnNote: clean(req.body.returnNote, 500) });
    db.insert('ga_logbook', { vehicleId: loan.vehicleId, date: returnDate, purpose: loan.purpose, kmStart: loan.kmStart, kmEnd, note: clean(req.body.returnNote, 500) || 'Pengembalian pinjaman', userId: loan.userId, userName: loan.userName });
    recordAuditEvent(req, 'GA_VEHICLE_LOAN_RETURNED', 'ga_vehicle_loan', loan.id, { plate: loan.plate });
    res.success(updated, 'Kendaraan berhasil dikembalikan dan logbook tercatat.');
  });
  app.post('/api/ga/vehicle-loans/:id/cancel', (req, res) => {
    const loan = db.findById('ga_vehicle_loans', req.params.id);
    if (!loan) return res.error('Peminjaman tidak ditemukan.', 404);
    if (loan.status !== 'DIPINJAM') return res.error('Peminjaman ini sudah ditutup.', 400);
    const isHR = ['HR', 'SUPERADMIN'].includes(req.user.role);
    if (!isHR && loan.userId !== req.user.id) return res.error('Hanya peminjam atau HR yang bisa membatalkan.', 403);
    const updated = db.update('ga_vehicle_loans', loan.id, { status: 'DIBATALKAN' });
    recordAuditEvent(req, 'GA_VEHICLE_LOAN_CANCELLED', 'ga_vehicle_loan', loan.id, { plate: loan.plate });
    res.success(updated, 'Peminjaman dibatalkan.');
  });
}

module.exports = { registerGA };
