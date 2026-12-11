(() => {
  "use strict";
  if (window.__AUTO_SURVEY_CONTENT_LOADED__) return;
  window.__AUTO_SURVEY_CONTENT_LOADED__ = true;

  let customer = null;
  let active = false;
  let busy = false;
  let index = 0;
  let total = 0;
  let lastActionKey = "";
  let lastActionAt = 0;
  let waitingSince = 0;
  const attached = new WeakSet();
  let statusNode = null;
  let resumeButton = null;

  function normalize(value) {
    return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function visible(element) {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = window.getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  }

  function setStatus(text) {
    if (statusNode) statusNode.textContent = text;
    chrome.runtime.sendMessage({ type: "PAGE_STATUS", text: text }).catch(() => {});
  }

  function pause(reason) {
    active = false;
    busy = false;
    setStatus("DIJEDA: " + reason);
    chrome.runtime.sendMessage({ type: "AUTOMATION_PAUSED", reason: "Dijeda: " + reason }).catch(() => {});
    if (resumeButton) resumeButton.style.display = "inline-block";
  }

  function buildOverlay() {
    if (document.getElementById("auto-survey-mobile-overlay")) return;
    const box = document.createElement("div");
    box.id = "auto-survey-mobile-overlay";
    box.style.cssText = "position:fixed;z-index:2147483647;top:8px;right:8px;max-width:230px;background:#071b13;color:#e8fff2;border:1px solid #2a7656;border-radius:12px;padding:9px 11px;font:12px Arial,sans-serif;box-shadow:0 4px 18px #0008;";
    const title = document.createElement("div");
    title.textContent = "AUTO SURVEY";
    title.style.cssText = "font-weight:700;color:#9de5c2;margin-bottom:4px;";
    statusNode = document.createElement("div");
    statusNode.textContent = "Menunggu antrean…";
    statusNode.style.cssText = "line-height:1.35;overflow-wrap:anywhere;";
    const controls = document.createElement("div");
    controls.style.cssText = "display:flex;gap:6px;margin-top:7px;";
    const pauseButton = document.createElement("button");
    pauseButton.type = "button";
    pauseButton.textContent = "Jeda";
    pauseButton.style.cssText = "border:0;border-radius:7px;padding:6px 9px;background:#345344;color:white;font-weight:700;";
    pauseButton.addEventListener("click", () => pause("Dijeda oleh pengguna."));
    resumeButton = document.createElement("button");
    resumeButton.type = "button";
    resumeButton.textContent = "Lanjutkan";
    resumeButton.style.cssText = "display:none;border:0;border-radius:7px;padding:6px 9px;background:#07865d;color:white;font-weight:700;";
    resumeButton.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "RESUME_AUTOMATION" }).catch(() => {});
      active = true;
      resumeButton.style.display = "none";
      setStatus("Melanjutkan pemeriksaan halaman…");
      schedule(300);
    });
    controls.append(pauseButton, resumeButton);
    box.append(title, statusNode, controls);
    document.documentElement.appendChild(box);
  }

  function pageIndicator() {
    const text = document.body ? document.body.innerText : "";
    const match = text.match(/Halaman\s+\d+\s+dari\s+\d+/i) || text.match(/Page\s+\d+\s+of\s+\d+/i);
    return match ? match[0] : "";
  }

  function pageSignature() {
    const main = document.querySelector('[role="main"]') || document.body;
    const text = (main && main.innerText ? main.innerText : "").replace(/\s+/g, " ").slice(0, 320);
    return pageIndicator() + "|" + text;
  }

  function findActionButton(pattern) {
    const candidates = Array.from(document.querySelectorAll('[role="button"],button,input[type="button"],input[type="submit"]'));
    return candidates.find(element => {
      if (!visible(element)) return false;
      const text = normalize(element.innerText || element.getAttribute("aria-label") || element.value || "");
      return pattern.test(text);
    }) || null;
  }

  function hasConfirmation() {
    const text = normalize(document.body ? document.body.innerText : "");
    return /jawaban anda telah direkam|your response has been recorded|response recorded|terima kasih.*jawaban anda/i.test(text);
  }

  function validationErrors() {
    const nodes = Array.from(document.querySelectorAll('[role="alert"],.freebirdFormviewerViewItemsItemErrorMessage,[aria-live="assertive"]'));
    return nodes.filter(visible).map(n => (n.innerText || n.textContent || "").trim()).filter(Boolean);
  }

  // Google Forms may keep questions from other sections in the DOM.
  // Only inspect visible question cards so a later photo-upload question
  // cannot pause automation while an earlier section is on screen.
  function visibleQuestionCards() {
    const main = document.querySelector('[role="main"]') || document.body;
    const cards = Array.from(main.querySelectorAll('.Qr7Oae')).filter(visible);
    if (cards.length) return cards;
    return Array.from(main.querySelectorAll('[role="listitem"],[role="group"]')).filter(visible);
  }

  function visibleFileInputs() {
    return Array.from(document.querySelectorAll('input[type="file"]')).filter(input => {
      const container = questionContainer(input);
      return visible(input) || visible(container);
    });
  }

  function hasVisiblePhotoUploadPrompt() {
    return visibleQuestionCards().some(card => {
      const text = normalize(card.innerText || card.textContent || "");
      return /foto|photo|gambar|image/.test(text) && /tambahkan file|add file|upload file/.test(text);
    });
  }

  function questionContainer(element) {
    let node = element;
    for (let i = 0; i < 8 && node; i += 1, node = node.parentElement) {
      const text = (node.innerText || "").trim();
      if (text && text.length < 900 && /foto|photo|gambar|image/i.test(text)) return node;
      if (node.classList && node.classList.contains("Qr7Oae")) return node;
    }
    return element.parentElement || element;
  }

  function roleFromQuestion(text) {
    const value = normalize(text);
    if (/\b(luar|depan|eksterior|exterior|outside|front)\b/.test(value)) return "outer";
    if (/\b(dalam|interior|inside)\b/.test(value)) return "inner";
    return null;
  }

  function fillKnownRules() {
    if (!customer) return;
    const code = String(customer.code);
    const groups = Array.from(document.querySelectorAll('[role="radiogroup"]'));
    for (const group of groups) {
      const container = group.closest(".Qr7Oae") || (group.parentElement && group.parentElement.parentElement) || group;
      const text = normalize(container.innerText || "");
      let answer = null;
      if (code === "33309255" && /sistem jual/.test(text)) answer = "kelontong 80%";
      if (code === "33561237" && /freezer/.test(text)) answer = "tidak";
      if (!answer) continue;
      const options = Array.from(group.querySelectorAll('[role="radio"],[role="checkbox"]'));
      const selected = options.some(option => option.getAttribute("aria-checked") === "true");
      if (selected) continue;
      const option = options.find(item => normalize(item.innerText || item.getAttribute("aria-label") || "").includes(answer));
      if (option) option.click();
    }
  }

  async function getPhoto(role) {
    const result = await chrome.runtime.sendMessage({
      type: "GET_PHOTO",
      code: String(customer.code),
      role: role
    });
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Foto " + role + " tidak tersedia.");
    return result;
  }

  async function attachInput(input, role) {
    if (attached.has(input)) return true;
    const photo = await getPhoto(role);
    const response = await fetch(photo.dataUrl);
    const blob = await response.blob();
    const file = new File([blob], photo.name, { type: photo.type || blob.type || "image/jpeg" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    attached.add(input);
    setStatus("Foto " + (role === "outer" ? "luar" : "dalam") + " dipasang: " + photo.name + ". Menunggu upload Google…");
    const started = Date.now();
    while (Date.now() - started < 20000) {
      await new Promise(resolve => setTimeout(resolve, 700));
      const bodyText = document.body ? document.body.innerText : "";
      if (bodyText.includes(photo.name)) return true;
      if (input.files && input.files.length && Date.now() - started > 9000 && !/uploading|mengunggah|mengupload/i.test(bodyText)) return true;
    }
    throw new Error("Google belum mengonfirmasi upload " + photo.name + ". Periksa koneksi atau upload manual.");
  }

  async function handleUploads() {
    const inputs = visibleFileInputs();
    if (!inputs.length) return false;
    for (let i = 0; i < inputs.length; i += 1) {
      const input = inputs[i];
      if (attached.has(input)) continue;
      const container = questionContainer(input);
      const labelText = container.innerText || input.getAttribute("aria-label") || "";
      let role = roleFromQuestion(labelText);
      if (!role && inputs.length === 2) role = i === 0 ? "outer" : "inner";
      if (!role) {
        pause("Kolom upload ditemukan, tetapi label foto luar/dalam tidak jelas. Periksa halaman ini sebelum melanjutkan.");
        return true;
      }
      await attachInput(input, role);
    }
    return true;
  }

  function schedule(delay) {
    window.setTimeout(() => tick().catch(error => pause(error.message || String(error))), delay || 900);
  }

  async function tick() {
    if (!active || busy || !customer) return;
    busy = true;
    try {
      buildOverlay();
      if (hasConfirmation()) {
        active = false;
        setStatus("Konfirmasi Google terdeteksi. Menyimpan status terkirim…");
        await chrome.runtime.sendMessage({ type: "FORM_SUBMITTED", code: String(customer.code) });
        return;
      }

      fillKnownRules();

      const fileInputs = visibleFileInputs();
      if (fileInputs.length) {
        await handleUploads();
        if (!active) return;
        const remainingInputs = visibleFileInputs().some(input => !attached.has(input));
        if (remainingInputs) {
          busy = false;
          schedule(1200);
          return;
        }
      }

      const errors = validationErrors();
      if (errors.length) {
        pause("Google Form menemukan jawaban wajib yang belum terisi: " + errors.join(" | "));
        return;
      }

      if (hasVisiblePhotoUploadPrompt() && visibleFileInputs().length === 0) {
        pause("Pertanyaan upload foto sedang tampil, tetapi browser tidak mengekspos input file. Unggah foto secara manual pada kolom yang sesuai, lalu tekan Lanjutkan.");
        return;
      }

      const signature = pageSignature();
      const nextButton = findActionButton(/^(berikutnya|next)$/i);
      if (nextButton) {
        if (signature === lastActionKey && Date.now() - lastActionAt < 8000) {
          busy = false;
          schedule(1000);
          return;
        }
        lastActionKey = signature;
        lastActionAt = Date.now();
        setStatus("Customer " + customer.code + " · " + pageIndicator() + " · membuka halaman berikutnya…");
        nextButton.click();
        busy = false;
        schedule(1500);
        return;
      }

      const submitButton = findActionButton(/^(kirim|submit|send)$/i);
      if (submitButton) {
        setStatus("Semua halaman selesai. Mengirim jawaban customer " + customer.code + "…");
        submitButton.click();
        busy = false;
        schedule(1800);
        return;
      }

      if (hasVisiblePhotoUploadPrompt() && visibleFileInputs().length === 0) {
        pause("Pertanyaan upload foto sedang tampil, tetapi input file tidak dapat diakses otomatis. Upload foto pada kolom yang sesuai, lalu tekan Lanjutkan.");
        return;
      }

      waitingSince = waitingSince || Date.now();
      if (Date.now() - waitingSince > 18000) {
        pause("Tombol Berikutnya/Kirim tidak ditemukan. Periksa apakah form sudah dimuat atau meminta login.");
        return;
      }
      busy = false;
      schedule(1000);
    } catch (error) {
      pause(error.message || String(error));
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "START_CUSTOMER") {
      customer = message.customer;
      index = Number(message.index || 0);
      total = Number(message.total || 0);
      active = true;
      busy = false;
      lastActionKey = "";
      lastActionAt = 0;
      waitingSince = 0;
      buildOverlay();
      setStatus("Customer " + customer.code + " · antrean " + (index + 1) + "/" + total + " · otomatis berjalan.");
      schedule(1200);
    } else if (message.type === "PAUSE_AUTOMATION") {
      pause("Dijeda dari kontrol ekstensi.");
    } else if (message.type === "RESUME_AUTOMATION") {
      active = true;
      busy = false;
      if (resumeButton) resumeButton.style.display = "none";
      setStatus("Otomatisasi dilanjutkan.");
      schedule(300);
    } else if (message.type === "RUN_FINISHED") {
      active = false;
      setStatus("Semua customer dalam antrean selesai.");
    }
  });

  buildOverlay();
  let readyAttempts = 0;
  let readyAcknowledged = false;
  async function announceReady() {
    if (readyAcknowledged) return;
    try {
      const response = await chrome.runtime.sendMessage({ type: "CONTENT_READY" });
      if (response && response.started) {
        readyAcknowledged = true;
        return;
      }
      const run = await chrome.runtime.sendMessage({ type: "GET_STATUS" }).catch(() => null);
      if (run && run.active && readyAttempts < 120) {
        readyAttempts += 1;
        window.setTimeout(announceReady, 1000);
      }
    } catch (error) {
      if (readyAttempts < 120) {
        readyAttempts += 1;
        window.setTimeout(announceReady, 1000);
      }
    }
  }
  announceReady();
})();