const STATE_KEY = "run";

async function getRun() {
  const data = await chrome.storage.local.get(STATE_KEY);
  return data[STATE_KEY] || null;
}

async function saveRun(run) {
  await chrome.storage.local.set({ [STATE_KEY]: run });
}

async function readPhotoFromWorkspace(code, role, extraIndex = 0, category = "") {
  const request = indexedDB.open("auto-survey-local", 1);
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction("workspace", "readonly");
  const saved = await new Promise((resolve, reject) => {
    const req = tx.objectStore("workspace").get("main");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  if (!saved) return { ok: false, error: "Data Auto Survey tidak tersedia." };

  const knownCodes = new Set((saved.customers || []).map(c => String(c.code || "")));
  const map = new Map();

  function findCode(text) {
    const re = /(^|[^\d])(\d{8})(?!\d)/g;
    let match;
    while ((match = re.exec(String(text || ""))) !== null) {
      if (knownCodes.has(match[2])) return match[2];
    }
    return null;
  }

  function suffixAfterCode(name, customerCode) {
    const basename = String(name || "").split(/[\\/]/).pop();
    const stem = basename.replace(/\.(jpe?g|png|webp|heic|bmp)$/i, "");
    const position = stem.indexOf(String(customerCode));
    if (position < 0) return "";
    const tail = stem.slice(position + String(customerCode).length)
      .replace(/^[\s_-]+/, "")
      .replace(/[\s_-]+/g, "")
      .toUpperCase();
    const match = tail.match(/^(FF|[CFX])\d*$/);
    return match ? match[1] : "";
  }

  for (const photo of (saved.photos || [])) {
    const pathname = String(photo.pathname || photo.name || "");
    const filename = String(photo.name || pathname.split(/[\\/]/).pop() || "");
    const found = findCode(filename) || findCode(pathname);
    if (!found) continue;

    const suffix = suffixAfterCode(filename, found) || suffixAfterCode(pathname, found);
    const tokens = (filename + " " + pathname)
      .split(found)
      .join(" ")
      .replace(/\.(jpe?g|png|webp|heic|bmp)(?=$|\s)/ig, " ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);

    const categoryExtra = suffix === "C" ? "chiller" : suffix === "F" ? "freezer" : suffix === "FF" ? "freezerInside" : "";
    const genericExtra = tokens.some(t =>
      ["xx", "extra", "tambahan", "additional", "other"].includes(t) || /^x{2,}$/.test(t)
    );
    const inner = !categoryExtra && !genericExtra && (
      suffix === "X" || tokens.some(t => ["dalam", "inner", "inside", "interior", "x"].includes(t))
    );
    const outer = !categoryExtra && !genericExtra && !inner &&
      tokens.some(t => ["luar", "depan", "front", "outer", "exterior"].includes(t));

    if (!map.has(found)) {
      map.set(found, { outer: null, inner: null, extras: [], chiller: [], freezer: [], freezerInside: [] });
    }
    const entry = map.get(found);

    if (categoryExtra === "chiller") entry.chiller.push(photo);
    else if (categoryExtra === "freezer") entry.freezer.push(photo);
    else if (categoryExtra === "freezerInside") entry.freezerInside.push(photo);
    else if (genericExtra) entry.extras.push(photo);
    else if (inner) {
      if (!entry.inner) entry.inner = photo;
      else entry.extras.push(photo);
    } else if (outer || !entry.outer) {
      if (!entry.outer) entry.outer = photo;
      else entry.extras.push(photo);
    } else {
      entry.extras.push(photo);
    }
  }

  const entry = map.get(String(code));
  if (!entry) return { ok: false, error: "Foto untuk customer " + code + " tidak ditemukan." };

  let photo = null;
  if (role === "extra") {
    let candidates = [];
    if (category === "freezer") {
      // Foto Freezer pertama: F -> X -> kode customer.
      // Foto isi dalam Freezer kedua: FF -> F -> X -> kode customer.
      // Jika hanya satu foto tersedia, gunakan kembali foto fallback yang sama.
      candidates = Number(extraIndex) > 0
        ? [
            ...entry.freezerInside,
            ...entry.freezer,
            ...(entry.inner ? [entry.inner] : []),
            ...(entry.outer ? [entry.outer] : [])
          ]
        : [
            ...entry.freezer,
            ...(entry.inner ? [entry.inner] : []),
            ...(entry.outer ? [entry.outer] : [])
          ];
    } else {
      // Chiller: C -> X -> kode customer.
      const categoryPhotos = category === "chiller" ? entry.chiller : [];
      candidates = [
        ...categoryPhotos,
        ...(entry.inner ? [entry.inner] : []),
        ...(entry.outer ? [entry.outer] : [])
      ];
    }
    photo = candidates[0] || null;
    if (!photo || !photo.blob) {
      return {
        ok: false,
        error: "Foto tambahan ke-" + (Number(extraIndex || 0) + 1) +
          " untuk " + (category || "customer") + " " + code +
          " tidak ditemukan. Urutan pencarian: " +
          (category === "freezer" && Number(extraIndex) > 0 ? "FF, F, X, lalu kode customer." :
           category === "freezer" ? "F, X, lalu kode customer." : "C, X, lalu kode customer.")
      };
    }
  } else {
    photo = role === "inner" ? (entry.inner || entry.outer) : (entry.outer || entry.inner);
  }

  if (!photo || !photo.blob) return { ok: false, error: "Foto " + role + " customer " + code + " tidak ditemukan." };
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("Gagal membaca foto."));
    reader.readAsDataURL(photo.blob);
  });
  return {
    ok: true,
    name: photo.name || (String(code) + (role === "inner" ? "_X.jpg" : ".jpg")),
    type: photo.type || photo.blob.type || "image/jpeg",
    dataUrl
  };
}

async function markSubmittedInWorkspace(code) {
  const request = indexedDB.open("auto-survey-local", 1);
  const db = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction("workspace", "readwrite");
  const store = tx.objectStore("workspace");
  const saved = await new Promise((resolve, reject) => {
    const req = store.get("main");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  if (!saved) { db.close(); return { ok: false }; }
  const customer = (saved.customers || []).find(c => String(c.code) === String(code));
  if (customer) {
    customer.status = "Terkirim";
    customer.submittedAt = new Date().toLocaleString("id-ID");
  }
  const next = (saved.customers || []).find(c => c.status !== "Terkirim" && c.status !== "Perlu dicek");
  saved.selectedCode = next ? next.code : code;
  store.put(saved, "main");
  await new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Gagal menyimpan status."));
  });
  db.close();
  window.dispatchEvent(new Event("auto-survey-refresh"));
  return { ok: true, nextCode: next ? next.code : null };
}

async function updatePwaStatus(sourceTabId, code) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId: sourceTabId },
      world: "MAIN",
      func: markSubmittedInWorkspace,
      args: [code]
    });
  } catch (error) {
    console.warn("Tidak dapat memperbarui status PWA:", error);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "START_SELECTED_TEST") {
      const queue = Array.isArray(message.queue) ? message.queue.filter(c => c && c.link && c.code) : [];
      if (queue.length !== 1) return { ok: false, error: "Uji customer terpilih harus berisi tepat satu customer." };
      const existing = await getRun();
      if (existing && existing.active) return { ok: false, error: "Antrean otomatis masih berjalan. Jeda terlebih dahulu sebelum menguji customer lain." };

      const backupData = await chrome.storage.local.get("testBackup");
      if (backupData.testBackup) return { ok: false, error: "Masih ada antrean lama yang disimpan dari pengujian sebelumnya. Selesaikan pengujian tersebut terlebih dahulu." };

      const sourceTabId = Number(message.sourceTabId);
      if (!Number.isInteger(sourceTabId)) return { ok: false, error: "Tab sumber Auto Survey tidak valid. Sinkronkan ulang data." };
      const sourceTab = await chrome.tabs.get(sourceTabId).catch(() => null);
      if (!sourceTab || !String(sourceTab.url || "").startsWith("https://stemls235-pixel.github.io/auto-survey/")) {
        return { ok: false, error: "Tab sumber Auto Survey tidak tersedia. Buka kembali aplikasi dan tekan AMBIL DATA AUTO SURVEY." };
      }

      const customer = queue[0];
      let targetUrl;
      try {
        targetUrl = new URL(String(customer.link));
      } catch (_) {
        return { ok: false, error: "Link Google Form customer terpilih tidak valid." };
      }
      if (targetUrl.hostname !== "docs.google.com" || !targetUrl.pathname.startsWith("/forms/")) {
        return { ok: false, error: "Link customer terpilih bukan link Google Forms yang didukung." };
      }

      const shouldBackup = !!(existing && !existing.active && existing.queue && existing.queue[existing.index]);
      if (shouldBackup) await chrome.storage.local.set({ testBackup: existing });

      const run = {
        active: true,
        queue,
        index: 0,
        sourceTabId,
        formTabId: null,
        currentCode: String(customer.code),
        autoSubmit: true,
        isSelectedTest: true,
        statusText: "Uji customer terpilih " + customer.code + " dimulai (1/1). Menunggu Google Form siap…",
        startedAt: Date.now()
      };
      await saveRun(run);
      try {
        const tab = await chrome.tabs.create({ url: targetUrl.href, active: true });
        run.formTabId = tab.id;
        run.statusText = "Google Form customer terpilih " + customer.code + " dibuka. Menunggu halaman siap…";
        await saveRun(run);
        return { ok: true, formTabId: tab.id, code: String(customer.code), preservedPausedQueue: shouldBackup };
      } catch (error) {
        run.active = false;
        run.statusText = "Gagal membuka Google Form customer terpilih: " + (error.message || String(error));
        await saveRun(run);
        if (shouldBackup) {
          await saveRun(existing);
          await chrome.storage.local.remove("testBackup");
        }
        return { ok: false, error: run.statusText };
      }
    }

    if (message.type === "START_AUTOMATION") {
      const queue = Array.isArray(message.queue) ? message.queue.filter(c => c && c.link && c.code) : [];
      if (!queue.length) return { ok: false, error: "Antrean customer kosong." };
      const existing = await getRun();
      if (existing && existing.active) return { ok: false, error: "Masih ada antrean otomatis yang aktif. Jeda atau selesaikan antrean tersebut dahulu." };

      const sourceTabId = Number(message.sourceTabId);
      if (!Number.isInteger(sourceTabId)) return { ok: false, error: "Tab sumber Auto Survey tidak valid. Sinkronkan ulang data." };
      const sourceTab = await chrome.tabs.get(sourceTabId).catch(() => null);
      if (!sourceTab || !String(sourceTab.url || "").startsWith("https://stemls235-pixel.github.io/auto-survey/")) {
        return { ok: false, error: "Tab sumber Auto Survey sudah tidak tersedia. Buka kembali aplikasi dan tekan AMBIL DATA AUTO SURVEY." };
      }

      let firstUrl;
      try {
        firstUrl = new URL(String(queue[0].link));
      } catch (_) {
        return { ok: false, error: "Link Google Form customer pertama tidak valid." };
      }
      if (firstUrl.hostname !== "docs.google.com" || !firstUrl.pathname.startsWith("/forms/")) {
        return { ok: false, error: "Link customer pertama bukan link Google Forms yang didukung: " + firstUrl.hostname };
      }

      const run = {
        active: true,
        queue,
        index: 0,
        sourceTabId,
        formTabId: null,
        currentCode: String(queue[0].code),
        autoSubmit: true,
        statusText: "Menyiapkan Google Form customer " + queue[0].code + " (1/" + queue.length + ")…",
        startedAt: Date.now()
      };
      await saveRun(run);
      try {
        const tab = await chrome.tabs.create({ url: firstUrl.href, active: true });
        run.formTabId = tab.id;
        run.statusText = "Google Form customer " + queue[0].code + " dibuka. Menunggu halaman siap…";
        await saveRun(run);
        return { ok: true, formTabId: tab.id };
      } catch (error) {
        run.active = false;
        run.statusText = "Gagal membuka Google Form: " + (error.message || String(error));
        await saveRun(run);
        return { ok: false, error: run.statusText };
      }
    }

    if (message.type === "RESTART_CURRENT_AUTOMATION") {
      const run = await getRun();
      if (!run) return { ok: false, error: "Tidak ada customer tersimpan untuk diulang." };
      if (run.active) return { ok: false, error: "Antrean masih berjalan. Tekan JEDA OTOMATIS terlebih dahulu sebelum mengulang customer." };
      const current = run.queue && run.queue[run.index];
      if (!current || !current.link || !current.code) return { ok: false, error: "Customer aktif tidak ditemukan dalam antrean." };

      const sourceTab = await chrome.tabs.get(run.sourceTabId).catch(() => null);
      if (!sourceTab || !String(sourceTab.url || "").startsWith("https://stemls235-pixel.github.io/auto-survey/")) {
        return { ok: false, error: "Tab Auto Survey tidak tersedia. Buka kembali aplikasi Auto Survey, lalu tekan AMBIL DATA AUTO SURVEY." };
      }

      const workspaceData = await chrome.storage.local.get("workspace");
      const savedCustomer = workspaceData.workspace && (workspaceData.workspace.customers || []).find(item => String(item.code) === String(current.code));
      if (savedCustomer && savedCustomer.status === "Terkirim") {
        return { ok: false, error: "Customer " + current.code + " sudah berstatus Terkirim. Demi mencegah pengiriman ganda, customer ini tidak dibuka ulang otomatis." };
      }

      let targetUrl;
      try {
        targetUrl = new URL(String(current.link));
      } catch (_) {
        return { ok: false, error: "Link Google Form customer " + current.code + " tidak valid." };
      }
      if (targetUrl.hostname !== "docs.google.com" || !targetUrl.pathname.startsWith("/forms/")) {
        return { ok: false, error: "Link customer saat ini bukan Google Form yang didukung." };
      }

      const remainingQueue = run.queue.slice(run.index);
      let tab = run.formTabId ? await chrome.tabs.get(run.formTabId).catch(() => null) : null;
      try {
        if (tab) {
          await chrome.tabs.update(tab.id, { url: targetUrl.href, active: true });
        } else {
          tab = await chrome.tabs.create({ url: targetUrl.href, active: true });
        }
        run.queue = remainingQueue;
        run.index = 0;
        run.formTabId = tab.id;
        run.currentCode = String(current.code);
        run.active = true;
        run.startedAt = Date.now();
        run.statusText = "Mengulang dari awal customer " + current.code + " (1/" + remainingQueue.length + "). Menunggu Google Form siap…";
        await saveRun(run);
        return { ok: true, code: String(current.code), total: remainingQueue.length, formTabId: tab.id };
      } catch (error) {
        run.active = false;
        run.statusText = "Gagal membuka ulang customer " + current.code + ": " + (error.message || String(error));
        await saveRun(run);
        return { ok: false, error: run.statusText };
      }
    }

    if (message.type === "GET_STATUS") {
      return (await getRun()) || { active: false, statusText: "Belum ada antrean." };
    }

    if (message.type === "PAUSE_AUTOMATION") {
      const run = await getRun();
      if (!run) return { ok: true };
      run.active = false;
      run.statusText = "Antrean otomatis dijeda.";
      await saveRun(run);
      if (run.formTabId) chrome.tabs.sendMessage(run.formTabId, { type: "PAUSE_AUTOMATION" }).catch(() => {});
      return { ok: true };
    }

    if (message.type === "RESUME_AUTOMATION") {
      const run = await getRun();
      if (!run) return { ok: false, error: "Tidak ada antrean tersimpan." };
      if (run.active) return { ok: false, error: "Antrean sudah berjalan." };
      const customer = run.queue && run.queue[run.index];
      if (!customer) return { ok: false, error: "Tidak ada customer aktif yang bisa dilanjutkan." };
      if (!run.formTabId) return { ok: false, error: "Tab Google Form customer saat ini tidak ditemukan. Jangan mulai antrean baru sebelum memeriksa status customer." };

      const formTab = await chrome.tabs.get(run.formTabId).catch(() => null);
      if (!formTab) return { ok: false, error: "Tab Google Form sudah ditutup. Buka kembali link customer " + customer.code + " sebelum melanjutkan." };
      try {
        const expected = new URL(String(customer.link));
        const actual = new URL(String(formTab.url || ""));
        if (expected.hostname !== actual.hostname || expected.pathname !== actual.pathname) {
          return { ok: false, error: "Tab yang terbuka bukan Google Form customer " + customer.code + ". Tab saat ini tidak diubah." };
        }
      } catch (_) {
        return { ok: false, error: "Link Google Form customer saat ini tidak valid." };
      }

      run.active = true;
      run.currentCode = String(customer.code);
      run.statusText = "Memuat perbaikan dan melanjutkan customer " + customer.code + " pada tab yang sama…";
      await saveRun(run);
      try {
        await chrome.scripting.executeScript({
          target: { tabId: run.formTabId, allFrames: true },
          files: ["content.js"]
        });
      } catch (error) {
        run.active = false;
        run.statusText = "Gagal memuat ulang pengendali pada tab Google Form: " + (error.message || String(error));
        await saveRun(run);
        return { ok: false, error: run.statusText };
      }
      return { ok: true, code: String(customer.code), reinjected: true };
    }

    if (message.type === "CONTENT_READY") {
      const run = await getRun();
      if (run && run.active && sender.tab) {
        const customer = run.queue[run.index];
        let matchesCurrentForm = false;
        try {
          const expected = new URL(String(customer && customer.link || ""));
          const actual = new URL(String(sender.tab.url || ""));
          matchesCurrentForm =
            expected.hostname === "docs.google.com" &&
            expected.pathname.startsWith("/forms/") &&
            actual.hostname === expected.hostname &&
            actual.pathname === expected.pathname;
        } catch (_) {}

        // On some mobile Chromium browsers the content-script tab ID can be
        // reported after the tab-create response. Match the active queue URL
        // as a safe fallback instead of leaving the form stuck at "waiting".
        if (customer && (sender.tab.id === run.formTabId || matchesCurrentForm)) {
          if (sender.tab.id !== run.formTabId) {
            run.formTabId = sender.tab.id;
            run.statusText = "Terhubung ke Google Form customer " + customer.code + ".";
            await saveRun(run);
          }
          chrome.tabs.sendMessage(sender.tab.id, {
            type: "START_CUSTOMER",
            customer,
            index: run.index,
            total: run.queue.length,
            autoSubmit: run.autoSubmit
          }, { frameId: sender.frameId }).catch(error => console.warn("Gagal mengirim START_CUSTOMER:", error));
          return { ok: true, started: true };
        }
        if (matchesCurrentForm || !run.formTabId) return { ok: true, waiting: true };
      }
      return { ok: true, started: false, waiting: false };
    }

    if (message.type === "GET_PHOTO") {
      const run = await getRun();
      if (!run || !sender.tab || sender.tab.id !== run.formTabId) return { ok: false, error: "Sesi otomatisasi tidak cocok." };
      const results = await chrome.scripting.executeScript({
        target: { tabId: run.sourceTabId },
        world: "MAIN",
        func: readPhotoFromWorkspace,
        args: [String(message.code), String(message.role), Number(message.extraIndex || 0), String(message.category || "")]
      });
      return results && results[0] ? results[0].result : { ok: false, error: "Foto tidak dapat dibaca." };
    }

    if (message.type === "FRAME_UPLOAD_STATUS") {
      const run = await getRun();
      if (run && sender.tab && sender.tab.id === run.formTabId && sender.frameId !== 0) {
        if (message.status === "done") {
          run.statusText = "Foto " + (message.role === "outer" ? "luar" : "dalam") + " berhasil dipasang dari frame Google Forms.";
          await saveRun(run);
        }
        chrome.tabs.sendMessage(run.formTabId, {
          type: "FRAME_UPLOAD_STATUS",
          status: String(message.status || ""),
          role: message.role || null,
          // Preserve the exact upload-card identity from the child frame.
          // Freezer can appear on multiple cards (freezer:0, freezer:1);
          // dropping these fields makes the parent wait on a card it cannot find.
          key: message.key || message.role || null,
          count: Number(message.count || 1),
          extraStart: Number(message.extraStart || 0),
          category: String(message.category || ""),
          cardIndex: Number(message.cardIndex ?? -1),
          detail: String(message.detail || "")
        }, { frameId: 0 }).catch(error => console.warn("Gagal meneruskan status upload frame:", error));
      }
      return { ok: true };
    }

    if (message.type === "PAGE_STATUS") {
      const run = await getRun();
      if (run && sender.tab && sender.tab.id === run.formTabId) {
        run.statusText = String(message.text || "Sedang memproses Google Form.");
        await saveRun(run);
      }
      return { ok: true };
    }

    if (message.type === "AUTOMATION_PAUSED") {
      const run = await getRun();
      if (run && sender.tab && sender.tab.id === run.formTabId) {
        run.active = false;
        run.statusText = String(message.reason || "Otomatisasi dijeda untuk pemeriksaan.");
        await saveRun(run);
      }
      return { ok: true };
    }

    if (message.type === "FORM_SUBMITTED") {
      const run = await getRun();
      if (!run || !sender.tab || sender.tab.id !== run.formTabId) return { ok: false };
      const current = run.queue[run.index];
      if (!current || String(current.code) !== String(message.code)) return { ok: false, error: "Kode customer tidak sesuai antrean." };
      await updatePwaStatus(run.sourceTabId, current.code);
      const workspaceData = await chrome.storage.local.get("workspace");
      if (workspaceData.workspace) {
        const savedWorkspace = workspaceData.workspace;
        const savedCustomer = (savedWorkspace.customers || []).find(c => String(c.code) === String(current.code));
        if (savedCustomer) savedCustomer.status = "Terkirim";
        await chrome.storage.local.set({ workspace: savedWorkspace });
      }
      run.index += 1;
      if (run.index >= run.queue.length) {
        run.active = false;
        if (run.isSelectedTest) {
          const backupData = await chrome.storage.local.get("testBackup");
          if (backupData.testBackup) {
            const backup = backupData.testBackup;
            const waiting = backup.queue && backup.queue[backup.index];
            backup.active = false;
            backup.statusText = "Uji customer " + current.code + " selesai. Antrean sebelumnya dipulihkan dan dijeda" +
              (waiting ? " pada customer " + waiting.code : "") + ".";
            await saveRun(backup);
            await chrome.storage.local.remove("testBackup");
            chrome.tabs.sendMessage(run.formTabId, { type: "RUN_FINISHED" }).catch(() => {});
            return { ok: true, finished: true, restoredPreviousQueue: true };
          }
        }
        run.statusText = "Selesai! Semua " + run.queue.length + " customer dalam antrean sudah terkirim.";
        await saveRun(run);
        chrome.tabs.sendMessage(run.formTabId, { type: "RUN_FINISHED" }).catch(() => {});
        return { ok: true, finished: true };
      }
      const next = run.queue[run.index];
      run.currentCode = next.code;
      run.statusText = "Terkirim: " + current.code + ". Membuka " + next.code + " (" + (run.index + 1) + "/" + run.queue.length + ").";
      await saveRun(run);
      setTimeout(() => {
        chrome.tabs.update(run.formTabId, { url: next.link, active: true }).catch(() => {});
      }, 1200);
      return { ok: true, nextCode: next.code };
    }

    return { ok: false, error: "Perintah tidak dikenal." };
  })().then(sendResponse).catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const run = await getRun();
  if (run && run.formTabId === tabId && run.active) {
    run.active = false;
    run.statusText = "Tab Google Form ditutup. Antrean otomatis dijeda.";
    await saveRun(run);
  }
});