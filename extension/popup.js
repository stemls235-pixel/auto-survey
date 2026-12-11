const $ = (id) => document.getElementById(id);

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
  const matchedCodes = new Set();
  for (const photo of photos) {
    const text = String(photo.name || "") + " " + String(photo.pathname || "");
    const re = /(^|[^\d])(\d{8})(?!\d)/g;
    let match;
    while ((match = re.exec(text)) !== null) {
      if (knownCodes.has(match[2])) matchedCodes.add(match[2]);
    }
  }
  return {
    ok: true,
    customers,
    photoCount: photos.length,
    matchedCodes: Array.from(matchedCodes),
    excelName: saved.excelName || "",
    archiveName: saved.archiveName || "",
    selectedCode: saved.selectedCode || null
  };
}

async function refreshView() {
  const data = await chrome.storage.local.get(["workspace", "run"]);
  const workspace = data.workspace;
  const run = data.run;
  $("customers").textContent = workspace ? workspace.customers.length : "—";
  $("photos").textContent = workspace ? workspace.photoCount : "—";
  $("pending").textContent = workspace ? workspace.customers.filter(c => c.status !== "Terkirim" && c.status !== "Perlu dicek").length : "—";
  $("startBtn").disabled = !workspace || !workspace.customers.length || !workspace.photoCount || !!(run && run.active);
  $("testBtn").disabled = !workspace || !workspace.matchedCodes || !workspace.matchedCodes.length || !!(run && run.active);
  $("pauseBtn").disabled = !(run && run.active);
  if (run && run.statusText) {
    $("status").textContent = run.statusText;
    $("status").className = run.active ? "good" : "";
  } else if (workspace) {
    $("status").textContent = "Data siap. " + workspace.customers.length + " customer dan " + workspace.photoCount + " foto tersedia.";
    $("status").className = "good";
  }
}

$("syncBtn").addEventListener("click", async () => {
  $("status").textContent = "Membaca database lokal Auto Survey…";
  $("status").className = "";
  try {
    const tab = await findSourceTab();
    if (!tab) throw new Error("Tab Auto Survey tidak ditemukan. Buka https://stemls235-pixel.github.io/auto-survey/ di Vivaldi dan impor file terlebih dahulu.");
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: readWorkspaceFromPage
    });
    const result = results && results[0] && results[0].result;
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Gagal membaca data Auto Survey.");
    if (!result.customers.length) throw new Error("Tidak ada customer dengan link Google Form.");
    if (!result.photoCount) throw new Error("Arsip foto belum diimpor atau tidak berisi foto.");
    await chrome.storage.local.set({ workspace: { ...result, sourceTabId: tab.id, syncedAt: Date.now() } });
    $("status").textContent = "Berhasil mengambil " + result.customers.length + " customer dan " + result.photoCount + " foto dari tab Auto Survey.";
    $("status").className = "good";
    await refreshView();
  } catch (error) {
    $("status").textContent = error.message || String(error);
    $("status").className = "error";
  }
});

async function startQueue(queue, label) {
  const data = await chrome.storage.local.get("workspace");
  const workspace = data.workspace;
  if (!workspace) throw new Error("Ambil data Auto Survey terlebih dahulu.");
  if (!queue.length) throw new Error("Tidak ada customer yang memenuhi syarat.");
  const yes = confirm(
    "Mulai " + label + " untuk " + queue.length + " customer?\n\n" +
    "Ekstensi akan membuka link prefilled, melewati halaman yang sudah terisi, mengunggah foto yang cocok, lalu menekan Kirim setelah semua pemeriksaan lolos.\n\n" +
    "Jika ada jawaban wajib yang kosong atau foto tidak cocok, proses akan berhenti. Pastikan data Excel dan foto benar."
  );
  if (!yes) return;
  $("status").textContent = "Menyiapkan antrean otomatis…";
  const result = await chrome.runtime.sendMessage({
    type: "START_AUTOMATION",
    queue,
    sourceTabId: workspace.sourceTabId
  });
  if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Tidak dapat memulai otomatisasi.");
  $("status").textContent = "Otomatisasi dimulai. Form customer pertama sedang dibuka.";
  $("status").className = "good";
  await refreshView();
}

$("testBtn").addEventListener("click", async () => {
  try {
    const data = await chrome.storage.local.get("workspace");
    const workspace = data.workspace;
    if (!workspace) throw new Error("Ambil data Auto Survey terlebih dahulu.");
    const matched = new Set(workspace.matchedCodes || []);
    const customer = workspace.customers.find(c => c.status !== "Terkirim" && c.status !== "Perlu dicek" && matched.has(c.code));
    if (!customer) throw new Error("Tidak ada customer pending yang memiliki foto cocok.");
    await startQueue([customer], "uji satu customer (" + customer.code + ")");
  } catch (error) {
    $("status").textContent = error.message || String(error);
    $("status").className = "error";
  }
});

$("startBtn").addEventListener("click", async () => {
  try {
    const data = await chrome.storage.local.get("workspace");
    const workspace = data.workspace;
    if (!workspace) throw new Error("Ambil data Auto Survey terlebih dahulu.");
    const queue = workspace.customers.filter(c => c.status !== "Terkirim" && c.status !== "Perlu dicek");
    await startQueue(queue, "otomatisasi semua customer");
  } catch (error) {
    $("status").textContent = error.message || String(error);
    $("status").className = "error";
  }
});

$("pauseBtn").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "PAUSE_AUTOMATION" });
  $("status").textContent = "Antrean otomatis dijeda.";
  await refreshView();
});

(async () => {
  await refreshView();
  const run = await chrome.runtime.sendMessage({ type: "GET_STATUS" });
  if (run && run.statusText) {
    $("status").textContent = run.statusText;
    $("status").className = run.active ? "good" : "";
  }
})();