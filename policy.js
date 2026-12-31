/* سياسة التطبيقات ٢ — ملف مشترك لكل التطبيقات.
   بيدير: ١٠ ثيمات، حجم الخط، كثافة العرض، لون التمييز، إخفاء وترتيب الأقسام،
   التثبيت على الجهاز، وسطر «مفيش نت». كل حاجة بتتحفظ على الجهاز (localStorage).
   الترتيب: يتحمّل في <head> قبل الـbody عشان الثيم يتطبق قبل الرسم. */
(function () {
  'use strict';
  var KEY = 'app.policy.v2';
  var OLD = 'app.policy.v1';
  var root = document.documentElement;

  /* ---------- الثيمات ---------- */
  var PALETTES = [
    { id: 'daw',     name: 'فاتح',    mode: 'light' },
    { id: 'layl',    name: 'غامق',    mode: 'dark'  },
    { id: 'waraq',   name: 'ورقي',    mode: 'light' },
    { id: 'hadea',   name: 'هادي',    mode: 'light' },
    { id: 'sage',    name: 'أخضر',    mode: 'light' },
    { id: 'banaf',   name: 'بنفسجي',  mode: 'light' },
    { id: 'teen',    name: 'طيني',    mode: 'light' },
    { id: 'nile',    name: 'ليلي',    mode: 'dark'  },
    { id: 'ghorub',  name: 'غروب',    mode: 'dark'  },
    { id: 'tabayun', name: 'تباين',   mode: 'light' }
  ];
  var ACCENTS = [
    ['', 'افتراضي'], ['#0f766e', 'أخضر'], ['#2563eb', 'أزرق'],
    ['#7c3aed', 'بنفسجي'], ['#c2410c', 'برتقالي'], ['#be185d', 'وردي']
  ];
  var FS = [[0.92, 'صغير'], [1, 'عادي'], [1.1, 'كبير'], [1.2, 'كبير جدًا']];

  function palette(id) {
    for (var i = 0; i < PALETTES.length; i++) if (PALETTES[i].id === id) return PALETTES[i];
    return null;
  }

  /* ---------- التخزين ---------- */
  var S = {};
  try { S = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { S = {}; }
  if (!S.theme || (S.theme !== 'auto' && !palette(S.theme))) {
    var old = null;
    try { old = JSON.parse(localStorage.getItem(OLD) || 'null'); } catch (e2) { old = null; }
    if (old && old.theme === 'light') S.theme = 'daw';
    else if (old && old.theme === 'dark') S.theme = 'layl';
    else S.theme = 'auto';
  }
  if (typeof S.fs !== 'number' || S.fs < 0 || S.fs > 3) S.fs = 1;
  if (S.density !== 'compact') S.density = 'comfy';
  if (typeof S.accent !== 'string') S.accent = '';
  if (!S.sections || typeof S.sections !== 'object') S.sections = { hidden: [], order: [] };
  if (!Array.isArray(S.sections.hidden)) S.sections.hidden = [];
  if (!Array.isArray(S.sections.order)) S.sections.order = [];

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
  }

  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  /* ---------- التطبيق ---------- */
  var meta = document.querySelector('meta[name="theme-color"]');
  var lightColor = meta ? meta.getAttribute('content') : '';
  var darkColor = root.getAttribute('data-dark-theme-color') || '#11161a';

  function activePalette() {
    if (S.theme === 'auto') return palette((mq && mq.matches) ? 'layl' : 'daw');
    return palette(S.theme) || palette('daw');
  }

  function paintTheme() {
    var pal = activePalette();
    var mode = pal.mode;
    root.setAttribute('data-palette', pal.id);
    root.setAttribute('data-theme', mode);
    if (meta) meta.setAttribute('content', mode === 'dark' ? darkColor : lightColor);
    if (typeof window.__appThemeHook === 'function') {
      try { window.__appThemeHook(mode, S.theme); } catch (e) {}
    }
  }

  function paintFs() {
    root.style.setProperty('--pol-fs', String(FS[S.fs][0]));
    root.setAttribute('data-fs', String(S.fs + 1));
  }

  function paintDensity() {
    root.setAttribute('data-density', S.density);
  }

  function paintAccent() {
    if (S.accent) root.style.setProperty('--pal-accent', S.accent);
    else root.style.removeProperty('--pal-accent');
  }

  paintTheme(); paintFs(); paintDensity(); paintAccent();

  if (mq) {
    var onSys = function () { if (S.theme === 'auto') { paintTheme(); syncAll(); } };
    if (mq.addEventListener) mq.addEventListener('change', onSys);
    else if (mq.addListener) mq.addListener(onSys);
  }

  /* ---------- التثبيت ---------- */
  function standalone() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) ||
        (window.matchMedia && window.matchMedia('(display-mode: minimal-ui)').matches) ||
        window.navigator.standalone === true;
    } catch (e) { return false; }
  }
  var installed = standalone();
  var deferred = null;
  var iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferred = e;
    renderInstall();
  });
  window.addEventListener('appinstalled', function () {
    installed = true;
    deferred = null;
    renderInstall();
  });

  function install() {
    if (!deferred) return;
    var ev = deferred;
    deferred = null;
    try { ev.prompt(); } catch (e) {}
    var p = ev.userChoice;
    if (p && typeof p.then === 'function') {
      p.then(function (choice) {
        if (choice && choice.outcome === 'accepted') installed = true;
        renderInstall();
      }, function () { renderInstall(); });
    } else {
      renderInstall();
    }
  }

  /* ---------- الأقسام: إخفاء وترتيب ---------- */
  var NAV_SEL = '[data-pol-nav],[role="tablist"],.tabbar,nav.tabs,nav,.segmented,.tabs';
  var discovered = [];   // [{id,label,item,panel,container}]
  var busy = false;

  function slug(s) {
    return String(s || '').trim().replace(/\s+/g, '-').replace(/[^\w\u0600-\u06FF-]/g, '').slice(0, 40) || 'section';
  }

  function isItem(n) {
    return n && (n.tagName === 'BUTTON' || n.tagName === 'A' || n.getAttribute('role') === 'tab' ||
      n.hasAttribute('data-tab') || n.hasAttribute('data-pol-item'));
  }

  function panelFor(id, item) {
    var ac = item.getAttribute && item.getAttribute('aria-controls');
    if (ac) { var p1 = document.getElementById(ac); if (p1) return p1; }
    var cands = ['#p-' + id, '[data-panel="' + id + '"]', '[data-section="' + id + '"]', '#' + id + '-panel'];
    for (var i = 0; i < cands.length; i++) {
      try { var n = document.querySelector(cands[i]); if (n) return n; } catch (e) {}
    }
    return null;
  }

  function detect() {
    var found = [];
    var navs = document.querySelectorAll(NAV_SEL);
    for (var i = 0; i < navs.length; i++) {
      var nav = navs[i];
      if (nav.closest('.pol-sheet')) continue;
      var kids = nav.children, items = [];
      for (var j = 0; j < kids.length; j++) if (isItem(kids[j])) items.push(kids[j]);
      if (items.length < 2) continue;
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        var id = it.getAttribute('data-tab') || it.getAttribute('data-target') ||
          it.getAttribute('data-pol-id') || it.getAttribute('aria-controls') || it.id || '';
        var label = (it.getAttribute('aria-label') || it.textContent || '').trim().replace(/\s+/g, ' ');
        if (!label) continue;
        if (!id) id = slug(label);
        found.push({ id: id, label: label, item: it, panel: panelFor(id, it), container: nav });
      }
      break; // أول شريط تنقّل بس
    }
    return found;
  }

  function applySections() {
    if (!discovered.length) return;
    busy = true;
    var order = S.sections.order, hidden = S.sections.hidden;

    // إخفاء
    for (var i = 0; i < discovered.length; i++) {
      var d = discovered[i];
      var hide = hidden.indexOf(d.id) >= 0;
      d.item.style.display = hide ? 'none' : '';
      d.item.setAttribute('data-pol-hidden', hide ? '1' : '0');
      if (d.panel) {
        if (hide) { d.panel.setAttribute('data-pol-was', d.panel.style.display || ''); d.panel.style.display = 'none'; }
        else if (d.panel.getAttribute('data-pol-was') !== null) {
          d.panel.style.display = d.panel.getAttribute('data-pol-was');
          d.panel.removeAttribute('data-pol-was');
        }
      }
    }

    // ترتيب
    var container = discovered[0].container;
    if (order && order.length) {
      var pos = function (id) { var p = order.indexOf(id); return p < 0 ? 999 : p; };
      var items = discovered.slice().sort(function (a, b) { return pos(a.id) - pos(b.id); });
      for (var m = 0; m < items.length; m++) {
        if (items[m].container === container) container.appendChild(items[m].item);
      }
      discovered = items;
    }

    // لو التبويب المفتوح اتخفي، افتح أول واحد ظاهر
    var active = null, firstVisible = null;
    for (var n = 0; n < discovered.length; n++) {
      var x = discovered[n];
      var on = x.item.classList.contains('on') || x.item.classList.contains('is-on') ||
        x.item.classList.contains('active') || x.item.getAttribute('aria-selected') === 'true';
      if (on) active = x;
      if (!firstVisible && hidden.indexOf(x.id) < 0) firstVisible = x;
    }
    if (active && hidden.indexOf(active.id) >= 0 && firstVisible && typeof firstVisible.item.click === 'function') {
      try { firstVisible.item.click(); } catch (e) {}
    }
    busy = false;
  }

  function refreshSections() {
    var next = detect();
    if (!next.length && !discovered.length) return;
    if (next.length) discovered = next;
    applySections();
  }

  var moTimer = null;
  if (window.MutationObserver) {
    var mo = new MutationObserver(function () {
      if (busy) return;
      clearTimeout(moTimer);
      moTimer = setTimeout(function () { refreshSections(); }, 120);
    });
    var startMO = function () {
      try { mo.observe(document.body, { childList: true, subtree: true }); } catch (e) {}
    };
    if (document.body) startMO();
    else document.addEventListener('DOMContentLoaded', startMO);
  }

  /* ---------- سطر «مفيش نت» ---------- */
  var offlineBar = null;
  function renderOffline() {
    var off = (typeof navigator.onLine === 'boolean') && !navigator.onLine;
    if (off && !offlineBar) {
      offlineBar = el('div', 'pol-offline');
      offlineBar.setAttribute('role', 'status');
      offlineBar.textContent = 'مفيش نت — بتشوف اللي متخزن على جهازك. اللي محتاج نت هيقولك.';
      document.body.appendChild(offlineBar);
    } else if (!off && offlineBar) {
      if (offlineBar.parentNode) offlineBar.parentNode.removeChild(offlineBar);
      offlineBar = null;
    }
  }
  window.addEventListener('online', renderOffline);
  window.addEventListener('offline', renderOffline);

  /* ---------- الواجهة ---------- */
  var gear, sheet, backdrop, installBox, themeChips, accentBox, fsChips, densityChips, sectionsBox;

  function el(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }

  function group(title) {
    var g = el('div', 'pol-group');
    g.appendChild(el('div', 'pol-label', title));
    sheet.appendChild(g);
    return g;
  }

  function build() {
    if (document.querySelector('.pol-gear')) return;

    gear = el('button', 'pol-gear');
    gear.type = 'button';
    gear.setAttribute('aria-label', 'المظهر والتثبيت');
    gear.setAttribute('title', 'المظهر والتثبيت');
    gear.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<circle cx="12" cy="12" r="3.2"/>' +
      '<path d="M19.1 14.6a1.5 1.5 0 0 0 .3 1.65l.05.05a1.8 1.8 0 1 1-2.55 2.55l-.05-.05a1.5 1.5 0 0 0-1.65-.3 1.5 1.5 0 0 0-.9 1.37V20a1.8 1.8 0 1 1-3.6 0v-.08a1.5 1.5 0 0 0-.98-1.37 1.5 1.5 0 0 0-1.65.3l-.05.05a1.8 1.8 0 1 1-2.55-2.55l.05-.05a1.5 1.5 0 0 0 .3-1.65 1.5 1.5 0 0 0-1.37-.9H4a1.8 1.8 0 1 1 0-3.6h.08a1.5 1.5 0 0 0 1.37-.98 1.5 1.5 0 0 0-.3-1.65l-.05-.05a1.8 1.8 0 1 1 2.55-2.55l.05.05a1.5 1.5 0 0 0 1.65.3h.02c.6-.25 1-.83 1.02-1.48V4a1.8 1.8 0 1 1 3.6 0v.08c.02.65.42 1.23 1.02 1.48a1.5 1.5 0 0 0 1.65-.3l.05-.05a1.8 1.8 0 1 1 2.55 2.55l-.05.05a1.5 1.5 0 0 0-.3 1.65v.02c.25.6.83 1 1.48 1.02H20a1.8 1.8 0 1 1 0 3.6h-.08c-.65.02-1.23.42-1.48 1.02Z"/>' +
      '</svg>';

    backdrop = el('div', 'pol-backdrop');
    backdrop.hidden = true;

    sheet = el('div', 'pol-sheet');
    sheet.hidden = true;
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'المظهر والتثبيت');

    var head = el('div', 'pol-head');
    head.appendChild(el('strong', 'pol-title', 'المظهر والتثبيت'));
    var x = el('button', 'pol-x', '✕');
    x.type = 'button';
    x.setAttribute('aria-label', 'إغلاق');
    head.appendChild(x);
    sheet.appendChild(head);

    /* ١) الثيمات */
    var g1 = group('الثيم');
    themeChips = el('div', 'pol-chips');
    var autoB = el('button', 'pol-chip pol-chip-wide', 'زي الجهاز');
    autoB.type = 'button';
    autoB.setAttribute('data-theme-choice', 'auto');
    autoB.addEventListener('click', function () { setTheme('auto'); });
    themeChips.appendChild(autoB);
    for (var i = 0; i < PALETTES.length; i++) {
      (function (p) {
        var b = el('button', 'pol-chip pol-swatch-chip');
        b.type = 'button';
        b.setAttribute('data-theme-choice', p.id);
        b.setAttribute('data-mode', p.mode);
        b.innerHTML = '<span class="pol-dot" aria-hidden="true"></span><span class="pol-chip-t">' + p.name + '</span>';
        b.addEventListener('click', function () { setTheme(p.id); });
        themeChips.appendChild(b);
      })(PALETTES[i]);
    }
    g1.appendChild(themeChips);

    /* ٢) لون التمييز */
    var g2 = group('لون التمييز');
    accentBox = el('div', 'pol-chips pol-chips-tight');
    for (var a = 0; a < ACCENTS.length; a++) {
      (function (pair) {
        var b = el('button', 'pol-accent-dot');
        b.type = 'button';
        b.setAttribute('data-accent', pair[0]);
        b.setAttribute('aria-label', pair[1]);
        b.setAttribute('title', pair[1]);
        if (pair[0]) b.style.background = pair[0];
        else b.className += ' pol-accent-default';
        b.addEventListener('click', function () { setAccent(pair[0]); });
        accentBox.appendChild(b);
      })(ACCENTS[a]);
    }
    g2.appendChild(accentBox);

    /* ٣) حجم الخط */
    var g3 = group('حجم الخط');
    fsChips = el('div', 'pol-chips');
    for (var f = 0; f < FS.length; f++) {
      (function (idx) {
        var b = el('button', 'pol-chip', FS[idx][1]);
        b.type = 'button';
        b.setAttribute('data-fs-choice', String(idx));
        b.addEventListener('click', function () { setFs(idx); });
        fsChips.appendChild(b);
      })(f);
    }
    g3.appendChild(fsChips);

    /* ٤) كثافة العرض */
    var g4 = group('كثافة العرض');
    densityChips = el('div', 'pol-chips');
    [['comfy', 'مريح'], ['compact', 'مضغوط']].forEach(function (pair) {
      var b = el('button', 'pol-chip', pair[1]);
      b.type = 'button';
      b.setAttribute('data-density-choice', pair[0]);
      b.addEventListener('click', function () { setDensity(pair[0]); });
      densityChips.appendChild(b);
    });
    g4.appendChild(densityChips);

    /* ٥) الأقسام */
    var g5 = group('الأقسام');
    sectionsBox = el('div', 'pol-sections');
    g5.appendChild(sectionsBox);

    /* ٦) التثبيت */
    var g6 = group('التطبيق على الجهاز');
    installBox = el('div', 'pol-install');
    g6.appendChild(installBox);

    sheet.appendChild(el('div', 'pol-note',
      'كل ده محفوظ على جهازك — الثيم والخط والكثافة ولون التمييز والأقسام اللي خبيتها. مفيش حساب ومفيش سيرفر.'));

    document.body.appendChild(gear);
    document.body.appendChild(backdrop);
    document.body.appendChild(sheet);

    gear.addEventListener('click', openSheet);
    x.addEventListener('click', closeSheet);
    backdrop.addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !sheet.hidden) closeSheet();
    });

    syncAll();
    renderInstall();
    renderOffline();
  }

  function syncAll() {
    if (themeChips) {
      var kids = themeChips.querySelectorAll('.pol-chip');
      for (var i = 0; i < kids.length; i++) {
        var on = kids[i].getAttribute('data-theme-choice') === S.theme;
        kids[i].classList.toggle('is-on', on);
        kids[i].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    }
    if (accentBox) {
      var dots = accentBox.querySelectorAll('.pol-accent-dot');
      for (var j = 0; j < dots.length; j++) {
        var isOn = (dots[j].getAttribute('data-accent') || '') === S.accent;
        dots[j].classList.toggle('is-on', isOn);
        dots[j].setAttribute('aria-pressed', isOn ? 'true' : 'false');
      }
    }
    if (fsChips) {
      var fs = fsChips.querySelectorAll('.pol-chip');
      for (var k = 0; k < fs.length; k++) {
        var onFs = Number(fs[k].getAttribute('data-fs-choice')) === S.fs;
        fs[k].classList.toggle('is-on', onFs);
        fs[k].setAttribute('aria-pressed', onFs ? 'true' : 'false');
      }
    }
    if (densityChips) {
      var dn = densityChips.querySelectorAll('.pol-chip');
      for (var m = 0; m < dn.length; m++) {
        var onD = dn[m].getAttribute('data-density-choice') === S.density;
        dn[m].classList.toggle('is-on', onD);
        dn[m].setAttribute('aria-pressed', onD ? 'true' : 'false');
      }
    }
    renderSections();
  }

  function renderSections() {
    if (!sectionsBox) return;
    sectionsBox.innerHTML = '';
    if (!discovered.length) { refreshSections(); }
    if (!discovered.length) {
      sectionsBox.appendChild(el('p', 'pol-hint', 'التطبيق ده مفيهوش أقسام ظاهرة تتخبى.'));
      return;
    }
    discovered.forEach(function (d, idx) {
      var row = el('div', 'pol-secrow');
      var lab = el('label', 'pol-seclab');
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = S.sections.hidden.indexOf(d.id) < 0;
      cb.addEventListener('change', function () { toggleSection(d.id, cb.checked); });
      lab.appendChild(cb);
      lab.appendChild(el('span', '', d.label));
      row.appendChild(lab);
      var up = el('button', 'pol-mini', '▲');
      up.type = 'button'; up.setAttribute('aria-label', 'فوق');
      up.addEventListener('click', function () { moveSection(d.id, -1); });
      var dn = el('button', 'pol-mini', '▼');
      dn.type = 'button'; dn.setAttribute('aria-label', 'تحت');
      dn.addEventListener('click', function () { moveSection(d.id, 1); });
      row.appendChild(up); row.appendChild(dn);
      sectionsBox.appendChild(row);
    });
    sectionsBox.appendChild(el('p', 'pol-hint', 'شيل علامة أي قسم مش بتستخدمه — بيرجع بأي وقت.'));
  }

  function renderInstall() {
    if (!installBox) return;
    installBox.innerHTML = '';
    if (installed) {
      installBox.appendChild(el('span', 'pol-ok', 'التطبيق مثبّت على الجهاز ✓'));
      return;
    }
    if (deferred) {
      var b = el('button', 'pol-install-btn', 'ثبّت التطبيق');
      b.type = 'button';
      b.addEventListener('click', install);
      installBox.appendChild(b);
      installBox.appendChild(el('p', 'pol-hint', 'هيفتحلك المتصفح نافذة التثبيت.'));
      return;
    }
    if (iOS) {
      var p = el('p', 'pol-hint');
      p.innerHTML = 'للتثبيت على الآيفون: اضغط زر المشاركة <span class="pol-share">⬆</span> تحت، وبعدين <b>«إضافة إلى الشاشة الرئيسية»</b>.';
      installBox.appendChild(p);
      return;
    }
    installBox.appendChild(el('p', 'pol-hint',
      'التثبيت بيظهر هنا لما المتصفح يسمح بيه. لو مش ظاهر، افتح قائمة المتصفح واختار «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».'));
  }

  function openSheet() {
    if (!sheet) build();
    sheet.hidden = false;
    backdrop.hidden = false;
    refreshSections();
    syncAll();
    renderInstall();
  }
  function closeSheet() {
    if (!sheet) return;
    sheet.hidden = true;
    backdrop.hidden = true;
  }

  /* ---------- التغييرات ---------- */
  function setTheme(v) {
    if (v !== 'auto' && !palette(v)) return;
    S.theme = v;
    save(); paintTheme(); syncAll();
    if (typeof window.__appPolicyOnTheme === 'function') {
      try { window.__appPolicyOnTheme(v); } catch (e) {}
    }
  }

  function setAccent(v) {
    S.accent = v || '';
    save(); paintAccent(); syncAll();
  }

  function setFs(i) {
    if (typeof i !== 'number' || i < 0 || i > 3) return;
    S.fs = i;
    save(); paintFs(); syncAll();
  }

  function setDensity(v) {
    if (v !== 'comfy' && v !== 'compact') return;
    S.density = v;
    save(); paintDensity(); syncAll();
  }

  function toggleSection(id, show) {
    var h = S.sections.hidden.filter(function (x) { return x !== id; });
    if (!show) h.push(id);
    S.sections.hidden = h;
    if (!S.sections.order.length) S.sections.order = discovered.map(function (d) { return d.id; });
    save(); applySections(); renderSections();
  }

  function moveSection(id, dir) {
    if (!S.sections.order.length) S.sections.order = discovered.map(function (d) { return d.id; });
    var ord = S.sections.order.slice();
    var i = ord.indexOf(id);
    if (i < 0) { ord = discovered.map(function (d) { return d.id; }); i = ord.indexOf(id); }
    var j = i + dir;
    if (i < 0 || j < 0 || j >= ord.length) return;
    var t = ord[i]; ord[i] = ord[j]; ord[j] = t;
    S.sections.order = ord;
    save(); applySections(); renderSections();
  }

  /* ---------- أوفلاين: تسجيل الـservice worker ---------- */
  function registerSW() {
    if (!('serviceWorker' in navigator) || location.protocol !== 'https:') return;
    // لو التطبيق عنده service worker بتاعه، منسجّلش بتاعنا
    fetch('sw.js', { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      if (r && r.ok) return;
      navigator.serviceWorker.register('./policy-sw.js').catch(function () {});
    }, function () {
      navigator.serviceWorker.register('./policy-sw.js').catch(function () {});
    });
  }

  function boot() {
    build();
    renderOffline();
    refreshSections();
    registerSW();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  window.__appPolicy = {
    version: 2,
    theme: function () {
      var p = activePalette();
      return p.mode;
    },
    themeChoice: function () { return S.theme; },
    palette: function () { return activePalette().id; },
    setTheme: function (v) {
      if (v === 'light') setTheme('daw');
      else if (v === 'dark') setTheme('layl');
      else setTheme(v);
    },
    setPalette: setTheme,
    palettes: PALETTES.map(function (p) { return { id: p.id, name: p.name, mode: p.mode }; }),
    accent: function () { return S.accent; },
    setAccent: setAccent,
    fs: function () { return S.fs; },
    setFs: setFs,
    density: function () { return S.density; },
    setDensity: setDensity,
    sections: function () { return discovered.map(function (d) { return { id: d.id, label: d.label, hidden: S.sections.hidden.indexOf(d.id) >= 0 }; }); },
    refreshSections: function () { refreshSections(); },
    setSections: function (list) {
      if (!Array.isArray(list)) return;
      S.sections.hidden = list.filter(function (x) { return x && x.hidden; }).map(function (x) { return x.id; });
      S.sections.order = list.map(function (x) { return x.id; });
      save(); applySections(); renderSections();
    },
    resolved: function () { return activePalette().mode; },
    online: function () { return navigator.onLine !== false; },
    installState: function () { return installed ? 'installed' : (deferred ? 'prompt' : (iOS ? 'ios' : 'none')); },
    install: install,
    open: openSheet,
    close: closeSheet,
    reset: function () {
      S = { theme: 'auto', fs: 1, density: 'comfy', accent: '', sections: { hidden: [], order: [] } };
      save(); paintTheme(); paintFs(); paintDensity(); paintAccent(); applySections(); syncAll();
    }
  };
})();
