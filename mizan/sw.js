// ميزان الشارع — a pass-through worker. It exists so the app has its own
// installable identity and never caches a page that a deploy has replaced.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // No respondWith: every request goes to the network as usual.
});
