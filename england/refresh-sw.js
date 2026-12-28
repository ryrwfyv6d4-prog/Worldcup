// Pulled into the generated service worker (vite.config.js importScripts).
//
// When a new version takes over, reload every open copy of the app that is
// still on the old one. The page has its own listener for this, but on a cold
// open the browser can fetch and start the new version before the page is
// listening, and it then sat on the old one until next time. Doing it from
// here works whatever version the page is, however old.
let replacing = false;
const current = new Set();      // pages this version served, so already new
const told = new Set();

self.addEventListener('install', () => { replacing = Boolean(self.registration.active); });
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate' && event.resultingClientId) current.add(event.resultingClientId);
});

async function refreshOld() {
  for (const w of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    if (current.has(w.id) || told.has(w.id) || !w.navigate) continue;
    // Same site, different app; and never interrupt a draw
    if (!w.url.startsWith(self.registration.scope) || w.url.includes('draw-night')) continue;
    told.add(w.id);
    w.navigate(w.url).catch(() => { told.delete(w.id); /* not ready yet: the next pass tries again */ });
  }
}

self.addEventListener('activate', (event) => {
  if (!replacing) return;       // first ever install: the page is already new
  event.waitUntil(self.clients.claim());
  // Not part of waitUntil: a reload waits for this worker to finish
  // activating, so waiting for the reload would lock the two together. More
  // than one pass, because a page that is still opening isn't listed yet.
  for (const ms of [0, 700, 2000, 5000]) setTimeout(refreshOld, ms);
});
