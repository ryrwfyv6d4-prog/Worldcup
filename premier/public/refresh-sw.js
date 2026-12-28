// Pulled into the generated service worker (vite.config.js importScripts).
//
// When a new version takes over, reload every open copy of the app. The page
// has its own listener for this, but on a cold open the browser can fetch and
// start the new version before the page is listening, and it then sat on the
// old one until next time. Doing it from here works whatever version the page
// is, however old.
let replacing = false;
self.addEventListener('install', () => { replacing = Boolean(self.registration.active); });
self.addEventListener('activate', (event) => {
  if (!replacing) return;       // first ever install: the page is already new
  event.waitUntil((async () => {
    await self.clients.claim();
    for (const w of await self.clients.matchAll({ type: 'window' })) {
      if (w.url.includes('draw-night')) continue;    // never interrupt a draw
      // Not awaited: the reload waits for this worker to finish activating, so
      // waiting for the reload here would lock the two together
      if (w.navigate) w.navigate(w.url).catch(() => { /* next open gets it */ });
    }
  })());
});
