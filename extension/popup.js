const $ = (id) => document.getElementById(id);

let cachedWorkspace = null;
let confirmAllPending = false;

async function findSourceTab() {
  const active = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active[0] && /^https:\/\/stemls235-pixel\.github\.io\/auto-survey\//.test(active[0].url || "")) {
    return active[0];
  }
  const matches = await chrome.tabs.query({ url: "https://stemls235-pixel.github.io/auto-survey/*" });
  return matches[0] || null;
}

async function readWorkspaceFromPage() {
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
  if (!saved) return { ok: false, error: "Data Auto Survey belum ditemukan. Impor Excel dan RAR terlebih dahulu." };
  const customers = (saved.customers || []).filter(c => c && c.code && c.link).map(c => ({
    code: String(c.code),
    name: String(c.displayName || c.name || c.code),
    link: String(c.link),
    status: String(c.status || "Menunggu")
  }));
  const photos = saved.photos || [];
  const knownCodes = new Set(customers.map(c => c.code));
  const photoMap = new Map();
  function findKnownCode(text) {
    const re = /(^|[^\d])(\d{8})(?!\d)/g;
    let match;
    while ((match = re.exec(String(text || ""))) !== null) {
      if (knownCodes.has(match[2])) return match[2];
    }
    return null;
  }
  for (const photo of photos) {
    const pathname = String(photo.pathname || photo.name || "");
    const filename = String(photo.name || pathname.split(/[\\/]/).pop() || "");
    const code = findKnownCode(filename) || findKnownCode(pathname);
    if (!code) continue;
    const tokens = (filename + " " + pathname).split(code).join(" ").replace(/\.(jpe?g|png|webp|heic|bmp)(?=$|\s)/ig, " ").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const extra = tokens.some(t => ["xx","extra","tambahan","additional","other"].includes(t) || /^x{2,}$/.test(t));
    const inner = !extra && tokens.some(t => ["dalam","inner","inside","interior","x"].includes(t));
    const outer = !extra && !inner && tokens.some(t => ["luar","depan","front","outer","exterior"].includes(t));
    if (!photoMap.has(code)) photoMap.set(code, { outer: false, inner: false });
    const entry = photoMap.get(code);
    if (!extra) {
      if (inner) entry.inner = true;
      else if (outer || !entry.outer) entry.outer = true;
    }
  }
  const matchedCodes = Array.from(photoMap.entries()).filter(item => item[1].outer || item[1].inner).map(item => item[0]);
  return {
    ok: true,
    customers,
    photoCount: photos.length,
    matchedCodes,
    excelName: saved.excelName || "",
    archiveName: saved.archiveName || "",
    selectedCode: saved.selectedCode || null
  };
}

function setStatus(message, kind) {
  $("status").textContent = message;
  $("status").className = kind || "";
}

async function refreshView() {
  const data = await chrome.storage.local.get(["workspace", "run"]);
  const workspace = data.workspace;
  const run = data.run;
  cachedWorkspace = workspace || null;
  $("customers").textContent = workspace ? workspace.customers.length : "—";
  $("photos").textContent = workspace ? workspace.photoCount : "—";
  $("pending").textContent = workspace ? workspace.customers.filter(c => c.status !== "Terkirim" && c.status !== "Perlu dicek").length : "—";
  const hasPausedCustomer = !!(run && !run.active && run.formTabId && run.queue && run.queue[run.index]);
  const hasActiveRun = !!(run && run.active);
  $("startBtn").disabled = !workspace || !workspace.customers.length || !workspace.photoCount || hasActiveRun || hasPausedCustomer;
  $("testBtn").disabled = !workspace || !workspace.matchedCodes || !workspace.matchedCodes.length || hasActiveRun || hasPausedCustomer;
  $("restartBtn").disabled = !hasPausedCustomer || hasActiveRun;
  $("resumeBtn").disabled = !hasPausedCustomer;
  $("pauseBtn").disabled = !hasActiveRun;
  $("startBtn").textContent = confirmAllPending ? "TEKAN LAGI UNTUK MULAI SEMUA" : "MULAI SEMUA CUSTOMER";
  if (run && run.statusText) {
    setStatus(run.statusText, run.active ? "good" : "");
  } else if (workspace) {
    setStatus("Data siap. " + workspace.customers.length + " customer dan " + workspace.photoCount + " foto tersedia.", "good");
  }
}

$("syncBtn").addEventListener("click", async () => {
  setStatus("Membaca database lokal Auto Survey…", "");
  try {
    const tab = await findSourceTab();
    if (!tab) throw new Error("Tab Auto Survey tidak ditemukan. Buka situs Auto Survey di Vivaldi dan impor file terlebih dahulu.");
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: readWorkspaceFromPage
    });
    const result = results && results[0] && results[0].result;
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Gagal membaca data Auto Survey.");
    if (!result.customers.length) throw new Error("Tidak ada customer dengan link Google Form.");
    if (!result.photoCount) throw new Error("Arsip foto belum diimpor atau tidak berisi foto.");
    cachedWorkspace = { ...result, sourceTabId: tab.id, syncedAt: Date.now() };
    await chrome.storage.local.set({ workspace: cachedWorkspace });
    await refreshView();
    setStatus("Berhasil mengambil " + result.customers.length + " customer dan " + result.photoCount + " foto.", "good");
  } catch (error) {
    setStatus(error.message || String(error), "error");
  }
});

/* Kirim pesan ke background secara langsung dari klik pengguna.
   Jangan gunakan window.confirm() di popup Android: dialog sistem dapat menutup popup
   sebelum antrean sempat dikirim ke service worker. */
function launchQueue(queue, label) {
  if (!cachedWorkspace) {
    setStatus("Tekan AMBIL DATA AUTO SURVEY terlebih dahulu.", "error");
    return;
  }
  if (!queue.length) {
    setStatus("Tidak ada customer yang memenuhi syarat untuk diproses.", "error");
    return;
  }

  setStatus("Mengirim perintah untuk membuka Google Form customer " + queue[0].code + "…", "good");
  const message = {
    type: "START_AUTOMATION",
    queue,
    sourceTabId: cachedWorkspace.sourceTabId
  };

  chrome.runtime.sendMessage(message).then(async result => {
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Background tidak dapat memulai antrean.");
    setStatus("Google Form dibuka untuk " + queue[0].code + ". Ikuti status pada tab formulir.", "good");
    confirmAllPending = false;
    await refreshView();
  }).catch(error => {
    setStatus("Gagal memulai " + label + ": " + (error.message || String(error)), "error");
  });
}

$("testBtn").addEventListener("click", () => {
  const workspace = cachedWorkspace;
  if (!workspace) {
    setStatus("Ambil data Auto Survey terlebih dahulu.", "error");
    return;
  }
  const matched = new Set(workspace.matchedCodes || []);
  const customer = workspace.customers.find(c =>
    c.status !== "Terkirim" &&
    c.status !== "Perlu dicek" &&
    matched.has(c.code)
  );
  if (!customer) {
    setStatus("Tidak ada customer pending dengan foto yang cocok. Periksa status customer dan pencocokan foto.", "error");
    return;
  }
  launchQueue([customer], "uji satu customer");
});

$("startBtn").addEventListener("click", () => {
  const workspace = cachedWorkspace;
  if (!workspace) {
    setStatus("Ambil data Auto Survey terlebih dahulu.", "error");
    return;
  }
  const queue = workspace.customers.filter(c => c.status !== "Terkirim" && c.status !== "Perlu dicek");
  if (!confirmAllPending) {
    confirmAllPending = true;
    $("startBtn").textContent = "TEKAN LAGI UNTUK MULAI SEMUA";
    setStatus("Periksa antrean. Tekan tombol sekali lagi hanya jika benar-benar ingin memproses semua customer.", "");
    return;
  }
  launchQueue(queue, "semua customer");
});

$("restartBtn").addEventListener("click", async () => {
  setStatus("Menyiapkan Google Form baru untuk mengulang customer saat ini dari halaman pertama…", "good");
  try {
    const result = await chrome.runtime.sendMessage({ type: "RESTART_CURRENT_AUTOMATION" });
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Tidak dapat membuka ulang customer saat ini.");
    setStatus("Customer " + result.code + " dibuka ulang dari halaman pertama. Antrean berikutnya tetap dipertahankan (" + result.total + " customer tersisa).", "good");
    await refreshView();
  } catch (error) {
    setStatus(error.message || String(error), "error");
  }
});

$("resumeBtn").addEventListener("click", async () => {
  setStatus("Memuat ulang pengendali pada tab Google Form yang sama…", "good");
  try {
    const result = await chrome.runtime.sendMessage({ type: "RESUME_AUTOMATION" });
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Tidak dapat melanjutkan customer saat ini.");
    setStatus("Melanjutkan customer " + result.code + " pada tab yang sama. Foto yang sudah tampil akan diperiksa dan tidak diunggah ulang.", "good");
    await refreshView();
  } catch (error) {
    setStatus(error.message || String(error), "error");
  }
});

$("pauseBtn").addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "PAUSE_AUTOMATION" }).then(() => {
    setStatus("Antrean otomatis dijeda.", "");
    refreshView();
  }).catch(error => setStatus(error.message || String(error), "error"));
});

(async () => {
  await refreshView();
  chrome.runtime.sendMessage({ type: "GET_STATUS" }).then(run => {
    if (run && run.statusText) setStatus(run.statusText, run.active ? "good" : "");
  }).catch(() => {});
})();
