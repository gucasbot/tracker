/* Cross-origin isolation for GitHub Pages and other static hosts.
   Adapted from the MIT-licensed coi-serviceworker approach: the worker
   rewrites responses with COOP/COEP so SharedArrayBuffer is available.
   Content-Encoding is dropped so a gzipped GitHub Pages asset is not
   decoded a second time. Scope follows the script, including /tracker/. */
(function () {
  if (typeof window === "undefined") {
    self.addEventListener("install", function () { self.skipWaiting(); });
    self.addEventListener("activate", function (event) {
      event.waitUntil(self.clients.claim());
    });
    self.addEventListener("fetch", function (event) {
      if (event.request.cache === "only-if-cached" && event.request.mode !== "same-origin") {
        return;
      }
      event.respondWith(fetch(event.request).then(function (response) {
        if (response.status === 0) {
          return response;
        }
        const headers = new Headers(response.headers);
        headers.set("Cross-Origin-Embedder-Policy", "require-corp");
        headers.set("Cross-Origin-Opener-Policy", "same-origin");
        headers.set("Cross-Origin-Resource-Policy", "cross-origin");
        headers.delete("content-encoding");
        headers.delete("content-length");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: headers
        });
      }).catch(function (error) {
        console.error(error);
        return new Response("coi fetch failed", { status: 502 });
      }));
    });
    return;
  }

  if (window.crossOriginIsolated || !window.navigator.serviceWorker) {
    return;
  }
  const script = document.currentScript && document.currentScript.src;
  if (!script) {
    return;
  }
  const key = "tracker-coi-reloads";
  const reloads = Number(sessionStorage.getItem(key) || "0");
  const scopeUrl = new URL("./", script);
  navigator.serviceWorker.register(script, { scope: scopeUrl.href, updateViaCache: "none" }).then(function (registration) {
    if (registration.active && !navigator.serviceWorker.controller && reloads < 2) {
      sessionStorage.setItem(key, String(reloads + 1));
      window.location.reload();
    }
    const worker = registration.installing || registration.waiting;
    if (worker) {
      worker.addEventListener("statechange", function () {
        if (worker.state === "activated" && !window.crossOriginIsolated && reloads < 2) {
          sessionStorage.setItem(key, String(reloads + 1));
          window.location.reload();
        }
      });
    }
  }).catch(function (error) {
    console.error(error);
  });
})();
