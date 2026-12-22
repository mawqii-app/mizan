# مرايا — source coverage queue (handoff)

Updated: 2026-12-21, end of the per-site run. Next run picks up from here.

## Live today (backend `mizan`, cache prefix v94)

Read through: Shopify suggest.json with products.json fallback (most), Shopify products.json (gbeauty, catalogues),
WooCommerce Store API (gardenia, 10.8, draser, onepharmacyeg, af-pharmacy),
Magento GraphQL (almasrypharmacy), SuperCommerce API (tarshooby),
GTM tile JSON (faces), Meilisearch (chefaa), Awfar API (الخبيري), plus Amazon/Noon.

Stores live: نون، أمازون مصر، شيفاء، جاردينيا، صيدليات الخبيري، 10.8، إيفا شوب، ديورا،
كوزمو إيجيبت، كوريان بلوم، كوريان جلو، ميولورا، سكين بوب، يور دكتور، بلوم فارماسي،
فيري آند لولا، ريفكت بيوتي، ملاك، فلميرا، صيدليات نور (الإسكندرية)، أنور، عمران، بونبوني،
مرحبا، جلو كوزمتكس، فيل 22، الطرشوبي، صيدلية المصري، د. آسر، صيدلية وان، د. أحمد فتحي،
مقام كوزمتكس، XOXO بيوتي، جي بيوتي، وجوه، د. إبرام، الدواء المصري، المحلاوي ستورز، FAST.

Shopify ordering (v95): suggest first, then products.json for the same store when suggest
returns nothing. gbeauty.shop only ever answers through the fallback (suggest 417).

Last measured: «شامبو» 418 kept / 478, 130–360 جنيه, 8.8s, 32 stores. «كريم» 306 / 523,
81–444, 4.8s, 33 stores. Nothing slow; جوميا unreachable.

## Dropped (do not retry without a reason)

| site | why |
|---|---|
| elsenary.com (السناري، السويس) | 403 on home page and Store API, twice tonight — blocked from here |
| amstoree.com (AM Store) | 417 from every Shopify endpoint, twice; retry once on a later day |
| amora-skin.com (Amora Skin) | 417 twice; retry once on a later day |
| luviracosmetics.com (Luvira) | suggest 417 |
| cosmostoreegypt.com (Cosmo Store) | Store API 403 |
| hurghada-pharmacy.com | prices in USD — excluded by the currency guard, never converted |
| dawa-plus.com | prices are basket-level delivery fees, not product prices (parent ruled it out) |
| misr-online.com, seif-online.com | Cloudflare 403 to server-side fetch; browser route only, too slow for the live path |
| mouradpharmacy.com | 403 to a browser user-agent |
| dawaaegypt.com, lotusonline.com, almasrypharmacy HTML | no machine-readable product list (almasry solved via GraphQL instead) |

## Queued — cheap readers (Shopify / WooCommerce), do these first

| site | platform | verify against |
|---|---|---|
| amstoree.com | Shopify (fallback covers it) | its own suggest/products.json for «شامبو» (currently 417) |
| amora-skin.com | Shopify products.json | Mary&May Glutathione Eye Cream 799 |
| store.cittamart.com | WooCommerce Store API | homepage sample 130.99 EGP, then a product page |
| rootsegypt.shop | Shopify? (suggest empty) — check products.json first | sweet almond oil 50ml 220 |
| drhanan-pharmacy.com | HTML today, but check /wp-json/wc/store first | Capixy hair-loss ampoules 70ml 995 |
| seenegy.net | HTML (category pages) | Pantene anti-hairfall 600ml 230 → 199 |

## Queued — one HTML parser each (verify the stated page + price before shipping)

| site | city | verify against |
|---|---|---|
| faces.eg | done | — |
| mtalaatpharmacy.com | city unknown, do not label | Listerine 500ml 210 (homepage returned 0 products before, so verify hard) |
| queenofbeautystores.com | سموحة | KISS acrylic nails 495 → 421 |
| jijis.beauty | — | any product page with a visible price |
| shanawrana.store | — | Essence kohl 175 |
| elsondosperfumes.com | طنطا | مسك 07 at 6,200 |
| drazizaadel.com | المنصورة الجديدة | strongville hair cream 120g 185 |
| hodhodpharmacy.com | الزقازيق | See-Lit SPF50+ 420 |
| elshamypharmacies.com | شبين الكوم | Bobana argan serum 190 |
| elshatoury.com/shop | الإسماعيلية | Doliprane 1000mg 20t 60 |
| alomran-ph.com | السويس | Cordo aspirin 70 |
| dokanelbanat.com | أسيوط | deodorant 210 |
| faredastore.com | أسيوط | discount store, prices 10–40 EGP |
| healthcarepharmacyhurghada.com | الغردقة | 1,580 → 1,149 |
| egapteka.com | شرم الشيخ (confirmed) | GNC product at 50 |
| drsamerpharmacy.com | شرم الشيخ | Forsils 24t 185 |
| raoufpharmacy.com | شرم الشيخ | any product page, prices visible |
| neforia.net/shop | مدينة نصر | any product page |
| cutecosma.store | التجمع الخامس | any product page |
| cozmixeg.com | — | any product page |
| colorsbeauty.com | — | any product page |
| sonata-eg.com | — | any product page |
| eloqelicosmetics.com | — | any product page |
| yasso.store | — | any product page |
| ajunstore.com | ٦ أكتوبر | sample 385 EGP |

## Held by the parent (do not add until answered)

| site | why |
|---|---|
| waffarlk.com (وفرلك) | sells wholesale, not retail; parent is asking Ahmed whether to label it «جملة» or drop it |


## Added 22 Dec (morning cycle) — verified live in the deployed function

| source | governorate | reader | sample seen | live contribution (measured) |
|---|---|---|---|---|
| فارما وان كوزماتيكس (pharma1cosmetic.com) | سوهاج | its own JSON API `/api/products?search=` (prices plain numbers in EGP; the Arabic-Indic digits are only in the rendered HTML) | نواه شامبو 450 → 405 | 132 offers on «شامبو», 130–246; falls back to the Arabic type word when a Latin brand query returns nothing |
| حلزونة بورسعيد (7lzone.com) | بورسعيد | WooCommerce Store API, EGP, currency_minor_unit 0 | شامبو OGX 220 | 2 offers on «OGX», both 220 |
| ديفا بيوتي (divabeautys.com) | — | WooCommerce Store API, English query only (Arabic returns []) | Cantu Kids shampoo 365 | 15 offers on «شامبو» 223–383; 7 on «Cantu» |
| لولا بيوتي (eg.lolabeauty.com) | — | Shopify suggest, English query | Olaplex N4 250ml 2,845 | 10 offers on «شامبو» 1,713–2,958 |
| متجر الهوانم (hawanem.store) | — | — | — | **dropped for now: no DNS record.** The domain does not resolve from the shell or the browser (`browser_nav_host_not_found`), so no page could be read and no parser written. Only the fetch proxy resolved it. Re-check before wiring. |

10.8 (10point8.com) now queried in English only: Arabic search returns `[]`, English returns EGP prices (measured both).

Dark since 21 Dec, left wired, re-checked 22 Dec 08:01: السناري (elsenary.com) 403, وفرلك (waffarlk.com) 403 on the homepage. Both still failing; nothing removed.

Latency after the batch: fresh queries «Pantene» 5.4s, «سيروم هالو» 5.4s (budget 9.5s for stores, 12s published).


## Added 22 Dec (midday cycle) — Kafr El-Sheikh, Beni Suef

| source | governorate | reader | verified sample | measured contribution |
|---|---|---|---|---|
| بروكير PROCARE (procare-eg.com) | كفر الشيخ | WooCommerce Store API, EGP, currency_minor_unit 0, Arabic queries only | شامبو سويت مود ضد القشرة 250 | 3 offers on «شامبو», 265–290 |
| عطارة الصفوة (safwastore-eg.com) | بني سويف | WooCommerce Store API, EGP, minor 0 | شامبو أون آند أون لافندر 100مل 54 / 250مل 108؛ آشري شيا 330جم 248 | 4 offers on «شامبو» 95–254; 1 on «شامبو للشعر» (248) |
| بيور كوزمو (purecosmo.shop) | كفر الشيخ | static site: the whole catalogue is embedded in /search as a JS array with price and old_price; product pages are product-<slug>.html | fine skin cream 250 (old 330) | 1 offer on «شامبو للشعر» (280). Catalogue is 9 products. The Hany Baby sample you gave is NOT on the site: product-hany-baby.html is 404 and no such item in the catalogue. |
| نيتشر بيوتي (naturebeautyeg.com) | بني سويف | Shopify products.json (its suggest endpoint answers 417 unsupported locale); currency EGP confirmed from its own cart.js | argan/oil catalogue | wired, but afterRelevant 0 on «شامبو» and «شامبو للشعر» — it is an oils and hair-care catalogue, so it contributes almost nothing to the usual queries |

**رشيد أونلاين (rashidonline.com), رشيد البحيرة — NOT wired.** It is a Vite single-page app; every product URL returns the same 5KB shell, so there is no product page with a price in its HTML to read. Its data lives in Firebase Firestore, and the app's public config (project rashid-online-2025) does let the `products` collection be listed without auth — but those documents carry a `storeId`, i.e. the collection is a shared multi-store platform, so a price found there cannot be attributed to رشيد أونلاين without first proving which documents are theirs. Left out on purpose; it can be revisited if the parent wants a Firestore reader built and the store ownership proven.

Latency after this batch: fresh queries «سيروم فيتامين سي» 5.2s, «بلسم كيراتين» 5.5s, «شامبو للشعر» 4.9s. One cold query right after the deploy («شامبو», 644 offers, 40 stores) measured 12.2s, i.e. just over the 12s promise; the same class re-measured at 4.9s. Watching it.


## Aswan — صيدلية د. محمد حكيم (hakimpharmacy.great-site.net): blocked, not wired

The shop is real and the browser sees it: page 1 alone lists 12 products with EGP prices (Atoderm Intensive Baume 1.500,00 / Photoderm MAX Fluide SPF100 1.370,00 / Pigmentbio C-Concentrate 2.000,00). Two things stop it:

1. **The host serves a JS anti-bot challenge.** A plain request (what the function makes) gets an 860-byte `aes.js` challenge page instead of the shop; the browser passes it because it runs the JS. Defeating that challenge is exactly what the standing rule forbids, so I stopped there. This source cannot be read from the backend as things stand.
2. **Its prices are in European format** — «1.500,00 EGP» means 1,500.00, and «4.100,00» means 4,100. A reader for it must parse comma-as-decimal, dot-as-thousands, or it will be wrong by a factor of 1,000.

## Price sanity is one-sided (found while checking the above)

`priceSanity` in the backend only flags a price **far below** the baseline (`price < baseline * 0.55`). There is no upper-side check at all, so an absurd-high listing like Sébium Sensitive at 6,300 EGP would be displayed and would drag the range up. Proposed narrow guard (not implemented, needs a decision): drop an offer only when it is above 6× the median of that same store's own offers for the same query, and only when that store returned at least 4 offers — that catches a data-entry error inside one shop without touching genuine price tiers across shops.


## Upper price guard — built, measured, reverted the same hour (22 Dec)

Rule tried: drop an offer above 6× the median of that same shop's offers for the query, when the shop returned at least 4 offers. Measured on «شامبو»:
- dropped فيل 22 — L'Oreal Serie Expert Scalp Advanced 300ml at 1,397 (6.6× that shop's median of 213)
- dropped فيل 22 — Kerastase Chronologiste Bain Regenerant at 2,760 (13×)
- dropped صيدليات أنور — Lakmé Bio Argan set at 3,000 (12.2×)
All three look like genuine premium products, not typos. And the case that motivated the rule (Sébium Sensitive 6,300 beside 1,100–1,200 in the same shop) is only 5.3×, so the rule would not have caught it anyway.
Conclusion: a shop-level median cannot tell a premium brand from a data-entry error in a beauty catalogue where Kerastase and a 130 EGP shampoo share one shelf. Reverted; a brand-level comparison is the real fix and needs its own design. After the revert, «شامبو» returns 599 offers (was 580 with the guard), فيل 22 back to 10 offers (142–981).

## Luxor — نودي ستور (nodystors.com): blocked by DNS

No DNS record for nodystors.com from the shell or from the browser (`browser_nav_host_not_found`); only the fetch proxy resolved it and it read a normal Woo shop page. Wired as a WooCommerce store so the live payload decides, and it answered nothing on «شامبو», «كريم» or «سيروم» — no entry in store_debug at all, which is a fetch that never started. Same class of problem as hawanem.store: the domain does not resolve on the networks we actually run on. Leave it wired (a failed DNS lookup costs nothing) and re-check later.

## Minya — وفّرلي (axiosm.com): blocked, not wired

`/products.json` returns an HTML challenge page and `/collections/all` answers 403 to a plain request; the fetch proxy gets CRAWL_HTTP_403 as well. It is Cloudflare bot protection, the same wall as the Aswan shop, so it is not wired and Minya stays uncovered.

## Rules that must hold for every new source

1. Add only after a real product name and a real EGP price come back at build time, and after
   the same product at the same price is seen on a page I read. Otherwise drop it and say so.
2. Never convert. Read the store's declared currency; drop anything that is not EGP.
3. Keep the 12s total budget. A slow source drops out of that query rather than delaying the page.
4. Ship per site or per small batch, deploy, verify live, then report per-source numbers.

## Known follow-ups

- Faces: English-titled catalogue means Arabic queries match few tiles. Current behaviour fetches
  the English page only when the Arabic page is thin (<8 tiles). A better fix is a per-store Latin
  query chosen when the Arabic result set matches poorly.
- Governorate data: every store in `by_store` carries `gov`; local shops need real values rather
  than the current «كل مصر» default when their site states a delivery area.
- **Known improvement, not scheduled:** compare an offer to other offers of the *same brand* in
  the same shop, instead of to the shop's whole median. That is the only rule that could catch a
  data-entry error without deleting a premium product; the shop-level version was built and
  reverted on 22 Dec (see the section above for the numbers).
- Latency: the cold «شامبو» query is the closest to the 12s promise (12.2s at 11:21, 11.7s at
  11:32, 599 offers / 40 stores). Flag any query a person would actually type that crosses 12s.
- Damietta directory block has three pharmacies; الطرشوبي's own numbers are unverified, only its
  hotline 19121 is confirmed from its site.

## Phone numbers on the page — source for each (checked 22 Dec 2026)

Only three numbers appear anywhere on the page, all from the backend `DAMIETTA_DIRECTORY`. Each was
read on that pharmacy's own domain, not on a directory that scraped it.

| entry | number | where it was read | how it appears there |
|---|---|---|---|
| صيدلية د. أحمد كسبة — دمياط الجديدة | 01282999959 | https://www.ahmedkessbapharmacy.com/ (title: «صيدلية د. أحمد كسبة \| توصيل أدوية مجاني في دمياط الجديدة») | WhatsApp/tel links `wa.me/201282999959` in the page's own contact CTAs; 10 occurrences in the page |
| صيدليات نور — دمياط الجديدة | 01021235484 | https://nour-pharmacies.com/ (title: «صيدليات نور \| صيدلية في دمياط الجديدة») | 4 order-WhatsApp links `wa.me/201021235484` plus the site's own JSON-LD `contactPoint` (+201021235484, customer service); landline 0572062893 also on the page |
| صيدلية زمزم — دمياط | 01228464162 | https://zamzampharmacy1991.com/ (title: «صيدلية زمزم بدمياط \| خدمة من القلب») | visible topbar «للتوصيل والاستفسار: 01228464162» as a `tel:` link; landline 0572335122 on the same page |

Trap worth remembering: «صيدلية النور» (singular) at dalildamietta.com is a different listing with a
different number (0100890123). It was not merged into «صيدليات نور» and must not be.

Rule for any number added later: same test. Read it on the pharmacy's own site (or its own Google
listing or its own Facebook page), note the URL and how it appears, and prefer a number that is
visible to a visitor. A name with no number is fine; a wrong number is not.
