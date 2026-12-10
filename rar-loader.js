/* AUTO SURVEY — RAR/ZIP loader with CDN + WebAssembly fallback.
   Archive bytes stay in the browser; no file is uploaded to a server. */
(() => {
  'use strict';

  const SOURCES = [
    {
      name: 'jsDelivr',
      script: 'https://cdn.jsdelivr.net/npm/filing@0.1.2/dist/umd/filing.min.js',
      wasm: 'https://cdn.jsdelivr.net/npm/filing@0.1.2/dist/esm/wasm/archive.wasm'
    },
    {
      name: 'Unpkg',
      script: 'https://unpkg.com/filing@0.1.2/dist/umd/filing.min.js',
      wasm: 'https://unpkg.com/filing@0.1.2/dist/esm/wasm/archive.wasm'
    },
    {
      name: 'jsDelivr Fastly',
      script: 'https://fastly.jsdelivr.net/npm/filing@0.1.2/dist/umd/filing.min.js',
      wasm: 'https://fastly.jsdelivr.net/npm/filing@0.1.2/dist/esm/wasm/archive.wasm'
    }
  ];

  const shim = {};
  let nativeApi = null;
  const scriptLoads = new Map();

  function loadLibraryScript(url) {
    if (nativeApi) return Promise.resolve(nativeApi);
    if (scriptLoads.has(url)) return scriptLoads.get(url);

    const promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      let finished = false;

      const timer = setTimeout(() => finish(new Error('CDN tidak merespons dalam 25 detik.')), 25000);

      function finish(error) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;

        if (error) {
          script.remove();
          reject(error);
          return;
        }

        const loadedApi = window.filing;
        if (loadedApi && typeof loadedApi.FilingBrowser === 'function' &&
            loadedApi.FilingBrowser !== FallbackFilingBrowser) {
          nativeApi = { FilingBrowser: loadedApi.FilingBrowser };
          shim.FilingBrowser = FallbackFilingBrowser;
          window.filing = shim;
          resolve(nativeApi);
        } else {
          shim.FilingBrowser = FallbackFilingBrowser;
          window.filing = shim;
          reject(new Error('Library termuat, tetapi API FilingBrowser tidak ditemukan.'));
        }
      }

      script.src = url;
      script.async = true;
      script.crossOrigin = 'anonymous';
      script.onload = () => finish();
      script.onerror = () => finish(new Error('Gagal mengunduh library: ' + url));
      document.head.appendChild(script);
    });

    const retryablePromise = promise.catch((error) => {
      scriptLoads.delete(url);
      throw error;
    });
    scriptLoads.set(url, retryablePromise);
    return retryablePromise;
  }

  class FallbackFilingBrowser {
    constructor(options = {}) {
      this.options = options;
    }

    async extract(file, options = {}) {
      const failures = [];

      for (const source of SOURCES) {
        try {
          const api = nativeApi || await loadLibraryScript(source.script);
          const extractor = new api.FilingBrowser({
            ...this.options,
            wasmUrl: source.wasm
          });
          return await extractor.extract(file, options);
        } catch (error) {
          failures.push(source.name + ': ' + (error?.message || String(error)));
        }
      }

      throw new Error(
        'Modul RAR gagal dimuat dari semua CDN. Periksa koneksi internet dan coba lagi. ' +
        'Arsip berpassword atau RAR multipart mungkin tidak didukung. Detail: ' +
        failures.join(' | ')
      );
    }
  }

  shim.FilingBrowser = FallbackFilingBrowser;
  window.filing = shim;
})();
