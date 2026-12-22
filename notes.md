# مرايا / ميزان — how this is wired, and what a successor needs

Written 22 Dec 2026, end of the day's cycle. Read this first, then `coverage-queue.md`.

## The three pieces

1. **The page** — this repo, `mawqii-app/mizan`, served at https://mawqii-app.github.io/mizan/
   - `index.html` = ميزان الشارع (the original tool, dark palette)
   - `cosmetics/index.html` = مرايا (cream/blush palette)
   - `cosmetics/reports.html` = the token-protected reports page
   - `manifest.webmanifest`, `sw.js`, `icon-*.png`, `apple-touch-icon.png` = ميزان's install identity
   - `cosmetics/manifest.webmanifest`, `cosmetics/sw.js`, `cosmetics/icon-*.png` = مرايا's
   - The two apps install separately because their manifests declare different `id`s (`/mizan/` and
     `/mizan/cosmetics/`). The page folder is nested, so مرايا's service worker scope is the deeper
     one and it is the controller for its own pages.
   - `mizan/` in this repo is a leftover from a wrong path early on (duplicate icons + manifest +
     sw). Nothing links to it. Delete it when convenient.

2. **The function** — Supabase Edge Function `mizan`, project `pkdsiomjoznclkoudxfh`.
   Source of truth is the dashboard editor. `backend/index.ts` here is a committed copy with four
   secrets redacted (see the header in that file). **Do not deploy it from the repo without
   restoring `SNAPSHOT_TOKEN`, `REPORTS_TOKEN`, `ADMIN_CODE` and `CHEFAA_MS_KEY`** from the
   dashboard's Secrets screen, or the reports page, the admin code and the Chefaa reader break.
   Routes: `POST /lookup` (photo or name → analysis + prices), `POST /report` (user reports),
   `GET /reports?token=` (JSON), `POST /admin/reports` (code), `POST /snapshot`, `GET /status`.

3. **The table** — `public.nazra_reports` in the same project: one row per user report
   (`reason, note, query, product, price, store, gov, page, created_at`). RLS on, no public policy;
   the function reaches it with the service role. Reports are read in-app through
   `POST /admin/reports` with a code, and out-of-app through `cosmetics/reports.html?token=…`.

## Deploy loops that work

**Function (Supabase dashboard).** Open the function's Code tab, then in the page context:
`window.monaco.editor.getModels()[0].setValue(CODE)` — this is what `setval3.js` does — and check
the returned length equals the file's character count **before** clicking. Click "Deploy updates",
then click the dialog's "Deploy updates" **through `execute-js`** (coordinate clicks on that button
are unreliable). Wait ~25s, then verify by reading the model back. A deploy that silently did not
happen is the failure mode to guard against.

**Page (GitHub web editor).** Open the file, select all in `.cm-content`, `insertText` the new
content, commit, then wait 40–60s for Pages and verify a marker string is live
(`curl https://mawqii-app.github.io/mizan/cosmetics/ | grep <marker>`). Binary files (icons) go up
through the upload page with a `DataTransfer` + `File` injection.

**Price cache.** Every lookup's result is cached under a key prefixed `vNNN:price:`. **Bump that
prefix on any change to price logic or payload shape**, or the page keeps serving the old shape from
cache — this bit twice today (a new directory entry and a reverted filter both stayed invisible
until the bump). Current: `v102`.

## The source registry

All in `backend/index.ts`:
- `BEAUTY_STORES` — Shopify catalogue readers (7)
- `WOO_STORES` — WooCommerce Store API (12)
- `WOO_EN_STORES` — WooCommerce that only matches English (3): 10.8, ديفا بيوتي
- `SUGGEST_STORES` — Shopify suggest → catalogue fallback (22)
- `WHOLESALE_STORES` — وفرلك (2 entries, tagged «جملة», never sets a range)
- plus special readers wired inline: شيفاء, الطرشوبي, صيدلية المصري (Magento), وجوه (Faces),
  الخبيري (awfar), فارما وان, بيور كوزمو.

That is 46 registry entries; **38–40 answer on a normal beauty query**. Adding a source means: read
the same product at the same price on a page you actually fetched, then wire it, deploy, and check
`store_debug` in the payload (`fetched` → `afterRelevant` → `inPool`) to see where its offers die.

## Numbers a successor should not re-measure

- **Latency promise: 12s.** Store budget is 9.5s, assembly takes ~1s. Cold «شامبو» (the heaviest
  query, ~600 offers, 40 stores) measures **11.7s and 12.2s** on two cold runs — the closest number
  to the line. A two-hourly wake checks it and reports any query over 12000ms.
- **Run-to-run stability 5–7%**: the same query varies by that much in offer count between runs,
  because stores answer within a race and the tail is cut. Not a bug; do not chase it.
- **Vision provider: Cloudflare Workers AI** (`@cf/meta/llama-3.2-11b-vision-instruct`) is primary,
  with a **documented free ceiling of 30 requests/day** (`CLOUDFLARE_DAILY`). Fallbacks in order:
  cohere (30/day), groq (1000/day), mistral (500/day), openrouter (50/day), gemini (250/day). The
  per-provider daily counters are in `devicePoolToday()`; when one is spent the next takes over and
  the page shows «خلصت حصة النهارده…» only when all are.
- **Test images** used for every vision change: a Cetaphil bottle, an Ordinary serum, a shampoo.

## Known follow-ups (in priority order)

1. **OCR الليبل (label OCR).** `tesseract.js` is already loaded on the ميزان page but not on مرايا.
   Concrete steps: load it on `cosmetics/index.html`, run it on the uploaded photo **before** the
   vision call, take the largest confident text line as a candidate brand/model, and pass it as a
   second `search_query` to `/lookup` when `brand_confidence` is `low`. Measure on the three test
   images: does OCR text beat the vision model's `brand_guess` for the price query? Ship only if it
   does, and keep the vision call — OCR reads packaging, not product type.
2. **باقي المزودين (more vision providers).** The six in `PROVIDERS` are all free-tier. To add one:
   append to `PROVIDERS` with `style: "openai" | "gemini" | "cohere"`, its env key, and its real
   documented daily limit; then run the three test images and record which provider answered and
   whether the category and brand were right. Do not add a provider that needs a card.
3. **Brand-level price comparison** (the real fix for absurd prices). Not scheduled — see the
   section in `coverage-queue.md` and the comment where the shop-level guard used to be.
4. **Six governorates with no readable source**: Luxor (DNS-dead), Minya (Cloudflare), Aswan (JS
   bot challenge), Qena, Wadi El Gedid, Qalyoubia (nothing readable found). Each with the reason in
   `coverage-queue.md`.
5. **Damietta directory**: three pharmacies + حمودة سنتر. Numbers only from the business's own page.
   الطرشوبي's numbers stay unpublished (only its hotline 19121 is verified).

## Standing rules that are not negotiable

- No «أصلي/مضروب» verdict from a photo. Signs, checklist, and an explicit «تقدير مش حكم».
- Prices in EGP only, read from the store's own declared currency. Never convert.
- A source goes live only after the same product at the same price was seen on a page we read.
- Do not defeat a bot wall, a signed request or a keyed endpoint. Say which wall it is instead.
- No personal contact details of Ahmed anywhere in the page source.
- Email-only signups, no new accounts, no cards, no phone verification, no new repos.

## Second cycle, 22 Dec (afternoon) — what changed

**The photo path was searching one store.** `priceRangeRaw` decided whether to ask the beauty
stores by running `catKeyFor(typeAr)`, which only matches an exact `CATEGORY_AR` label. The photo
path passes the vision model's free-text product type ("مستحضرة غسول للأطفال", "مستحضرات التجميل"),
so the key came back empty and **every beauty store was skipped** — a photo was priced from Amazon
and Noon only. Fixed by passing the caller's `category_key` into `priceRange`/`priceRangeRaw` as
`catKeyHint`; cache prefix bumped `v102` → `v103`. Measured on the three test photos:

| photo | before | after | typed query + category |
|---|---|---|---|
| Cetaphil | 10 offers / 1 store | 24 / 4 | 25 / 4 |
| The Ordinary | 38 / 3 | 120 / 25 | 110 / 24 |
| Pantene (Arabic label) | 49 / 2 | 108 / 3 | 160 / 11 |

Cetaphil and Pantene still stop short of the typed numbers because `relevant()` matches the Latin
brand token against Arabic titles, and only the brands in `BRAND_ALIASES` bridge that. That is the
next price-quality lever, not OCR.

**Label OCR: measured, not shipped.** Ran tesseract.js (eng) on the same three photos and compared
its text with the vision model's `brand_guess` as a price query:
- Cetaphil: vision says "Cetaphil" (high). OCR at the page's 768px cap returns nothing useful
  ("Tear Free", "18 FLOZ"); at full 1500px it does read "Cetaphil" (conf 77), and the longest
  confident line is "Baby's Sensitive Skin" — a worse query than the brand.
- The Ordinary: vision "The Ordinary" (high); OCR gives "Ordinary." (97 at 768px, 63 at full size).
- Pantene: the label is Arabic; tesseract with `eng` reads nothing at either size. Vision reads
  "Pantene" + "PRO-V" high.
The page downscales every photo to 768px before OCR, which is where the Cetaphil label dies; full
resolution plus `ara` traineddata would be needed for Egyptian packaging. Nothing was wired.
مرايا does load tesseract (the `<script src>` is there) and carries the ميزان OCR code; its only
use today is skipping the vision call when a model-number pattern is found — electronics logic the
cosmetics page does not need.

**Latency, measured today (cold).** Price lookups: «شامبو للشعر» 7.4s (37 stores, 421 offers),
«Cetaphil»+skincare 11.3s (4), «The Ordinary»+skincare 10.1s (24), «Pantene»+haircare 4.3s (11).
All under 12s. **The photo path is not**: /analyze cold took 16.6s, 19.8s and 25.6s, because the
vision call (6–15s) sits on top of the 9.5s store budget. No page copy states 12s — the meta line
prints the measured seconds — but the handoff promise does not hold for a photo.

**Vision providers.** Live: cloudflare, cohere, openrouter. Not configured: groq, mistral, gemini
(no keys in the function's secrets). Adding them needs new accounts, which the standing rules
forbid; Google AI Studio and Mistral already failed at phone/bot checks in the previous cycle.
`/status` reports `CLOUDFLARE_DAILY` = 260/day in the deployed env, while the brief's documented
free ceiling is 30/day — settle that before relying on the quota.

**The wait, made honest (page change, same cycle).** مرايا's loading card used to cycle four
invented lines on a 2.6s timer. It now shows only stages that have actually started — preparing the
photo, reading the label, the request is out — with the real elapsed seconds under them
(`#stepClock`). The model call and the store search happen inside one request, so they are named
together rather than faked as two. Splitting `/analyze` into a vision-only call plus a `/lookup`
would make the store stage a real boundary, and it is the follow-up if the wait still feels long.
ميزان's photo path carries the same strip (same stages, same counter) — ported the same
afternoon, because ميزان is the camera Ahmed actually opens.

**Cloudflare's real daily ceiling (read from the account, 22 Dec 14:00).** Workers AI → Usage shows
"Neurons used today: 189.99/10k": the free allowance is **10,000 neurons/day**, not a request count.
Today's five analyses cost ~38 neurons each, so the practical ceiling is ~260 analyses/day; at
yesterday's 48.47 it is ~206. The deployed `CLOUDFLARE_DAILY=260` therefore sits at the very edge of
the allowance — 200 leaves headroom. Fallbacks that have keys: cohere 30/day, openrouter 50/day.

**Latency, 22 Dec evening — the number to watch.** Cold «شامبو» measured **11,174ms inside the
function and 12,769ms on the clock**; the gap is the TLS handshake on the first call of a batch, which
a real user pays once and never again. 649 offers from 40 stores, no slow store, nothing partial. Two
other fresh queries that hour: «حمام كريم للشعر» 9,242ms, «تونيك للشعر» 9,523ms. Decision taken: do
not cut store coverage to hit a number — 649 offers from 40 stores is the product.

The price cache was already there (4h TTL, `v103:price:` prefix); its key now normalises the query
(trim, collapse spaces, drop tatweel and harakat) so two spellings of the same search share one row:
«شامبو» then «شامبو   » answered in 268ms from the same entry. Repeat searches are sub-second.

**Progressive results — the plan for when the heaviest query passes 15s on a warm call.** Do not build
it before then. When it does: return the stores that have answered by a short deadline and stream or
poll the rest in, so the page paints a range early and fills it, instead of holding the whole payload
until the slowest store lands. Never buy the seconds by dropping stores.
