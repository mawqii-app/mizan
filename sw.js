/* سياسة التطبيقات — service worker مشترك.
   الهدف: التطبيق يفتح أوفلاين بعد أول زيارة، والتحديثات توصل.
   - فتح صفحة: من الشبكة الأول، ولو مفيش نت من الكاش.
   - ملفات نفس الموقع: من الكاش فورًا وبيتحدث في الخلفية. */
const CACHE = 'pol-v2';
const abs = (p) => new URL(p, self.registration.scope).href;
const INDEX = abs('index.html');

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    for (const p of ['', 'index.html']) {
      try { const r = await fetch(abs(p), { cache: 'reload' }); if (r && r.ok) await c.put(abs(p), r); } catch (err) {}
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let u;
  try { u = new URL(req.url); } catch (err) { return; }
  if (u.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try { return await fetch(req); } catch (err) {
        return (await caches.match(req, { ignoreSearch: true })) ||
          (await caches.match(INDEX, { ignoreSearch: true })) ||
          new Response('مفيش نت والنسخة المحفوظة مش موجودة. افتح التطبيق مرة وانت متصل.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  e.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: false });
    if (hit) {
      fetch(req).then((res) => { if (res && res.ok) caches.open(CACHE).then((c) => c.put(req, res)); }).catch(() => {});
      return hit;
    }
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === 'basic') { const c = await caches.open(CACHE); c.put(req, res.clone()); }
      return res;
    } catch (err) {
      return new Response('', { status: 504 });
    }
  })());
});
