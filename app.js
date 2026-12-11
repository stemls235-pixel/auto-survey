/* AUTO SURVEY — local-first resurvey helper. No form credentials are stored. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const DB_NAME = 'auto-survey-local';
  const DB_VERSION = 1;
  const STORE = 'workspace';
  const state = { customers: [], photos: [], excelName: '', archiveName: '', selectedCode: null };
  let db = null;
  let deferredInstallPrompt = null;
  let toastTimer = null;
  const photoMap = new Map();

  function notify(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }
  function setMessage(message, type = '') {
    const el = $('importMessage');
    el.textContent = message;
    el.className = `message ${type}`.trim();
  }
  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  }
  function normalizeCode(value) {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'number' && Number.isFinite(value)) return String(Math.trunc(value));
    return String(value).trim().replace(/\.0$/, '').replace(/\s/g, '');
  }
  function displayName(name, code) {
    return String(name || '').replace(new RegExp('^' + code + '[-\\s]*', 'i'), '').trim() || String(name || 'Tanpa nama');
  }
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(STORE)) database.createObjectStore(STORE);
      };
      req.onsuccess = () => { db = req.result; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }
  function idbGet(key) {
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function idbPut(key, value) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  function idbDelete(key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  async function saveState() {
    if (!db) return;
    await idbPut('main', {
      customers: state.customers,
      photos: state.photos,
      excelName: state.excelName,
      archiveName: state.archiveName,
      selectedCode: state.selectedCode
    });
  }
  async function restoreState() {
    const saved = await idbGet('main');
    if (!saved) return;
    state.customers = saved.customers || [];
    state.photos = saved.photos || [];
    state.excelName = saved.excelName || '';
    state.archiveName = saved.archiveName || '';
    state.selectedCode = saved.selectedCode || null;
    rebuildPhotoMap();
    render();
    if (state.customers.length || state.photos.length) setMessage('Data sebelumnya dipulihkan dari penyimpanan perangkat.', 'good');
  }
  function rebuildPhotoMap() {
    photoMap.clear();
    const knownCodes = new Set(state.customers.map(customer => String(customer.code || '')));

    function findKnownCode(text) {
      const source = String(text || '');
      const pattern = /(^|[^\d])(\d{8})(?!\d)/g;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        if (knownCodes.has(match[2])) return match[2];
      }
      return null;
    }

    function suffixAfterCode(name, code) {
      const basename = String(name || '').split(/[\\/]/).pop();
      const stem = basename.replace(/\.(jpe?g|png|webp|heic|bmp)$/i, '');
      const position = stem.indexOf(String(code));
      if (position < 0) return '';
      const tail = stem.slice(position + String(code).length)
        .replace(/^[\s_-]+/, '')
        .replace(/[\s_-]+/g, '')
        .toUpperCase();
      const match = tail.match(/^(FF|[CFX])\d*$/);
      return match ? match[1] : '';
    }

    for (const photo of state.photos) {
      const pathname = String(photo.pathname || photo.name || '');
      const filename = String(photo.name || pathname.split(/[\\/]/).pop() || '');
      const code = findKnownCode(filename) || findKnownCode(pathname);
      if (!code) continue;

      const suffix = suffixAfterCode(filename, code) || suffixAfterCode(pathname, code);
      const descriptor = (filename + ' ' + pathname)
        .replace(/\.(jpe?g|png|webp|heic|bmp)(?=$|\s)/ig, ' ')
        .split(code).join(' ')
        .toLowerCase();
      const tokens = descriptor.split(/[^a-z0-9]+/).filter(Boolean);

      const isExtra = suffix === 'C' || suffix === 'F' || suffix === 'FF' || tokens.some(token =>
        ['xx', 'extra', 'tambahan', 'additional', 'other'].includes(token) ||
        /^x{2,}$/.test(token)
      );
      const explicitInner = tokens.some(token =>
        ['dalam', 'inner', 'inside', 'interior'].includes(token)
      );
      const explicitOuter = tokens.some(token =>
        ['depan', 'luar', 'front', 'outer', 'exterior'].includes(token)
      );
      const legacyInner = suffix === 'X' || tokens.includes('x');
      const isInner = !isExtra && (
        explicitInner || (!explicitOuter && legacyInner)
      );
      const isOuter = !isExtra && !isInner && explicitOuter;

      if (!photoMap.has(code)) {
        photoMap.set(code, { outer: null, inner: null, extras: [] });
      }
      const entry = photoMap.get(code);

      if (isExtra) {
        entry.extras.push(photo);
      } else if (isInner) {
        if (!entry.inner) entry.inner = photo;
        else entry.extras.push(photo);
      } else if (isOuter || !entry.outer) {
        if (!entry.outer) entry.outer = photo;
        else entry.extras.push(photo);
      } else {
        entry.extras.push(photo);
      }
    }
  }

  function getCustomerPhotos(customer) {
    const entry = photoMap.get(customer.code) || { outer: null, inner: null, extras: [] };
    const outer = entry.outer || entry.inner || null;
    const inner = entry.inner || entry.outer || null;
    return {
      outer, inner,
      outerFallback: !!(!entry.outer && entry.inner),
      innerFallback: !!(!entry.inner && entry.outer),
      extras: entry.extras || []
    };
  }
  function selectedCustomer() {
    return state.customers.find(c => c.code === state.selectedCode) || null;
  }
  function nextPending() {
    return state.customers.find(c => c.status !== 'Terkirim') || state.customers[0] || null;
  }
  function selectNextPending() {
    const next = nextPending();
    state.selectedCode = next ? next.code : null;
    saveState().catch(() => {});
    render();
  }
  function photoObjectUrl(photo) {
    if (!photo || !photo.blob) return '';
    return URL.createObjectURL(photo.blob);
  }
  function safeExt(name) {
    const ext = String(name || '').split('.').pop().toLowerCase();
    return ['jpg','jpeg','png','webp','heic','bmp'].includes(ext) ? ext : 'jpg';
  }
  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }
  function downloadCustomerPhoto(role) {
    const customer = selectedCustomer();
    if (!customer) return;
    const photos = getCustomerPhotos(customer);
    const photo = role === 'outer' ? photos.outer : photos.inner;
    if (!photo || !photo.blob) return notify('Foto belum tersedia.');
    const suffix = role === 'outer' ? 'LUAR' : 'DALAM';
    downloadBlob(photo.blob, `${customer.code}_${suffix}.${safeExt(photo.name)}`);
    notify(`Foto ${suffix.toLowerCase()} disimpan ke perangkat.`);
  }
  function renderPreview(targetId, photo, label) {
    const el = $(targetId);
    if (!photo || !photo.blob) {
      el.innerHTML = `<span>${label}</span>`;
      return;
    }
    const url = photoObjectUrl(photo);
    el.innerHTML = `<img src="${url}" alt="${escapeHtml(label)}" loading="lazy">`;
    const img = el.querySelector('img');
    img.addEventListener('error', () => { el.innerHTML = `<span>Pratinjau tidak tersedia</span>`; URL.revokeObjectURL(url); }, { once: true });
    img.addEventListener('load', () => URL.revokeObjectURL(url), { once: true });
  }
  function renderCurrent() {
    const customer = selectedCustomer();
    const empty = $('emptyState');
    const detail = $('customerDetail');
    if (!customer) {
      empty.classList.remove('hidden');
      detail.classList.add('hidden');
      $('statusBadge').className = 'status-badge pending';
      $('statusBadge').textContent = 'MENUNGGU';
      $('queueHint').textContent = 'Impor file untuk melihat customer.';
      return;
    }
    empty.classList.add('hidden');
    detail.classList.remove('hidden');
    $('queueHint').textContent = `Urutan ${state.customers.findIndex(c => c.code === customer.code) + 1} dari ${state.customers.length}`;
    $('currentCode').textContent = customer.code;
    $('currentName').textContent = customer.displayName || customer.name;
    const status = customer.status || 'Menunggu';
    $('statusBadge').className = `status-badge ${status === 'Terkirim' ? 'sent' : status === 'Perlu dicek' ? 'review' : 'pending'}`;
    $('statusBadge').textContent = status.toUpperCase();
    const photos = getCustomerPhotos(customer);
    renderPreview('outerPreview', photos.outer, 'Foto luar');
    renderPreview('innerPreview', photos.inner, 'Foto dalam');
    $('outerFileName').textContent = photos.outer ? (photos.outerFallback ? `${photos.outer.name} · dipakai ulang` : photos.outer.name) : 'Belum ditemukan';
    $('innerFileName').textContent = photos.inner ? (photos.innerFallback ? `${photos.inner.name} · dipakai ulang` : photos.inner.name) : 'Belum ditemukan';
    $('downloadOuterBtn').disabled = !photos.outer;
    $('downloadInnerBtn').disabled = !photos.inner;
    $('openFormBtn').disabled = !customer.link;
    $('markSentBtn').disabled = status === 'Terkirim';
    $('needsReviewBtn').disabled = status === 'Terkirim';
    $('nextBtn').disabled = state.customers.length < 2;
    const notice = $('photoNotice');
    const issues = [];
    if (!photos.outer) issues.push('Foto luar belum ditemukan.');
    if (!photos.inner) issues.push('Foto dalam belum ditemukan.');
    if (photos.outerFallback) issues.push('Foto luar tidak ditemukan; foto dalam akan dipakai ulang untuk kolom foto luar.');
    if (photos.innerFallback) issues.push('Foto berakhiran X tidak ditemukan; sesuai aturan kerja, foto luar akan dipakai juga untuk kolom foto dalam.');
    if (photos.extras.length) issues.push(`${photos.extras.length} foto tambahan ditemukan (akhiran XX atau duplikat), periksa sebelum digunakan.`);
    if (issues.length) {
      notice.textContent = issues.join(' ');
      notice.classList.remove('hidden');
      notice.classList.toggle('error', !photos.outer || !photos.inner);
    } else notice.classList.add('hidden');
    const extra = $('extraPhotoRow');
    if (photos.extras.length) {
      extra.classList.remove('hidden');
      extra.innerHTML = `Foto tambahan: ${photos.extras.map(p => `<button type="button" data-extra="${escapeHtml(p.name)}">${escapeHtml(p.name)}</button>`).join(' · ')}`;
    } else extra.classList.add('hidden');
  }
  function renderList() {
    const query = $('searchInput').value.trim().toLowerCase();
    const filtered = state.customers.filter(c => `${c.code} ${c.name} ${c.displayName}`.toLowerCase().includes(query));
    $('listCount').textContent = `${filtered.length} dari ${state.customers.length} customer`;
    const list = $('customerList');
    if (!filtered.length) {
      list.innerHTML = '<div class="list-empty">Tidak ada customer yang cocok.</div>';
      return;
    }
    list.innerHTML = filtered.map(c => {
      const status = c.status || 'Menunggu';
      const cls = status === 'Terkirim' ? 'sent' : status === 'Perlu dicek' ? 'review' : '';
      const photo = getCustomerPhotos(c);
      const photoLabel = !photo.outer ? 'Foto luar belum ada' : !photo.inner ? 'Foto dalam belum ada' : photo.innerFallback ? 'Foto dalam memakai foto luar' : 'Foto lengkap';
      return `<div class="customer-row">
        <div class="row-main"><strong>${escapeHtml(c.code)} · ${escapeHtml(c.displayName || c.name)}</strong><small>${escapeHtml(photoLabel)}</small></div>
        <span class="row-status ${cls}">${escapeHtml(status.toUpperCase())}</span>
        <button class="row-open" type="button" data-select="${escapeHtml(c.code)}">Pilih</button>
      </div>`;
    }).join('');
  }
  function renderStats() {
    const total = state.customers.length;
    const sent = state.customers.filter(c => c.status === 'Terkirim').length;
    const remaining = total - sent;
    const percent = total ? Math.round(sent / total * 100) : 0;
    $('customerCount').textContent = total;
    $('photoCount').textContent = state.photos.length;
    $('sentCount').textContent = sent;
    $('progressText').textContent = `${percent}%`;
    $('progressBar').style.width = `${percent}%`;
    $('remainingText').textContent = total ? `${remaining} customer belum selesai` : 'Belum ada customer';
    $('exportBtn').disabled = !total;
    $('clearBtn').disabled = !total && !state.photos.length;
  }
  function render() {
    $('excelName').textContent = state.excelName || 'Template resurvey .xlsx';
    $('archiveName').textContent = state.archiveName || 'Arsip .rar, .zip, atau .7z';
    renderStats();
    renderCurrent();
    renderList();
  }
  async function importExcel(file) {
    if (!window.XLSX) throw new Error('Modul pembaca Excel belum termuat. Periksa koneksi internet lalu muat ulang aplikasi.');
    const data = await file.arrayBuffer();
    const workbook = XLSX.read(data, { type: 'array', cellDates: true });
    const sheet = workbook.Sheets['LINK GFORM'];
    if (!sheet) throw new Error('Sheet "LINK GFORM" tidak ditemukan di Excel.');
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
    const oldStatus = new Map(state.customers.map(c => [c.code, c.status || 'Menunggu']));
    const customers = [];
    const seen = new Set();
    rows.forEach((row, index) => {
      const code = normalizeCode(row[0]);
      const name = String(row[1] ?? '').trim();
      const link = String(row[3] ?? '').trim();
      if (!/^\d{8}$/.test(code) || !/^https:\/\/docs\.google\.com\/forms\//i.test(link)) return;
      if (seen.has(code)) return;
      seen.add(code);
      customers.push({
        code,
        name: name || code,
        displayName: displayName(name, code),
        link,
        sheetRow: index + 1,
        status: oldStatus.get(code) || 'Menunggu',
        submittedAt: null
      });
    });
    if (!customers.length) throw new Error('Tidak ditemukan baris customer dengan kode 8 digit dan link Google Form pada kolom A, B, dan D.');
    state.customers = customers;
    rebuildPhotoMap();
    state.excelName = file.name;
    if (!state.selectedCode || !customers.some(c => c.code === state.selectedCode)) {
      const next = nextPending();
      state.selectedCode = next ? next.code : customers[0].code;
    }
    await saveState();
    render();
    const sent = customers.filter(c => c.status === 'Terkirim').length;
    setMessage(`${customers.length} customer berhasil dibaca dari sheet LINK GFORM. ${sent ? `${sent} status terkirim dipertahankan.` : 'Siap dicocokkan dengan foto.'}`, 'good');
  }
  function isImage(name, type) {
    return /^image\//i.test(type || '') || /\.(jpe?g|png|webp|heic|bmp)$/i.test(name || '');
  }
  async function importArchive(file) {
    if (!window.filing || !window.filing.FilingBrowser) throw new Error('Modul pembaca RAR/ZIP belum termuat. Periksa koneksi internet lalu muat ulang aplikasi.');
    setMessage('Membaca dan mencocokkan foto… jangan tutup halaman.', '');
    const extractor = new window.filing.FilingBrowser({
      wasmUrl: 'https://unpkg.com/filing/dist/esm/wasm/archive.wasm'
    });
    const extracted = await extractor.extract(file, { locale: 'en' });
    const photos = [];
    for (const item of extracted) {
      const pathname = String(item.pathname || item.filename || '');
      const name = pathname.split(/[\\/]/).pop();
      if (!name || !isImage(name, item.type)) continue;
      const blob = item.file instanceof Blob ? item.file : new Blob([item.data], { type: item.type || 'image/jpeg' });
      photos.push({ name, pathname, type: blob.type || item.type || 'image/jpeg', size: blob.size, blob });
    }
    if (!photos.length) throw new Error('Tidak ditemukan file foto JPG/PNG/WebP di dalam arsip.');
    state.photos = photos;
    state.archiveName = file.name;
    rebuildPhotoMap();
    if (!state.selectedCode) {
      const next = nextPending();
      state.selectedCode = next ? next.code : null;
    }
    await saveState();
    render();
    const matched = state.customers.filter(c => { const entry = photoMap.get(c.code); return !!(entry && (entry.outer || entry.inner)); }).length;
    const paired = state.customers.filter(c => { const entry = photoMap.get(c.code); return !!(entry && entry.outer && entry.inner); }).length;
    setMessage(photos.length + ' foto berhasil diekstrak. ' + matched + ' dari ' + state.customers.length + ' customer memiliki minimal satu foto yang dikenali; ' + paired + ' memiliki foto luar dan dalam terpisah.', 'good');
  }
  function exportCsv() {
    const header = ['Kode Customer','Nama Customer','Status','Foto Luar','Foto Dalam','Link GForm','Waktu Submit'];
    const rows = state.customers.map(c => {
      const p = getCustomerPhotos(c);
      return [c.code, c.name, c.status || 'Menunggu', p.outer?.name || '', p.inner?.name || '', c.link, c.submittedAt || ''];
    });
    const csv = [header, ...rows].map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(';')).join('\r\n');
    downloadBlob(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }), 'Rekap_Auto_Survey.csv');
    notify('Rekap CSV diunduh.');
  }
  async function markStatus(status) {
    const customer = selectedCustomer();
    if (!customer) return;
    if (status === 'Terkirim') {
      const ok = window.confirm('Pastikan Google Form sudah menampilkan konfirmasi bahwa jawaban berhasil dikirim. Tandai customer ini sebagai TERKIRIM?');
      if (!ok) return;
      customer.submittedAt = new Date().toLocaleString('id-ID');
    }
    customer.status = status;
    await saveState();
    if (status === 'Terkirim') {
      const next = state.customers.find(c => c.status !== 'Terkirim');
      state.selectedCode = next ? next.code : customer.code;
      notify('Status tersimpan. Berpindah ke customer berikutnya.');
    } else notify('Customer ditandai perlu dicek.');
    render();
  }
  function openCurrentForm() {
    const customer = selectedCustomer();
    if (!customer || !customer.link) return;
    const win = window.open(customer.link, '_blank', 'noopener');
    if (!win) notify('Popup diblokir. Izinkan pop-up untuk aplikasi ini.');
  }
  async function clearAll() {
    if (!window.confirm('Hapus Excel, foto, dan riwayat dari penyimpanan browser perangkat ini?')) return;
    state.customers = [];
    state.photos = [];
    state.excelName = '';
    state.archiveName = '';
    state.selectedCode = null;
    photoMap.clear();
    await idbDelete('main');
    $('excelInput').value = '';
    $('archiveInput').value = '';
    setMessage('Data lokal telah dihapus.');
    render();
  }
  function bindEvents() {
    $('excelInput').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { setMessage('Membaca Excel…'); await importExcel(file); }
      catch (err) { setMessage(err.message || 'Gagal membaca Excel.', 'error'); }
      event.target.value = '';
    });
    $('archiveInput').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try { await importArchive(file); }
      catch (err) { setMessage(err.message || 'Gagal membaca arsip foto.', 'error'); }
      event.target.value = '';
    });
    $('downloadOuterBtn').addEventListener('click', () => downloadCustomerPhoto('outer'));
    $('downloadInnerBtn').addEventListener('click', () => downloadCustomerPhoto('inner'));
    $('openFormBtn').addEventListener('click', openCurrentForm);
    $('markSentBtn').addEventListener('click', () => markStatus('Terkirim'));
    $('needsReviewBtn').addEventListener('click', () => markStatus('Perlu dicek'));
    $('nextBtn').addEventListener('click', () => {
      const customer = selectedCustomer();
      const next = state.customers.find(c => c.code !== customer?.code && c.status !== 'Terkirim') || state.customers.find(c => c.code !== customer?.code);
      if (next) { state.selectedCode = next.code; saveState().catch(() => {}); render(); }
    });
    $('copyCodeBtn').addEventListener('click', async () => {
      const c = selectedCustomer(); if (!c) return;
      try { await navigator.clipboard.writeText(c.code); notify('Kode customer disalin.'); }
      catch { notify(`Kode customer: ${c.code}`); }
    });
    $('customerList').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-select]');
      if (btn) { state.selectedCode = btn.dataset.select; saveState().catch(() => {}); render(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    });
    $('extraPhotoRow').addEventListener('click', (event) => {
      const btn = event.target.closest('[data-extra]');
      if (!btn) return;
      const photo = state.photos.find(p => p.name === btn.dataset.extra);
      const customer = selectedCustomer();
      if (photo && customer) downloadBlob(photo.blob, `${customer.code}_TAMBAHAN.${safeExt(photo.name)}`);
    });
    $('searchInput').addEventListener('input', renderList);
    $('exportBtn').addEventListener('click', exportCsv);
    $('clearBtn').addEventListener('click', clearAll);
    $('installBtn').addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      $('installBtn').classList.add('hidden');
    });
    window.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault();
      deferredInstallPrompt = event;
      $('installBtn').classList.remove('hidden');
    });
  }
  async function init() {
    bindEvents();
    try {
      await openDb();
      await restoreState();
    } catch (err) {
      setMessage('Penyimpanan browser tidak tersedia. Data mungkin tidak bertahan setelah halaman ditutup.', 'error');
    }
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }
  window.addEventListener('auto-survey-refresh', async () => {
    try {
      const saved = await idbGet('main');
      if (!saved) return;
      state.customers = saved.customers || [];
      state.photos = saved.photos || [];
      state.excelName = saved.excelName || '';
      state.archiveName = saved.archiveName || '';
      state.selectedCode = saved.selectedCode || state.selectedCode;
      rebuildPhotoMap();
      render();
      setMessage('Status resurvey diperbarui oleh Auto Survey Assistant.', 'good');
    } catch (error) {
      console.warn('Gagal menyegarkan status Auto Survey:', error);
    }
  });
  document.addEventListener('DOMContentLoaded', init);
})();
