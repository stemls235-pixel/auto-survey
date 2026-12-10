/* AUTO SURVEY — RAR/ZIP loader.
   Uses the official browser bundle filename from Filing's browser CDN example.
   Selected archive contents are processed locally in this browser. */
(() => {
  'use strict';

  const SOURCES = [
    {
      name: 'Unpkg',
      script: 'https://unpkg.com/filing@0.1.2/dist/umd/filing.browser.min.js',
      wasm: 'https://unpkg.com/filing@0.1.2/dist/esm/wasm/archive.wasm'
    },
    {
      name: 'jsDelivr',
      script: 'https://cdn.jsdelivr.net/npm/filing@0.1.2/dist/umd/filing.browser.min.js',
      wasm: 'https://cdn.jsdelivr.net/npm/filing@0.1.2/dist/esm/wasm/archive.wasm'
    },
    {
      name: 'jsDelivr Fastly',
      script: 'https://fastly.jsdelivr.net/npm/filing@0.1.2/dist/umd/filing.browser.min.js',
      wasm: 'https://fastly.jsdelivr.net/npm/filing@0.1.2/dist/esm/wasm/archive.wasm'
    }
  ];

  const shim = {};
  let nativeApi = null;
  const scriptLoads = new Map();

  function loadLibraryScript(source) {
    if (nativeApi) return Promise.resolve(nativeApi);
    if (scriptLoads.has(source.script)) return scriptLoads.get(source.script);

    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      let settled = false;
      const timer = setTimeout(() => finish(new Error('Waktu tunggu CDN habis.')), 25000);

      function finish(error) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;

        if (error) {
          script.remove();
          reject(error);
          return;
        }

        const api = window.filing;
        if (api && typeof api.FilingBrowser === 'function' &&
            api.FilingBrowser !== FallbackFilingBrowser) {
          nativeApi = { FilingBrowser: api.FilingBrowser };
          shim.FilingBrowser = FallbackFilingBrowser;
          window.filing = shim;
          resolve(nativeApi);
        } else {
          window.filing = shim;
          reject(new Error('Bundle termuat, tetapi FilingBrowser tidak ditemukan pada window.filing.'));
        }
      }

      script.src = source.script;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => finish();
      script.onerror = () => finish(new Error('Gagal mengunduh bundle browser: ' + source.script));
      document.head.appendChild(script);
    });

    const retryable = promise.catch((error) => {
      scriptLoads.delete(source.script);
      throw error;
    });
    scriptLoads.set(source.script, retryable);
    return retryable;
  }

  class FallbackFilingBrowser {
    constructor(options = {}) {
      this.options = options;
    }

    async extract(file, options = {}) {
      const errors = [];
      for (const source of SOURCES) {
        try {
          const api = nativeApi || await loadLibraryScript(source);
          const extractor = new api.FilingBrowser({
            ...this.options,
            wasmUrl: source.wasm
          });
          return await extractor.extract(file, options);
        } catch (error) {
          errors.push(source.name + ': ' + (error?.message || String(error)));
        }
      }
      throw new Error(
        'Gagal memuat modul pembaca RAR. Pastikan internet aktif dan coba lagi. ' +
        'Detail: ' + errors.join(' | ')
      );
    }
  }

  shim.FilingBrowser = FallbackFilingBrowser;
  window.filing = shim;
})();
