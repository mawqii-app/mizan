// مرايا — a pass-through worker, scoped to /maraya/ only.
// It exists so the app has its own installable identity and never caches a page
// that a deploy has replaced. Its scope is /maraya/, so it can never control a
// page under /mizan/ and ميزان's worker can never control this one.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {
  // No respondWith: every request goes to the network as usual.
});
