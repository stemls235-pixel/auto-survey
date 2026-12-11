(() => {
  "use strict";
  const CONTENT_VERSION = "1.2.4";
  if (window.__AUTO_SURVEY_CONTENT_VERSION__ === CONTENT_VERSION) return;
  window.__AUTO_SURVEY_CONTENT_VERSION__ = CONTENT_VERSION;
  window.__AUTO_SURVEY_CONTENT_LOADED__ = true;
  const previousOverlay = document.getElementById("auto-survey-mobile-overlay");
  if (previousOverlay) previousOverlay.remove();

  const isTopFrame = window === window.top;
  let customer = null;
  let active = false;
  let busy = false;
  let index = 0;
  let total = 0;
  let lastActionKey = "";
  let lastActionAt = 0;
  let waitingSince = 0;
  let uploadWaitStarted = 0;
  let uploadDialogStartedAt = 0;
  let activeUploadRole = null;
  let activeUploadSpec = null;
  let pendingUpload = null;
  let frameScanStartedAt = 0;
  let frameRoleHint = null;
  let frameUploadSpec = null;
  const attached = new WeakSet();
  const frameUploadedRoles = new Set();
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
    if (isTopFrame && statusNode) statusNode.textContent = text;
    chrome.runtime.sendMessage({ type: "PAGE_STATUS", text: text }).catch(() => {});
  }

  function sendFrameUploadStatus(status, roleOrSpec, detail) {
    const spec = roleOrSpec && typeof roleOrSpec === "object"
      ? roleOrSpec
      : { role: roleOrSpec || null, key: roleOrSpec || null, count: 1, extraStart: 0, category: "" };
    chrome.runtime.sendMessage({
      type: "FRAME_UPLOAD_STATUS",
      status,
      role: spec.role || null,
      key: spec.key || spec.role || null,
      count: Number(spec.count || 1),
      extraStart: Number(spec.extraStart || 0),
      category: spec.category || "",
      cardIndex: Number(spec.cardIndex ?? -1),
      detail: detail || ""
    }).catch(() => {});
  }

  function pause(reason) {
    active = false;
    busy = false;
    if (!isTopFrame) {
      sendFrameUploadStatus("error", frameUploadSpec || frameRoleHint, reason);
      return;
    }
    setStatus("DIJEDA: " + reason);
    chrome.runtime.sendMessage({ type: "AUTOMATION_PAUSED", reason: "Dijeda: " + reason }).catch(() => {});
    if (resumeButton) resumeButton.style.display = "inline-block";
  }

  function buildOverlay() {
    if (!isTopFrame || document.getElementById("auto-survey-mobile-overlay")) return;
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

  function visibleQuestionCards() {
    const main = document.querySelector('[role="main"]') || document.body;
    const cards = Array.from(main.querySelectorAll(".Qr7Oae")).filter(visible);
    if (cards.length) return cards;
    return Array.from(main.querySelectorAll('[role="listitem"],[role="group"]')).filter(visible);
  }

  function visiblePhotoUploadCards() {
    return visibleQuestionCards().filter(card => {
      const text = normalize(card.innerText || card.textContent || "");
      if (!/foto|photo|gambar|image/.test(text)) return false;

      // Google Forms may remove the "Tambahkan file" button as soon as a
      // photo is selected. Keep that question card in the list by recognizing
      // its uploaded filename/chip, otherwise later freezer/chiller cards
      // shift indexes and the confirmation check watches the wrong card.
      const hasUploadPrompt = /tambahkan file|add file|upload file|upload \d+ file/.test(text);
      const hasUploadedFilename = /(?:^|\s)[^\s/\\]+\.(?:jpe?g|png|webp|heic|bmp)(?:$|\s)/i.test(text);
      const hasUploadedFileChip = /remove file|hapus file|file uploaded|file diupload/.test(text);
      const hasFileInput = collectFileInputs(card).length > 0;
      return hasUploadPrompt || hasUploadedFilename || hasUploadedFileChip || hasFileInput;
    });
  }
  function collectFileInputs(root, output) {
    const scope = root || document;
    const list = output || [];
    if (scope.querySelectorAll) {
      for (const input of scope.querySelectorAll('input[type="file"]')) list.push(input);
      for (const element of scope.querySelectorAll("*")) {
        if (element.shadowRoot) collectFileInputs(element.shadowRoot, list);
      }
    }
    return Array.from(new Set(list));
  }

  function questionContainer(element) {
    let node = element;
    for (let i = 0; i < 10 && node; i += 1, node = node.parentElement) {
      const text = (node.innerText || "").trim();
      if (node.classList && node.classList.contains("Qr7Oae")) return node;
      if (text && text.length < 900 && /foto|photo|gambar|image/i.test(text)) return node;
    }
    return element.parentElement || element;
  }

  function isUploadQuestion(element) {
    const text = normalize(element && (element.innerText || element.textContent) || "");
    return /foto|photo|gambar|image/.test(text) &&
      /tambahkan file|add file|upload file|upload \d+ file/.test(text);
  }

  function visibleFileInputs() {
    const inputs = collectFileInputs(document);
    const cards = visiblePhotoUploadCards();
    // Child frames often host Google's hidden file input without the visible
    // question card. Keep those inputs available; the parent supplies the role.
    if (!isTopFrame) return inputs;
    if (!cards.length) return inputs.filter(visible);
    if (inputs.length === cards.length) return inputs;
    return inputs.filter(input => {
      const container = questionContainer(input);
      return visible(input) || visible(container) || cards.some(card => card.contains(input));
    });
  }

  function hasVisiblePhotoUploadPrompt() {
    return visiblePhotoUploadCards().length > 0;
  }

  function roleFromQuestion(text) {
    const value = normalize(text);
    if (/freezer|deep[ -]?freeze/.test(value)) return "freezer";
    if (/chiller|show[ -]?case|showcase/.test(value)) return "chiller";
    if (/\b(luar|depan|eksterior|exterior|outside|front)\b/.test(value)) return "outer";
    if (/\b(dalam|interior|inside)\b/.test(value)) return "inner";
    return null;
  }

  function buildUploadSpecs(cards) {
    const roles = cards.map(card => roleFromQuestion(card.innerText || card.textContent || ""));
    const totals = {};
    roles.forEach(role => { if (role) totals[role] = (totals[role] || 0) + 1; });
    const seen = {};
    return cards.map((card, index) => {
      const role = roles[index];
      if (!role) return null;
      const occurrence = seen[role] || 0;
      seen[role] = occurrence + 1;
      const repeatedFreezerCards = role === "freezer" && totals.freezer > 1;
      const count = role === "freezer" && !repeatedFreezerCards ? 2 : 1;
      const extraStart = role === "freezer" && repeatedFreezerCards ? occurrence : 0;
      return {
        role,
        key: totals[role] > 1 ? role + ":" + occurrence : role,
        count,
        extraStart,
        category: role === "freezer" || role === "chiller" ? role : "",
        card,
        cardIndex: index
      };
    }).filter(Boolean);
  }

  function findPhotoCard(spec) {
    if (spec && spec.card && spec.card.isConnected) return spec.card;
    if (!spec) return null;
    const cards = visiblePhotoUploadCards();
    const matched = buildUploadSpecs(cards).find(item => item.key === spec.key);
    if (matched) return matched.card;
    const cardIndex = Number(spec.cardIndex ?? -1);
    if (Number.isInteger(cardIndex) && cardIndex >= 0) return cards[cardIndex] || null;
    return null;
  }

  function photoChipVisible(spec, filenames) {
    const names = Array.isArray(filenames) ? filenames : [filenames];
    if (!names.length || names.some(name => !name)) return false;
    const card = findPhotoCard(spec);
    const text = normalize(card ? (card.innerText || card.textContent || "") : "");
    return names.every(name => text.includes(normalize(name)));
  }

  async function getPhotosForSpec(spec) {
    const photos = [];
    if (spec.role === "outer" || spec.role === "inner") {
      photos.push(await getPhoto(spec.role));
      return photos;
    }
    for (let i = 0; i < Number(spec.count || 1); i += 1) {
      photos.push(await getPhoto("extra", Number(spec.extraStart || 0) + i, spec.category || spec.role));
    }
    return photos;
  }

  async function reconcileExistingPhotoUploads() {
    if (!isTopFrame || !customer) return;
    const specs = buildUploadSpecs(visiblePhotoUploadCards());
    for (const spec of specs) {
      if (frameUploadedRoles.has(spec.key)) continue;
      try {
        const photos = await getPhotosForSpec(spec);
        const names = photos.map(photo => photo.name);
        if (photoChipVisible(spec, names)) {
          frameUploadedRoles.add(spec.key);
          if (activeUploadSpec && activeUploadSpec.key === spec.key) {
            activeUploadRole = null;
            activeUploadSpec = null;
          }
          if (pendingUpload && pendingUpload.key === spec.key) pendingUpload = null;
          setStatus("Foto " + spec.role + " sudah terdeteksi di Google Form: " + names.join(", ") + ".");
        }
      } catch (_) {}
    }
  }

  function checkPendingUpload() {
    if (!pendingUpload) return true;
    const spec = pendingUpload.spec;
    if (photoChipVisible(spec, pendingUpload.names)) {
      frameUploadedRoles.add(pendingUpload.key);
      if (activeUploadSpec && activeUploadSpec.key === pendingUpload.key) {
        activeUploadRole = null;
        activeUploadSpec = null;
      }
      const names = pendingUpload.names.join(", ");
      const role = pendingUpload.role;
      pendingUpload = null;
      uploadDialogStartedAt = 0;
      uploadWaitStarted = 0;
      setStatus("Google Form mengonfirmasi upload " + role + ": " + names + ". Memproses pertanyaan berikutnya…");
      return true;
    }
    if (Date.now() - pendingUpload.startedAt > 60000) {
      const role = pendingUpload.role;
      const names = pendingUpload.names.join(", ");
      pendingUpload = null;
      pause("File " + names + " sudah dipilih, tetapi Google belum mengonfirmasi seluruh foto pada kolom " + role + ".");
      return false;
    }
    setStatus("Menunggu Google mengonfirmasi foto " + pendingUpload.names.join(", ") + " pada kolom " + pendingUpload.role + "…");
    return false;
  }

  function findUploadTrigger(card) {
    const candidates = Array.from(card.querySelectorAll('[role="button"],button,input[type="button"]'));
    return candidates.find(element => {
      if (!visible(element)) return false;
      const text = normalize(element.innerText || element.getAttribute("aria-label") || element.value || "");
      return text === "tambahkan file" || text === "add file" || text.includes("tambahkan file");
    }) || null;
  }

  function clickPickerUploadTabIfPresent() {
    const candidates = Array.from(document.querySelectorAll('[role="tab"],[role="button"],button'));
    const tab = candidates.find(element => {
      if (!visible(element) || element.dataset.autoSurveyUploadTabClicked === "1") return false;
      const text = normalize(element.innerText || element.getAttribute("aria-label") || "");
      return /^(upload|unggah)$/i.test(text);
    });
    if (!tab) return false;
    tab.dataset.autoSurveyUploadTabClicked = "1";
    tab.click();
    return true;
  }

  function broadcastUploadRoleHints() {
    if (isTopFrame) {
      const cards = visiblePhotoUploadCards();
      const specs = buildUploadSpecs(cards);
      const frames = Array.from(document.querySelectorAll("iframe"));
      for (const frame of frames) {
        const card = frame.closest(".Qr7Oae");
        const spec = activeUploadSpec || (card ? specs.find(item => item.card === card) : null);
        if (!spec) continue;
        try {
          frame.contentWindow.postMessage({
            type: "AUTO_SURVEY_UPLOAD_ROLE",
            role: spec.role,
            key: spec.key,
            count: spec.count,
            extraStart: spec.extraStart,
            category: spec.category,
            cardIndex: spec.cardIndex,
            customerCode: customer ? String(customer.code) : ""
          }, "*");
        } catch (_) {}
      }
      return;
    }
    if (!frameUploadSpec) return;
    for (const frame of document.querySelectorAll("iframe")) {
      try {
        frame.contentWindow.postMessage({
          type: "AUTO_SURVEY_UPLOAD_ROLE",
          role: frameUploadSpec.role,
          key: frameUploadSpec.key,
          count: frameUploadSpec.count,
          extraStart: frameUploadSpec.extraStart,
          category: frameUploadSpec.category,
          cardIndex: frameUploadSpec.cardIndex,
          customerCode: customer ? String(customer.code) : ""
        }, "*");
      } catch (_) {}
    }
  }

  function openNextPhotoUpload(cards) {
    if (!isTopFrame || activeUploadSpec) return false;
    const specs = buildUploadSpecs(cards);
    for (const spec of specs) {
      if (frameUploadedRoles.has(spec.key)) continue;
      const trigger = findUploadTrigger(spec.card);
      if (!trigger) continue;
      activeUploadRole = spec.role;
      activeUploadSpec = spec;
      uploadDialogStartedAt = Date.now();
      uploadWaitStarted = uploadDialogStartedAt;
      setStatus("Membuka pemilih file untuk upload " + spec.role + (spec.count > 1 ? " (" + spec.count + " foto)" : "") + " secara otomatis…");
      trigger.click();
      return true;
    }
    return false;
  }

  function frameLabelText() {
    let text = "";
    try {
      const frame = window.frameElement;
      if (frame) {
        text = [
          frame.getAttribute("title"),
          frame.getAttribute("aria-label"),
          frame.getAttribute("name"),
          frame.getAttribute("id")
        ].filter(Boolean).join(" ");
        let node = frame.parentElement;
        for (let i = 0; i < 8 && node; i += 1, node = node.parentElement) {
          const candidate = node.innerText || "";
          if (candidate && candidate.length < 900 && /foto|photo|gambar|image/i.test(candidate)) {
            text += " " + candidate;
            break;
          }
        }
      }
    } catch (_) {}
    return text;
  }

  function fillKnownRules() {
    if (!customer || !isTopFrame) return;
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

  async function getPhoto(role, extraIndex, category) {
    const extraRole = role === "freezer" || role === "chiller" || role === "extra";
    const result = await chrome.runtime.sendMessage({
      type: "GET_PHOTO",
      code: String(customer.code),
      role: extraRole ? "extra" : role,
      extraIndex: Number(extraIndex || 0),
      category: category || (extraRole ? role : "")
    });
    if (!result || !result.ok) throw new Error(result && result.error ? result.error : "Foto " + role + " tidak tersedia.");
    return result;
  }

  async function attachInput(input, spec) {
    if (attached.has(input)) return true;
    const photos = await getPhotosForSpec(spec);
    if (photos.length > 1 && !input.multiple) {
      throw new Error("Kolom " + spec.role + " membutuhkan " + photos.length + " foto, tetapi Google Form hanya menyediakan satu slot file yang dapat diisi. Periksa struktur pertanyaan Freezer.");
    }
    const transfer = new DataTransfer();
    const names = [];
    for (const photo of photos) {
      const response = await fetch(photo.dataUrl);
      const blob = await response.blob();
      const file = new File([blob], photo.name, { type: photo.type || blob.type || "image/jpeg" });
      transfer.items.add(file);
      names.push(photo.name);
    }
    input.files = transfer.files;
    if (!input.files || input.files.length !== photos.length) {
      throw new Error("Browser menolak pemasangan " + photos.length + " foto otomatis pada kolom " + spec.role + ".");
    }
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    attached.add(input);
    setStatus("Foto untuk " + spec.role + " dipilih: " + names.join(", ") + ". Menunggu konfirmasi Google…");

    // The file input can live in Google's Drive picker frame while the
    // uploaded filename chips are rendered in the parent Google Form frame.
    if (!isTopFrame) {
      sendFrameUploadStatus("selected", spec, JSON.stringify(names));
      return true;
    }

    const started = Date.now();
    while (Date.now() - started < 60000) {
      await new Promise(resolve => setTimeout(resolve, 700));
      if (photoChipVisible(spec, names)) {
        frameUploadedRoles.add(spec.key);
        if (activeUploadSpec && activeUploadSpec.key === spec.key) {
          activeUploadRole = null;
          activeUploadSpec = null;
        }
        return true;
      }
    }
    throw new Error("File " + names.join(", ") + " sudah dipilih, tetapi Google belum mengonfirmasi seluruh foto pada kolom " + spec.role + ".");
  }

  async function handleUploads() {
    const inputs = visibleFileInputs();
    if (!inputs.length) return false;
    const cards = visiblePhotoUploadCards();
    const specs = buildUploadSpecs(cards);
    for (let i = 0; i < inputs.length; i += 1) {
      const input = inputs[i];
      if (attached.has(input)) continue;
      const container = questionContainer(input);
      const inputLabels = [
        input.getAttribute("aria-label") || "",
        input.getAttribute("title") || "",
        input.getAttribute("name") || ""
      ].join(" ");
      let spec = (isTopFrame ? activeUploadSpec : frameUploadSpec) ||
        specs.find(item => item.card.contains(input)) ||
        (cards.length === inputs.length ? specs[i] : null);
      if (!spec) {
        const role = roleFromQuestion(container.innerText || "") ||
          roleFromQuestion(frameLabelText()) ||
          roleFromQuestion(inputLabels);
        if (role) {
          spec = {
            role,
            key: role,
            count: role === "freezer" ? 2 : 1,
            extraStart: 0,
            category: role === "freezer" || role === "chiller" ? role : "",
            card: null,
            cardIndex: -1
          };
        }
      }
      if (!spec) {
        if (!isTopFrame && Date.now() - frameScanStartedAt < 12000) return false;
        throw new Error("Kolom upload ditemukan, tetapi label pertanyaan belum dapat dipastikan. Demi mencegah foto tertukar, proses dihentikan.");
      }
      await attachInput(input, spec);
    }
    return true;
  }

  function schedule(delay) {
    if (!isTopFrame) return;
    window.setTimeout(() => tick().catch(error => pause(error.message || String(error))), delay || 900);
  }

  function scheduleFrameScan(delay) {
    if (isTopFrame) return;
    window.setTimeout(() => scanFrameUploads().catch(error => {
      active = false;
      sendFrameUploadStatus("error", frameUploadSpec || frameRoleHint, error.message || String(error));
    }), delay || 900);
  }

  async function scanFrameUploads() {
    if (isTopFrame || !active || busy || !customer) return;
    if (Date.now() - frameScanStartedAt > 60000) return;
    busy = true;
    try {
      broadcastUploadRoleHints();
      const inputs = visibleFileInputs();
      if (inputs.length) {
        await handleUploads();
      } else if (frameRoleHint) {
        clickPickerUploadTabIfPresent();
      }
    } catch (error) {
      active = false;
      sendFrameUploadStatus("error", frameUploadSpec || frameRoleHint, error.message || String(error));
      return;
    } finally {
      busy = false;
    }
    scheduleFrameScan(900);
  }

  async function tick() {
    if (!isTopFrame || !active || busy || !customer) return;
    busy = true;
    try {
      buildOverlay();
      broadcastUploadRoleHints();

      if (hasConfirmation()) {
        active = false;
        setStatus("Konfirmasi Google terdeteksi. Menyimpan status terkirim…");
        await chrome.runtime.sendMessage({ type: "FORM_SUBMITTED", code: String(customer.code) });
        return;
      }

      await reconcileExistingPhotoUploads();
      if (!checkPendingUpload()) {
        busy = false;
        schedule(900);
        return;
      }

      fillKnownRules();

      const fileInputs = visibleFileInputs();
      if (fileInputs.length) {
        await handleUploads();
        if (!active) return;
      }

      const uploadCards = visiblePhotoUploadCards();
      if (uploadCards.length) {
        const neededSpecs = buildUploadSpecs(uploadCards);
        const allUploaded = neededSpecs.length > 0 && neededSpecs.every(spec => frameUploadedRoles.has(spec.key));
        if (!allUploaded) {
          if (!activeUploadRole) {
            const opened = openNextPhotoUpload(uploadCards);
            if (opened) {
              busy = false;
              schedule(1200);
              return;
            }
          }
          uploadWaitStarted = uploadWaitStarted || Date.now();
          const elapsed = uploadDialogStartedAt ? Date.now() - uploadDialogStartedAt : Date.now() - uploadWaitStarted;
          if (activeUploadRole) {
            setStatus("Pemilih file Foto " + (activeUploadRole === "inner" ? "Dalam" : "Luar") + " dibuka. Mencari input upload untuk memasang foto otomatis…");
          } else {
            setStatus("Mencari kolom upload dan memasangkan foto otomatis…");
          }
          if (elapsed < 60000) {
            busy = false;
            schedule(1000);
            return;
          }
          pause("Tombol Tambahkan file sudah dibuka, tetapi browser/Google Forms tidak mengekspos input file yang dapat diisi otomatis. Upload manual masih diperlukan pada halaman ini.");
          return;
        }
        uploadWaitStarted = 0;
        uploadDialogStartedAt = 0;
        activeUploadRole = null;
      }

      const errors = validationErrors();
      if (errors.length) {
        pause("Google Form menemukan jawaban wajib yang belum terisi: " + errors.join(" | "));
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

  window.addEventListener("message", event => {
    if (isTopFrame || (event.source !== window.parent && event.source !== window.top) || !event.data || event.data.type !== "AUTO_SURVEY_UPLOAD_ROLE") return;
    if (!["outer", "inner", "freezer", "chiller"].includes(event.data.role)) return;
    if (event.data.customerCode && customer && String(event.data.customerCode) !== String(customer.code)) return;
    frameRoleHint = event.data.role;
    frameUploadSpec = {
      role: event.data.role,
      key: event.data.key || event.data.role,
      count: Number(event.data.count || (event.data.role === "freezer" ? 2 : 1)),
      extraStart: Number(event.data.extraStart || 0),
      category: event.data.category || "",
      cardIndex: Number(event.data.cardIndex ?? -1),
      card: null
    };
    if (active) scheduleFrameScan(100);
  });

  chrome.runtime.onMessage.addListener(message => {
    if (message.type === "START_CUSTOMER") {
      customer = message.customer;
      index = Number(message.index || 0);
      total = Number(message.total || 0);
      active = true;
      busy = false;
      lastActionKey = "";
      lastActionAt = 0;
      waitingSince = 0;
      uploadWaitStarted = 0;
      uploadDialogStartedAt = 0;
      activeUploadRole = null;
      activeUploadSpec = null;
      pendingUpload = null;
      frameRoleHint = null;
      frameUploadSpec = null;
      frameUploadedRoles.clear();
      frameScanStartedAt = Date.now();
      if (isTopFrame) {
        buildOverlay();
        setStatus("Customer " + customer.code + " · antrean " + (index + 1) + "/" + total + " · otomatis berjalan.");
        schedule(1200);
      } else {
        scheduleFrameScan(1200);
      }
    } else if (message.type === "PAUSE_AUTOMATION") {
      pause("Dijeda dari kontrol ekstensi.");
    } else if (message.type === "RESUME_AUTOMATION") {
      active = true;
      busy = false;
      if (isTopFrame && resumeButton) resumeButton.style.display = "none";
      if (isTopFrame) {
        setStatus("Otomatisasi dilanjutkan.");
        schedule(300);
      } else {
        frameScanStartedAt = Date.now();
        scheduleFrameScan(300);
      }
    } else if (message.type === "FRAME_UPLOAD_STATUS" && isTopFrame) {
      if (message.status === "selected" && ["outer", "inner", "freezer", "chiller"].includes(message.role)) {
        let names = [];
        try { names = JSON.parse(message.detail || "[]"); } catch (_) { names = String(message.detail || "").split("|").filter(Boolean); }
        const spec = {
          role: message.role,
          key: message.key || message.role,
          count: Number(message.count || 1),
          extraStart: Number(message.extraStart || 0),
          category: message.category || "",
          cardIndex: Number(message.cardIndex ?? -1),
          card: null
        };
        pendingUpload = {
          spec,
          role: message.role,
          key: spec.key,
          names,
          startedAt: Date.now()
        };
        setStatus("Foto " + names.join(", ") + " dipilih. Menunggu Google mengonfirmasi kolom " + message.role + "…");
        schedule(300);
      } else if (message.status === "done" && ["outer", "inner", "freezer", "chiller"].includes(message.role)) {
        const key = message.key || message.role;
        frameUploadedRoles.add(key);
        if (activeUploadSpec && activeUploadSpec.key === key) {
          activeUploadRole = null;
          activeUploadSpec = null;
        }
        setStatus("Upload " + message.role + " berhasil dipasang otomatis. Memeriksa kolom lainnya…");
        schedule(300);
      } else if (message.status === "error") {
        pause("Upload foto otomatis gagal: " + (message.detail || "alasan tidak diketahui."));
      }
    } else if (message.type === "RUN_FINISHED") {
      active = false;
      if (isTopFrame) setStatus("Semua customer dalam antrean selesai.");
    }
  });

  if (isTopFrame) buildOverlay();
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