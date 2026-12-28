// NOTE (committed copy): three secret values that normally live in this file as
// fallbacks are redacted here as *_REDACTED placeholders: SNAPSHOT_TOKEN,
// REPORTS_TOKEN and ADMIN_CODE. The deployed function carries the real values.
// Before deploying this file from the repo, restore them from the Supabase
// dashboard (Edge Functions -> mizan -> Secrets) or set them as env secrets.
// CHEFAA_MS_KEY (a Chefaa storefront token) is redacted here as well.
//
// nazra — Supabase Edge Function
// Vision analysis of a product photo + live Egypt price range.
// Provider keys live only in the function's secrets (server env), never in the page.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

const SUPA_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

type Provider = {
  id: string;
  label: string;
  url: string;
  model: string;
  models?: string[];
  key: string | undefined;
  daily: number; // documented free-tier requests/day for this model
  style: "openai" | "gemini" | "cohere";
};

const PROVIDERS: Provider[] = [
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI",
    url: `https://api.cloudflare.com/client/v4/accounts/${Deno.env.get("CLOUDFLARE_ACCOUNT_ID") ?? ""}/ai/v1/chat/completions`,
    model: Deno.env.get("CLOUDFLARE_MODEL") ?? "@cf/meta/llama-3.2-11b-vision-instruct",
    models: (Deno.env.get("CLOUDFLARE_MODELS") ?? "@cf/meta/llama-3.2-11b-vision-instruct,@cf/llava-hf/llava-1.5-7b-hf")
      .split(",").map((x) => x.trim()).filter(Boolean),
    key: Deno.env.get("CLOUDFLARE_API_TOKEN"),
    daily: Number(Deno.env.get("CLOUDFLARE_DAILY") ?? 30),
    style: "openai",
  },
  {
    id: "cohere",
    label: "Cohere",
    url: "https://api.cohere.com/v2/chat",
    model: Deno.env.get("COHERE_MODEL") ?? "command-a-vision-07-2025",
    key: Deno.env.get("COHERE_API_KEY"),
    daily: Number(Deno.env.get("COHERE_DAILY") ?? 30),
    style: "cohere",
  },
  {
    id: "groq",
    label: "Groq",
    url: "https://api.groq.com/openai/v1/chat/completions",
    model: Deno.env.get("GROQ_MODEL") ?? "meta-llama/llama-4-scout-17b-16e-instruct",
    key: Deno.env.get("GROQ_API_KEY"),
    daily: Number(Deno.env.get("GROQ_DAILY") ?? 1000),
    style: "openai",
  },
  {
    id: "mistral",
    label: "Mistral",
    url: "https://api.mistral.ai/v1/chat/completions",
    model: Deno.env.get("MISTRAL_MODEL") ?? "pixtral-12b-2409",
    key: Deno.env.get("MISTRAL_API_KEY"),
    daily: Number(Deno.env.get("MISTRAL_DAILY") ?? 500),
    style: "openai",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    url: "https://openrouter.ai/api/v1/chat/completions",
    model: Deno.env.get("OPENROUTER_MODEL") ?? "google/gemma-4-31b-it:free",
    models: (Deno.env.get("OPENROUTER_MODELS") ??
      "google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free,nvidia/nemotron-3.5-super-vl:free,nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free")
      .split(",").map((x) => x.trim()).filter(Boolean),
    key: Deno.env.get("OPENROUTER_API_KEY"),
    daily: Number(Deno.env.get("OPENROUTER_DAILY") ?? 50),
    style: "openai",
  },
  {
    id: "gemini",
    label: "Google AI Studio",
    url: "https://generativelanguage.googleapis.com/v1beta/models",
    model: Deno.env.get("GEMINI_MODEL") ?? "gemini-2.5-flash",
    key: Deno.env.get("GEMINI_API_KEY"),
    daily: Number(Deno.env.get("GEMINI_DAILY") ?? 250),
    style: "gemini",
  },
];

const UA_MOBILE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const UA_DESK =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

let lastUsage: { prompt: number | null; completion: number | null; neurons: number | null } = { prompt: null, completion: null, neurons: null };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const today = () => new Date().toISOString().slice(0, 10);

// ---------- quota bookkeeping (Postgres via REST) ----------

async function sb(path: string, init: RequestInit = {}) {
  return await fetch(`${SUPA_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

async function usedToday(providerId: string): Promise<number> {
  try {
    const r = await sb(`nazra_quota?provider=eq.${providerId}&day=eq.${today()}&select=used`);
    if (!r.ok) return 0;
    const rows = await r.json();
    return rows?.[0]?.used ?? 0;
  } catch {
    return 0;
  }
}

async function bump(providerId: string): Promise<void> {
  try {
    await sb("rpc/nazra_bump", {
      method: "POST",
      body: JSON.stringify({ p_provider: providerId }),
    });
  } catch {
    /* quota bookkeeping must never break a request */
  }
}

async function ipAllowed(ip: string, cap: number): Promise<boolean> {
  if (!ip) return true;
  try {
    const r = await sb("rpc/nazra_ip_bump", { method: "POST", body: JSON.stringify({ p_ip: ip, p_cap: cap }) });
    if (!r.ok) return true;
    const n = await r.json();
    return typeof n === "number" ? n <= cap : true;
  } catch {
    return true;
  }
}

// ---------- per-device daily limit (the link is shared with friends) ----------

const DEVICE_DAILY = Number(Deno.env.get("DEVICE_DAILY") ?? 20);
const RESET_AR = "خلصت حصة النهارده، ترجع بكرة الساعة 12 بالليل";

async function deviceUsage(device: string): Promise<number> {
  try {
    const r = await sb(`nazra_device?device=eq.${encodeURIComponent(device)}&day=eq.${today()}&select=used`);
    if (!r.ok) return 0;
    const rows = await r.json();
    return rows?.[0]?.used ?? 0;
  } catch {
    return 0;
  }
}

async function deviceBump(device: string): Promise<void> {
  try {
    const used = await deviceUsage(device);
    await sb("nazra_device?on_conflict=device,day", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ device, day: today(), used: used + 1 }]),
    });
  } catch {
    /* metering must never break a request */
  }
}

async function devicePoolToday(): Promise<{ devices: number; analyses: number }> {
  try {
    const r = await sb(`nazra_device?day=eq.${today()}&select=used`);
    if (!r.ok) return { devices: 0, analyses: 0 };
    const rows = await r.json();
    return { devices: rows.length, analyses: rows.reduce((sum: number, x: any) => sum + (x.used ?? 0), 0) };
  } catch {
    return { devices: 0, analyses: 0 };
  }
}

// ---------- cache (a repeat photo or a repeat price query costs no quota) ----------

const CACHE_TTL_MS = 30 * 24 * 3600 * 1000; // full analysis, per photo
const PRICE_TTL_MS = 4 * 3600 * 1000; // price search, per brand+model

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function cacheGet<T>(key: string, ttlMs: number): Promise<T | null> {
  try {
    const since = new Date(Date.now() - ttlMs).toISOString();
    const r = await sb(
      `nazra_cache?key=eq.${encodeURIComponent(key)}&created_at=gte.${encodeURIComponent(since)}&select=body`,
    );
    if (!r.ok) return null;
    const rows = await r.json();
    return (rows?.[0]?.body as T) ?? null;
  } catch {
    return null;
  }
}

async function cachePut(key: string, body: unknown): Promise<void> {
  try {
    await sb("nazra_cache?on_conflict=key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify([{ key, body, created_at: new Date().toISOString() }]),
    });
  } catch {
    /* the cache must never break a request */
  }
}

// ---------- vision ----------

const SYSTEM_PROMPT = `حلّل صورة منتج واحد. رجّع JSON فقط، بدون شرح، وبالقيم دي بالظبط:
{"product_type_ar":"نوع المنتج بالعربي","category_key":"قيمة واحدة بس من القايمة دي: watch, phone, headphones, shoes, bag, perfume, laptop, tablet, appliance, clothes, skincare, haircare, makeup, personalcare, other","brand_guess":"البراند بالإنجليزي أو null","brand_confidence":"high|medium|low","model_guess":"الموديل أو null","model_confidence":"high|medium|low|none","search_query":"استعلام بحث إنجليزي قصير للسعر","visible_signs":[{"sign":"علامة ظاهرة","why":"ليه تهم","severity":"high|medium|low"}],"extra_checks":["فحص إضافي"],"summary_ar":"سطر واحد"}
قواعد: category_key لازم تكون قيمة واحدة من القايمة بالحرف، مش أكتر من واحدة ومش القايمة كلها. ممنوع أي حكم على الأصالة. لو حاجة مش باينة خليها null أو []. أقصى 3 عناصر في المصفوفات. كل نص أقل من 50 حرف.
model_confidence = high بس لو رقم الموديل مكتوب بوضوح ومقروء في الصورة. لو خمّنت الموديل من الشكل خليها low، ولو مش عارف الموديل خليها none و model_guess = null.`;

type VisionOut = {
  product_type_ar?: string;
  category_key?: string;
  brand_guess?: string | null;
  brand_confidence?: string;
  model_guess?: string | null;
  model_confidence?: string;
  search_query?: string;
  visible_signs?: { sign: string; why: string; severity: string }[];
  extra_checks?: string[];
  summary_ar?: string;
};

async function callProvider(p: Provider, model: string, imageDataUrl: string, note: string) {
  const userText = note
    ? `حلّل المنتج في الصورة. ملاحظة من المستخدم: ${note}`
    : "حلّل المنتج في الصورة.";

  if (p.style === "gemini") {
    const url = `${p.url}/${model}:generateContent?key=${p.key}`;
    const r = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [
          {
            role: "user",
            parts: [
              { text: userText },
              { inline_data: { mime_type: "image/jpeg", data: imageDataUrl.split(",")[1] } },
            ],
          },
        ],
        generationConfig: { temperature: 0.2, responseMimeType: "application/json" },
      }),
      signal: sig(45000),
    });
    if (!r.ok) throw new Error(`gemini ${r.status}`);
    const j = await r.json();
    const text = j?.candidates?.[0]?.content?.parts?.map((x: any) => x.text).join("") ?? "";
    return text;
  }

  if (p.style === "cohere") {
    const r = await fetch(p.url, {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${p.key}` },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 450,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          },
        ],
      }),
      signal: sig(60000),
    });
    if (!r.ok) {
      const body = await r.text();
      throw new Error(`cohere ${r.status} ${body.slice(0, 180)}`);
    }
    const j = await r.json();
    lastUsage = { prompt: null, completion: null, neurons: null };
    return (j?.message?.content ?? []).map((x: any) => x.text ?? "").join("");
  }

  const r = await fetch(p.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${p.key}`,
      ...(p.id === "openrouter" ? { "HTTP-Referer": "https://mawqii-app.github.io/nazra/", "X-Title": "nazra" } : {}),
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 450,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: userText },
            { type: "image_url", image_url: { url: imageDataUrl } },
          ],
        },
      ],
    }),
    signal: sig(45000),
  });
  if (!r.ok) {
    const body = await r.text();
    throw new Error(`${p.id} ${r.status} ${body.slice(0, 180)}`);
  }
  const j = await r.json();
  const usage = j?.usage ?? {};
  lastUsage = { prompt: usage.prompt_tokens ?? null, completion: usage.completion_tokens ?? null, neurons: usage.neurons ?? null };
  return j?.choices?.[0]?.message?.content ?? "";
}

function parseJsonLoose(text: string): VisionOut | null {
  if (!text) return null;
  const cleaned = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const s = cleaned.indexOf("{");
    const e = cleaned.lastIndexOf("}");
    if (s >= 0 && e > s) {
      try {
        return JSON.parse(cleaned.slice(s, e + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

const CATEGORY_AR: Record<string, string> = {
  watch: "ساعة يد",
  phone: "موبايل",
  headphones: "سماعة",
  shoes: "جزمة",
  bag: "شنطة",
  perfume: "عطر",
  laptop: "لابتوب",
  tablet: "تابلت",
  appliance: "جهاز منزلي",
  clothes: "هدوم",
  skincare: "عناية بالبشرة",
  haircare: "عناية بالشعر",
  makeup: "مكياج",
  personalcare: "عناية شخصية",
  other: "منتج",
};

// English word per category, used for brand-level price searches.
const CATEGORY_EN: Record<string, string> = {
  watch: "watch",
  phone: "smartphone",
  headphones: "headphones",
  shoes: "shoes",
  bag: "bag",
  perfume: "perfume",
  laptop: "laptop",
  tablet: "tablet",
  appliance: "appliance",
  skincare: "skincare",
  haircare: "shampoo",
  makeup: "makeup",
  personalcare: "body wash",
  clothes: "clothes",
  other: "",
};

// Pharmacies Ahmed can walk to, in his own governorate. None of them publishes
// prices online, so they are shown as a plain directory and never enter a range.
const DAMIETTA_DIRECTORY: { name: string; area: string; phone: string | null }[] = [
  { name: "صيدلية د. أحمد كسبة", area: "دمياط الجديدة", phone: "01282999959" },
  { name: "صيدليات نور", area: "دمياط الجديدة", phone: "01021235484" },
  { name: "صيدلية زمزم", area: "دمياط", phone: "01228464162" },
  // Ahmed named this one himself. Its own Telegram channel (@mostafakamal7778)
  // publishes product photos and asks buyers to request prices privately: 455
  // posts read, 5 with a number in the text. So it never enters a price range.
  // The number is the one the channel itself prints for orders.
  { name: "حمودة سنتر", area: "٤ ش طلعت حرب — داخل مول التطبيقيين، الدور الأول، دمياط", phone: "01153185388" },
];
const DAMIETTA_DIRECTORY_LABEL = "صيدليات ومحلات في دمياط — دليل بس، من غير أسعار";

const BRAND_LEVEL_NOTE = "النطاق ده على مستوى البراند، الموديل مش متأكد منه";

const ALLOWED_CATS = new Set(Object.keys(CATEGORY_AR));

// What the label says, mapped to our categories. The vision model reads Arabic
// packaging well but does not reliably pick one key, so its answer is validated
// here and re-derived from the words it did read when it is not a real key.
const CAT_WORDS: [RegExp, string][] = [
  [/شامبو|بلسم|حمام كريم|زيت شعر|hair ?mask|shampoo|conditioner/i, "haircare"],
  [/سيروم|كريم|لوشن|غسول|تونر|ماسك|مرطب|واقي شمس|بشرة|serum|cream|lotion|cleanser|toner|moistur|sunscreen|spf/i, "skincare"],
  [/ميك ?أب|مكياج|أحمر شفاه|احمر شفاه|ماسكرا|كحل|ايشادو|بلاشر|makeup|mascara|lipstick|eyeliner|foundation|blush/i, "makeup"],
  [/عطر|برفان|برفيوم|perfume|parfum|fragrance|eau de/i, "perfume"],
  [/مزيل عرق|معجون|فرشاة اسنان|صابون|شاور|غسول جسم|deodorant|toothpaste|soap|body ?wash|shower/i, "personalcare"],
  [/ساعة|watch|wristwatch/i, "watch"],
  [/موبايل|هاتف|phone|smartphone/i, "phone"],
  [/سماعة|سماعات|headphone|earbud|earphone|headset/i, "headphones"],
  [/جزمة|حذاء|shoe|sneaker|boot/i, "shoes"],
  [/شنطة|حقيبة|bag|backpack|handbag/i, "bag"],
  [/لابتوب|laptop|notebook/i, "laptop"],
  [/تابلت|tablet|ipad/i, "tablet"],
  [/غسالة|ثلاجة|بوتاجاز|مروحة|تكييف|مكنسة|خلاط|appliance|washing|fridge|oven|blender|vacuum/i, "appliance"],
  [/قميص|تيشيرت|فستان|بنطلون|جاكيت|shirt|t-shirt|dress|trouser|jacket/i, "clothes"],
];

function normaliseCategory(parsed: Record<string, unknown>): string {
  const raw = String(parsed?.category_key ?? "").trim().toLowerCase();
  if (ALLOWED_CATS.has(raw)) return raw;
  const signs = Array.isArray(parsed?.visible_signs)
    ? (parsed!.visible_signs as Record<string, unknown>[]).map((x) => String(x?.sign ?? "")).join(" ")
    : "";
  const hay = [parsed?.product_type_ar, parsed?.search_query, parsed?.summary_ar, signs, parsed?.model_guess]
    .filter(Boolean)
    .join(" ");
  for (const [re, key] of CAT_WORDS) if (re.test(hay)) return key;
  return "other";
}

async function analyse(imageDataUrl: string, note: string) {
  const errors: string[] = [];
  for (const p of PROVIDERS) {
    if (!p.key) continue;
    const used = await usedToday(p.id);
    if (used >= p.daily) {
      errors.push(`${p.id}: quota exhausted`);
      continue;
    }
    const models = p.models?.length ? p.models : [p.model];
    for (const model of models) {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const raw = await callProvider(p, model, imageDataUrl, note);
          const parsed = parseJsonLoose(raw);
          if (!parsed || !parsed.product_type_ar) {
            errors.push(`${p.id}/${model}: unparsable answer`);
            break;
          }
          const rawCat = String(parsed.category_key ?? "").trim().toLowerCase();
          if (!ALLOWED_CATS.has(rawCat) && attempt === 1) {
            // A key list or a made-up category is not an answer: ask once more,
            // then fall back to the words the model did read.
            errors.push(`${p.id}/${model}: category not a key, retrying`);
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          parsed.category_key = normaliseCategory(parsed as Record<string, unknown>);
          if (!parsed.product_type_ar || String(parsed.product_type_ar).includes("|")) {
            parsed.product_type_ar = CATEGORY_AR[parsed.category_key] ?? "منتج";
          }
          await bump(p.id);
          return { parsed, provider: `${p.id}:${model}`, errors };
        } catch (e) {
          const msg = (e as Error).message;
          errors.push(`${p.id}/${model} try${attempt}: ${msg.slice(0, 100)}`);
          if (/\b(429|503|500|502|504)\b/.test(msg) && attempt < 2) {
            await new Promise((r) => setTimeout(r, 2500));
            continue;
          }
          break;
        }
      }
    }
  }
  return { parsed: null, provider: null, errors };
}

// ---------- price search ----------

type SellerType = "first_party" | "marketplace" | "unknown";
type Offer = {
  store: string;
  title: string;
  price: number;
  // A bundle's sticker price is not what one unit costs. was_price is the
  // pre-discount price the store itself shows; unit_price is the effective
  // price of one unit after the bundle is divided out.
  // Set when the price came from a daily snapshot rather than a live fetch.
  updated_at?: string | null;
  was_price?: number | null;
  bundle_qty?: number;
  unit_price?: number;
  url: string;
  stock?: boolean;
  seller?: string | null;
  seller_type?: SellerType;
  seller_rating?: number | null;
  seller_ratings?: number | null;
  currency?: string;
  // A trader's price, not a retail one. Shown with its own tag and kept out of
  // every range, median and verdict.
  wholesale?: boolean;
};

// Last outcome per price source, for /status. Kept in module memory: it exists
// so a silent source failure is visible instead of looking like "no offers".
// A lookup has one hard deadline. Every outbound request inside it shares this
// signal, so when the deadline passes the sockets are aborted instead of the
// function staying alive waiting on them.
let ACTIVE_SIGNAL: AbortSignal | null = null;
function sig(ms: number): AbortSignal {
  const own = AbortSignal.timeout(ms);
  if (!ACTIVE_SIGNAL) return own;
  try {
    return AbortSignal.any([own, ACTIVE_SIGNAL]);
  } catch {
    return own;
  }
}

const sourceStats: Record<string, unknown> = {};
function noteSource(id: string, v: Record<string, unknown>) {
  sourceStats[id] = { ...v, at: new Date().toISOString() };
}

async function noonSearchOnce(q: string): Promise<Offer[]> {
  // Noon's JSON search endpoint answers from the UAE catalog (AED) whatever we
  // send it, so we read the Egypt storefront's own search page instead, where
  // every price is printed with its currency next to it.
  const r = await fetch(`https://www.noon.com/egypt-en/search/?q=${encodeURIComponent(q)}`, {
    headers: { "user-agent": UA_MOBILE, accept: "text/html", "accept-language": "en-EG,en;q=0.9" },
    signal: sig(18000),
  });
  if (!r.ok) {
    noteSource("noon", { ok: false, status: r.status, q });
    throw new Error(`noon ${r.status}`);
  }
  const raw = await r.text();
  const html = raw
    .replace(/\\u003c/g, "<")
    .replace(/\\u003e/g, ">")
    .replace(/\\u0026/g, "&")
    .replace(/\\"/g, '"');

  const out: Offer[] = [];
  for (const card of html.split('data-qa="plp-product-box"').slice(1)) {
    const cur = (card.match(/([A-Z]{3})<\/span><strong[^>]*>[\d,.]+<\/strong>/) || [])[1];
    const amount = (card.match(/[A-Z]{3}<\/span><strong[^>]*>([\d,.]+)<\/strong>/) || [])[1];
    const url = (card.match(/href="([^"]*\/p\/[^"]*)"/) || [])[1];
    const title = (card.match(/title="([^"]{5,160})"/) || card.match(/alt="([^"]{5,160})"/) || [])[1];
    // Currency guard: a price only enters a range when the page proves it is EGP.
    if (cur !== "EGP" || !amount || !url || !title) continue;
    const price = parseFloat(amount.replace(/,/g, ""));
    if (!isFinite(price) || price <= 0) continue;
    out.push({
      store: "نون",
      title: title.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 140),
      price,
      url: url.startsWith("http") ? url : `https://www.noon.com${url}`,
      currency: "EGP",
      seller: null,
      seller_type: "unknown" as SellerType,
      seller_rating: null,
      seller_ratings: null,
    });
  }
  noteSource("noon", { ok: out.length > 0, status: r.status, bytes: raw.length, cards: html.split('data-qa="plp-product-box"').length - 1, kept: out.length, q });
  return out;
}

// Noon throttles under repeated queries. One retry with a short backoff, then
// give up honestly instead of reporting "no offers" when the search failed.
async function noonSearch(q: string): Promise<Offer[]> {
  // Noon alternates between the real storefront and a small bot-challenge stub
  // under repeated queries, so a stub is worth retrying with a growing pause.
  const waits = [0, 900, 2200];
  for (let attempt = 0; attempt < waits.length; attempt++) {
    if (waits[attempt]) await new Promise((res) => setTimeout(res, waits[attempt]));
    try {
      const hits = await noonSearchOnce(q);
      if (hits.length) return hits;
    } catch (e) {
      noteSource("noon", { ok: false, error: String(e).slice(0, 120), q });
    }
  }
  return [];
}

// Jumia Egypt prints every price with the currency token next to it, so the same
// EGP guard applies: a price only counts when the page itself says EGP.
async function jumiaSearch(q: string): Promise<Offer[]> {
  try {
    const r = await fetch(`https://www.jumia.com.eg/catalog/?q=${encodeURIComponent(q)}`, {
      headers: {
        "user-agent": UA_MOBILE,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "en-EG,en;q=0.9",
        "upgrade-insecure-requests": "1",
      },
      signal: sig(15000),
    });
    if (!r.ok) {
      noteSource("jumia", { ok: false, status: r.status, q });
      return [];
    }
    const html = await r.text();
    const out: Offer[] = [];
    for (const card of html.split("<article").slice(1)) {
      const cur = (card.match(/class="prc">\s*([A-Z]{3})\s*([\d,.]+)/) || [])[1];
      const amount = (card.match(/class="prc">\s*([A-Z]{3})\s*([\d,.]+)/) || [])[2];
      const title = (card.match(/class="name">([^<]{5,200})</) || [])[1];
      const href = (card.match(/href="(https?:\/\/[^"]*jumia[^"]*|[^"]*\/p\/[^"]*)"/) || card.match(/href="([^"]+)"/) || [])[1];
      if (cur !== "EGP" || !amount || !title || !href) continue;
      const price = parseFloat(amount.replace(/,/g, ""));
      if (!isFinite(price) || price <= 0) continue;
      out.push({
        store: "جوميا",
        title: title.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 140),
        price,
        url: href.startsWith("http") ? href : `https://www.jumia.com.eg${href}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource("jumia", { ok: out.length > 0, status: r.status, bytes: html.length, cards: html.split("<article").length - 1, kept: out.length, q });
    return out;
  } catch (e) {
    noteSource("jumia", { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Who actually sells this offer? Only the product page says so: the search
// listings carry no seller. Cached per URL for a day because it rarely changes.
const SELLER_TTL_MS = 24 * 3600 * 1000;

function isFirstPartySeller(name: string) {
  const n = name.trim().toLowerCase();
  return /^(noon|noon express)$/.test(n) || /^amazon(\.eg)?$/.test(n);
}

async function sellerFor(url: string): Promise<{ name: string; rating: number | null; ratings: number | null; first: boolean } | null> {
  const key = `v1:seller:${url}`.toLowerCase();
  const hit = await cacheGet<{ name: string; rating: number | null; ratings: number | null; first: boolean }>(key, SELLER_TTL_MS);
  if (hit) return hit;
  try {
    const r = await fetch(url, {
      headers: {
        "user-agent": url.includes("noon.com") ? UA_MOBILE : UA_DESK,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-EG,en;q=0.9",
      },
      signal: sig(8000),
    });
    if (!r.ok) return null;
    const h = (await r.text())
      .replace(/\\u003c/g, "<")
      .replace(/\\u003e/g, ">")
      .replace(/\\"/g, '"');

    let name: string | null = null;
    let rating: number | null = null;
    let ratings: number | null = null;

    // Noon prints the seller as structured data on the product page.
    const jl = h.match(/"seller":\{"@type":"Organization","name":"([^"]{2,80})"/);
    if (jl) {
      name = jl[1];
      const block = h.slice(h.indexOf(jl[0]), h.indexOf(jl[0]) + 400);
      const rv = block.match(/"ratingValue":([\d.]+)/);
      const rc = block.match(/"ratingCount":(\d+)/);
      rating = rv ? parseFloat(rv[1]) : null;
      ratings = rc ? parseInt(rc[1], 10) : null;
    }
    // Amazon puts the seller in a link next to the buy box.
    if (!name) {
      const am = h.match(/id="sellerProfileTriggerId"[^>]*>([^<]{2,80})</) || h.match(/Sold by\s*(?:<[^>]*>\s*)*([A-Za-z0-9][^<]{1,60})</);
      if (am) name = am[1].trim();
    }
    if (!name) return null;
    const out = { name, rating, ratings, first: isFirstPartySeller(name) };
    await cachePut(key, out);
    return out;
  } catch {
    return null;
  }
}

// A third Egyptian store. Dream 2000 runs on Shopify, whose search page prints
// each card's price together with its currency word, so the same guard applies:
// the price only counts when the page itself names Egyptian pounds.
async function dreamSearch(q: string): Promise<Offer[]> {
  try {
    const r = await fetch(`https://www.dream2000.com/search?q=${encodeURIComponent(q)}&type=product`, {
      headers: { "user-agent": UA_DESK, accept: "text/html", "accept-language": "ar-EG,en;q=0.9" },
      signal: sig(15000),
    });
    if (!r.ok) {
      noteSource("dream2000", { ok: false, status: r.status, q });
      return [];
    }
    const html = await r.text();
    const out: Offer[] = [];
    for (const card of html.split('href="/products/').slice(1)) {
      const slug = (card.match(/^([^"]+)/) || [])[1];
      const title = (card.match(/aria-label="([^"]{3,200})"/) || [])[1];
      const priced = card.match(/price_with_currency&quot;: &quot;([\d,.]+)\s*(جنيه|EGP|ج\.م)/);
      if (!slug || !title || !priced) continue;
      const price = parseFloat(priced[1].replace(/,/g, ""));
      if (!isFinite(price) || price <= 0) continue;
      out.push({
        store: "دريم 2000",
        title: title.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim().slice(0, 140),
        price,
        url: `https://www.dream2000.com/products/${slug}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    const seen = new Set<string>();
    const uniq = out.filter((o) => (seen.has(o.url) ? false : (seen.add(o.url), true)));
    noteSource("dream2000", { ok: true, status: r.status, bytes: html.length, kept: uniq.length, q });
    return uniq;
  } catch (e) {
    noteSource("dream2000", { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Stores that print their catalogue as structured data (JSON-LD) give a clean,
// currency-labelled price. Used for WooCommerce shops in Egypt, whose titles are
// Arabic and whose search already did the brand filtering.
function ldProducts(html: string, store: string, base: string): Offer[] {
  const out: Offer[] = [];
  const blocks = html.match(/<script[^>]*application\/ld\+json[^>]*>[\s\S]*?<\/script>/g) ?? [];
  for (const raw of blocks) {
    const body = raw.replace(/^[\s\S]*?>/, "").replace(/<\/script>$/, "");
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      continue;
    }
    const items: any[] = [];
    const walk = (x: any) => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) return x.forEach(walk);
      if (x["@type"] === "Product") items.push(x);
      if (x["@graph"]) walk(x["@graph"]);
    };
    walk(data);
    for (const p of items) {
      const off = Array.isArray(p.offers) ? p.offers[0] : p.offers;
      const price = parseFloat(String(off?.price ?? ""));
      const name = String(p.name ?? "").trim();
      // Currency guard: the page itself has to say EGP.
      if (String(off?.priceCurrency ?? "") !== "EGP" || !isFinite(price) || price <= 0 || !name) continue;
      const url = String(p.url ?? off?.url ?? "");
      out.push({
        store,
        title: name.replace(/\s+/g, " ").slice(0, 140),
        price,
        url: url.startsWith("http") ? url : `${base}${url}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
  }
  return out;
}

async function maktabaSearch(q: string): Promise<Offer[]> {
  try {
    const r = await fetch(`https://maktabastore.com/?s=${encodeURIComponent(q)}&post_type=product`, {
      headers: { "user-agent": UA_DESK, accept: "text/html", "accept-language": "ar-EG,en;q=0.9" },
      signal: sig(15000),
    });
    if (!r.ok) {
      noteSource("maktabastore", { ok: false, status: r.status, q });
      return [];
    }
    const html = await r.text();
    const found = ldProducts(html, "مكتبة ستور", "https://maktabastore.com");
    const seen = new Set<string>();
    const uniq = found.filter((o) => (seen.has(o.url) ? false : (seen.add(o.url), true)));
    noteSource("maktabastore", { ok: true, status: r.status, bytes: html.length, kept: uniq.length, q });
    return uniq;
  } catch (e) {
    noteSource("maktabastore", { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Shopify storefronts expose their whole catalogue as JSON, and cart.js names the
// shop currency, so the guard is checked against the store itself on every call.
async function shopifyCatalog(host: string, storeName: string, q: string): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  try {
    const cur = await fetch(`https://${host}/cart.js`, {
      headers: { "user-agent": UA_DESK, accept: "application/json" },
      signal: sig(10000),
    });
    if (!cur.ok) {
      noteSource(id, { ok: false, status: cur.status, q });
      return [];
    }
    const cart = (await cur.json()) as { currency?: string };
    if (String(cart.currency ?? "").toUpperCase() !== "EGP") {
      noteSource(id, { ok: false, currency: cart.currency ?? null, q });
      return [];
    }
    const r = await fetch(`https://${host}/products.json?limit=250`, {
      headers: { "user-agent": UA_DESK, accept: "application/json" },
      signal: sig(15000),
    });
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const data = (await r.json()) as { products?: any[] };
    const words = tokens(q).filter((w) => w.length > 2);
    const out: Offer[] = [];
    for (const p of data.products ?? []) {
      const title = String(p.title ?? "").replace(/\s+/g, " ").trim();
      const t = title.toLowerCase();
      if (!words.some((w) => t.includes(w))) continue;
      const v = Array.isArray(p.variants) && p.variants.length ? p.variants[0] : null;
      const price = parseFloat(String(v?.price ?? ""));
      if (!isFinite(price) || price <= 0 || !p.handle) continue;
      const was = parseFloat(String(v?.compare_at_price ?? ""));
      const qty = bundleQty(title);
      out.push({
        store: storeName,
        title: title.slice(0, 140),
        price,
        was_price: isFinite(was) && was > price ? was : null,
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url: `https://${host}/products/${p.handle}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: (data.products ?? []).length, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// WooCommerce exposes a public Store API on most shops: prices arrive in minor
// units with the currency named per product, so the guard is per offer.
// آل عبد اللطيف الطرشوبي: a SuperCommerce storefront. Its own search API
// answers JSON in EGP; the search itself is loose, so the title filter upstream
// is what decides whether a hit is really the product.
// Faces (وجوه): Salesforce Commerce Cloud. The search page is server-rendered
// and every tile carries a GTM impression JSON with name, price and currency.
// Shopify's suggest endpoint rate-limits hard (417) on some storefronts while the
// catalogue endpoint keeps answering, so a silent store is retried from its own
// products.json before it is given up on.
async function shopifySuggestOrCatalog(host: string, storeName: string, q: string): Promise<Offer[]> {
  const viaSuggest = await shopifySuggest(host, storeName, q);
  if (viaSuggest.length) return viaSuggest;
  const viaCatalog = await shopifyCatalog(host, storeName, q);
  if (viaCatalog.length) noteSource(host.replace(/^www\./, "").split(".")[0], { ok: true, via: "catalog", kept: viaCatalog.length, q });
  return viaCatalog;
}

async function facesSearch(q: string, qEn: string, storeName: string): Promise<Offer[]> {
  const id = "faces";
  try {
    // Its catalogue is titled in English, so an Arabic query finds almost
    // nothing there: ask in both languages and merge the two pages.
    const fetchPage = (term: string) =>
      fetch(`https://www.faces.eg/en/search?q=${encodeURIComponent(term)}`, {
        headers: { "user-agent": UA_DESK, accept: "text/html" },
        signal: sig(9000),
      })
        .then((r) => (r.ok ? r.text() : ""))
        .catch(() => "");
    // Two 600 KB pages at once is what pushed a lookup past its deadline, so the
    // English page is only fetched when the Arabic one came back thin.
    const first = await fetchPage(q);
    const thin = (first.match(/data-gtm-enhancedecommerce-impression="/g) ?? []).length < 8;
    const html = thin && qEn ? first + "\n" + (await fetchPage(qEn)) : first;
    if (!html.trim()) {
      noteSource(id, { ok: false, status: "no page", q });
      return [];
    }
    const links = new Map<string, string>();
    for (const m of html.matchAll(/href="(\/[a-z]{2}\/p\/[^"]*?-(\d+)\.html)"/g)) links.set(m[2], m[1]);
    const out: Offer[] = [];
    for (const m of html.matchAll(/data-gtm-enhancedecommerce-impression="([^"]+)"/g)) {
      let d: any;
      try {
        d = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
      } catch {
        continue;
      }
      const it = Array.isArray(d) ? d[0] : d;
      if (String(it?.currency ?? "").toUpperCase() !== "EGP") continue;
      const price = Number(it?.price);
      const name = String(it?.item_name ?? "").replace(/\s+/g, " ").trim();
      const href = links.get(String(it?.item_id ?? ""));
      if (!isFinite(price) || price <= 0 || !name || !href) continue;
      const qty = bundleQty(name);
      out.push({
        store: storeName,
        title: name.slice(0, 140),
        price,
        was_price: null,
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url: `https://www.faces.eg${href}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: links.size, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// A Magento storefront with the GraphQL endpoint left open. Prices come back in
// the store's own currency, so anything that is not EGP is dropped here.
async function magentoSearch(host: string, storeName: string, q: string): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  try {
    const query = `{products(search:${JSON.stringify(q)},pageSize:20){items{name url_key price_range{minimum_price{final_price{value currency}}}}}}`;
    const r = await fetch(`https://${host}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "user-agent": UA_DESK },
      body: JSON.stringify({ query }),
      signal: sig(9000),
    });
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const j = (await r.json()) as any;
    const items = j?.data?.products?.items ?? [];
    const out: Offer[] = [];
    for (const it of Array.isArray(items) ? items : []) {
      const pr = it?.price_range?.minimum_price?.final_price ?? {};
      if (String(pr?.currency ?? "").toUpperCase() !== "EGP") continue;
      const price = Number(pr?.value);
      const name = String(it?.name ?? "").replace(/\s+/g, " ").trim();
      const key = String(it?.url_key ?? "");
      if (!isFinite(price) || price <= 0 || !name || !key) continue;
      const qty = bundleQty(name);
      out.push({
        store: storeName,
        title: name.slice(0, 140),
        price,
        was_price: null,
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url: `https://${host}/${key}.html`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: Array.isArray(items) ? items.length : 0, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

async function tarshoobySearch(q: string, storeName: string): Promise<Offer[]> {
  const id = "alabdellatif-tarshouby";
  try {
    // Their search ranks loosely: page 1 for "شامبو" is sitz baths. Three pages
    // in parallel is a few KB of JSON and lets the title filter find the real ones.
    const pages = await Promise.all(
      [1, 2, 3].map((pg) =>
        fetch(
          `https://api.alabdellatif-tarshouby.com/api/customer/products/search?search=${encodeURIComponent(q)}&page=${pg}`,
          { headers: { "user-agent": UA_DESK, accept: "application/json" }, signal: sig(9000) },
        )
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ),
    );
    const first = pages.find((x) => x && x.data);
    if (!first) {
      noteSource(id, { ok: false, status: "no page", q });
      return [];
    }
    const arr: any[] = [];
    const seen = new Set<string>();
    for (const j of pages) {
      for (const p of (j?.data?.products ?? []) as any[]) {
        const k = String(p?.id ?? "") + "|" + String(p?.share_link ?? "");
        if (seen.has(k)) continue;
        seen.add(k);
        arr.push(p);
      }
    }
    const out: Offer[] = [];
    for (const p of Array.isArray(arr) ? arr : []) {
      const price = Number(p?.discount_price ?? p?.price);
      const name = String(p?.name_ar ?? p?.name ?? "").replace(/\s+/g, " ").trim();
      const url = String(p?.share_link ?? "");
      if (!isFinite(price) || price <= 0 || !name || !url) continue;
      if (p?.in_stock === false) continue;
      const qty = bundleQty(name);
      out.push({
        store: storeName,
        title: name.slice(0, 140),
        price,
        was_price: isFinite(Number(p?.price)) && Number(p?.discount_price) > 0 && Number(p?.price) > price ? Number(p.price) : null,
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: Array.isArray(arr) ? arr.length : 0, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

async function wooSearch(host: string, storeName: string, q: string, opts?: { wholesale?: boolean }): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  try {
    const r = await fetch(
      `https://${host}/wp-json/wc/store/v1/products?search=${encodeURIComponent(q)}&per_page=15`,
      // 15 products answer in ~2.5s where 50 took 7s on a real Egyptian chain,
      // and the pool only needs the top of a search to price a category.
      { headers: { "user-agent": UA_DESK, accept: "application/json" }, signal: sig(15000) },
    );
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const arr = (await r.json()) as any[];
    const out: Offer[] = [];
    for (const p of Array.isArray(arr) ? arr : []) {
      const pr = p?.prices ?? {};
      if (String(pr.currency_code ?? "").toUpperCase() !== "EGP") continue;
      const minor = Number(pr.currency_minor_unit ?? 2);
      const div = Math.pow(10, isFinite(minor) ? minor : 2);
      const price = Number(pr.price) / div;
      const regular = Number(pr.regular_price) / div;
      // WooCommerce returns HTML entities in product names ("M&#038;N").
      const name = String(p?.name ?? "")
        .replace(/&#0?38;/g, "&")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
      const url = String(p?.permalink ?? "");
      if (!isFinite(price) || price <= 0 || !name || !url) continue;
      const qty = bundleQty(name);
      out.push({
        store: storeName,
        title: name.slice(0, 140),
        price,
        was_price: isFinite(regular) && regular > price ? regular : null,
        ...(opts?.wholesale ? { wholesale: true } : {}),
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: Array.isArray(arr) ? arr.length : 0, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// صيدلية وان (onepharmacyeg.com): every endpoint on that host answers in 16-32
// seconds — its search API, its HTML search page, even its 404s — so a live
// search always lost the race, and the store was dropped and named as the slow
// one on nearly every query. Its whole catalogue is 167 products, so it is
// pulled once a day in the background and the query is matched locally instead
// of asking the store on the critical path. When today's pull has not landed
// yet, the store is left out of the comparison and the page says so.
const ONE_PHARMACY = { host: "onepharmacyeg.com", name: "صيدلية وان" };
type OneCatItem = { title: string; price: number; was: number | null; url: string; qty: number };
let oneCatPullAt = 0;

async function onePharmacyPull(): Promise<OneCatItem[] | null> {
  // per_page=100 is rejected by that server (500 after half a minute), so four
  // pages of 50 are asked at once; a page that fails under the parallel load is
  // retried once on its own.
  const pages = [1, 2, 3, 4];
  const grab = async (pg: number) => {
    const r = await fetch(
      `https://${ONE_PHARMACY.host}/wp-json/wc/store/v1/products?per_page=50&page=${pg}`,
      { headers: { "user-agent": UA_DESK, accept: "application/json" }, signal: AbortSignal.timeout(30000) },
    );
    if (!r.ok) throw new Error(`page ${pg} ${r.status}`);
    const arr = await r.json();
    return Array.isArray(arr) ? arr : [];
  };
  const items: OneCatItem[] = [];
  const take = (arr: any[]) => {
    for (const p of arr) {
      const pr = p?.prices ?? {};
      if (String(pr.currency_code ?? "").toUpperCase() !== "EGP") continue;
      const minor = Number(pr.currency_minor_unit ?? 2);
      const div = Math.pow(10, isFinite(minor) ? minor : 2);
      const price = Number(pr.price) / div;
      const regular = Number(pr.regular_price) / div;
      const title = String(p?.name ?? "")
        .replace(/&#0?38;/g, "&")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
      const url = String(p?.permalink ?? "");
      if (!isFinite(price) || price <= 0 || !title || !url) continue;
      items.push({
        title: title.slice(0, 140),
        price,
        was: isFinite(regular) && regular > price ? regular : null,
        url,
        qty: bundleQty(title),
      });
    }
  };
  const settled = await Promise.allSettled(pages.map(grab));
  settled.forEach((r) => {
    if (r.status === "fulfilled") take(r.value);
  });
  for (let i = 0; i < settled.length; i++) {
    if (settled[i].status !== "rejected") continue;
    try {
      take(await grab(pages[i]));
    } catch {
      // a page that still fails leaves a partial catalogue, which is not fatal
    }
  }
  if (!items.length) return null;
  return items;
}

async function onePharmacyCatalog(): Promise<{ items: OneCatItem[]; at: string } | null> {
  const key = "v107:woo-cat:onepharmacyeg.com";
  const hit = await cacheGet<{ items: OneCatItem[]; at: string }>(key, 24 * 60 * 60 * 1000);
  if (hit && hit.items?.length) return hit;
  // Today's pull is not in yet: start it after the response instead of holding
  // the lookup for half a minute, and leave the store out of this one.
  if (Date.now() - oneCatPullAt > 10 * 60 * 1000) {
    oneCatPullAt = Date.now();
    const job = (async () => {
      const items = await onePharmacyPull();
      if (!items) {
        noteSource("onepharmacyeg", { ok: false, reason: "catalog pull failed" });
        return;
      }
      await cachePut(key, { items, at: new Date().toISOString().slice(0, 10) });
      noteSource("onepharmacyeg", { ok: true, catalog: items.length });
    })().catch(() => undefined);
    const rt = (globalThis as any).EdgeRuntime;
    if (rt && typeof rt.waitUntil === "function") rt.waitUntil(job);
  }
  return null;
}

// The catalogue offers carry the date they were pulled, so a price that came
// from a snapshot is never shown as a live one.
function onePharmacyMatch(cat: { items: OneCatItem[]; at: string }, q: string): Offer[] {
  const words = tokens(q).filter((w) => w.length > 2);
  if (!words.length) return [];
  const out: Offer[] = [];
  for (const it of cat.items) {
    const t = it.title.toLowerCase();
    if (!words.some((w) => hasToken(t, w))) continue;
    out.push({
      store: ONE_PHARMACY.name,
      title: it.title,
      price: it.price,
      was_price: it.was,
      bundle_qty: it.qty > 1 ? it.qty : undefined,
      unit_price: it.qty > 1 ? Math.round((it.price / it.qty) * 100) / 100 : undefined,
      url: it.url,
      currency: "EGP",
      updated_at: cat.at,
      seller: null,
      seller_type: "unknown" as SellerType,
      seller_rating: null,
      seller_ratings: null,
    });
  }
  return out;
}

// بيور كوزمو (كفر الشيخ): static pages, and the whole catalogue is embedded in
// /search as a JS array with price and old_price in EGP. One fetch covers it.
async function purecosmoSearch(q: string, storeName: string): Promise<Offer[]> {
  const id = "purecosmo";
  try {
    const r = await fetch("https://purecosmo.shop/search", {
      headers: { "user-agent": UA_DESK, accept: "text/html" },
      signal: sig(15000),
    });
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const html = await r.text();
    const start = html.indexOf("const products = [");
    if (start < 0) {
      noteSource(id, { ok: false, reason: "no catalogue", q });
      return [];
    }
    const end = html.indexOf("];", start);
    const block = html.slice(start, end > start ? end + 2 : undefined);
    const tokens = q.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
    const out: Offer[] = [];
    for (const o of block.split(/\},\s*\{/)) {
      const pick = (k: string) => {
        const m = o.match(new RegExp(k + ":\\s*'([^']*)'"));
        return m ? m[1] : "";
      };
      const name = pick("name");
      const slug = pick("slug");
      const price = Number(pick("price"));
      const old = Number(pick("old_price"));
      if (!name || !slug || !isFinite(price) || price <= 0) continue;
      const hay = o.toLowerCase();
      if (tokens.length && !tokens.some((t) => hay.includes(t))) continue;
      out.push({
        store: storeName,
        title: name.slice(0, 140),
        price,
        was_price: isFinite(old) && old > price ? old : null,
        url: `https://purecosmo.shop/product-${slug}.html`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// فارما وان (سوهاج): a Next.js storefront whose rendered prices use Arabic-Indic
// digits. Its own JSON API returns the same catalogue in plain numbers, so the
// digits never have to be guessed at.
async function pharma1Search(q: string, storeName: string): Promise<Offer[]> {
  const id = "pharma1cosmetic";
  try {
    const r = await fetch(
      `https://pharma1cosmetic.com/api/products?search=${encodeURIComponent(q)}&limit=15`,
      { headers: { "user-agent": UA_DESK, accept: "application/json" }, signal: sig(15000) },
    );
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const j = (await r.json()) as any;
    const arr: any[] = Array.isArray(j?.products) ? j.products : [];
    const out: Offer[] = [];
    for (const p of arr) {
      const base = Number(p?.price);
      const disc = Number(p?.discountPrice);
      const price = isFinite(disc) && disc > 0 ? disc : base;
      if (!isFinite(price) || price <= 0) continue;
      const name = String(p?.name ?? "").replace(/\s+/g, " ").trim();
      const brandName = String(p?.brand?.name ?? "").trim();
      const pid = String(p?._id ?? "");
      if (!name || !pid) continue;
      out.push({
        store: storeName,
        title: (brandName ? `${brandName} — ${name}` : name).slice(0, 140),
        price,
        was_price: isFinite(base) && base > price ? base : null,
        url: `https://pharma1cosmetic.com/product/${pid}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: arr.length, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Egypt's biggest pharmacies publish no search API, but they do publish a
// product sitemap and server-render each product page with JSON-LD. The URL list
// is cached for a day, the query is matched against the slugs, and only the
// closest few pages are fetched.
async function sitemapStore(
  host: string,
  storeName: string,
  q: string,
  sitemapUrl: string,
  slugRe: RegExp | null,
): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  const key = `sitemap:${id}`;
  let urls = await cacheGet<string[]>(key, 24 * 60 * 60 * 1000);
  if (!urls || !urls.length) {
    try {
      const r = await fetch(sitemapUrl, {
        headers: { "user-agent": UA_DESK, accept: "application/xml,text/xml" },
        signal: sig(15000),
      });
      if (!r.ok) {
        noteSource(id, { ok: false, status: r.status, q });
        return [];
      }
      const xml = await r.text();
      urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).filter((u) => u.includes("/products/"));
      if (urls.length) await cachePut(key, urls);
    } catch (e) {
      noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
      return [];
    }
  }
  if (!urls || !urls.length) {
    noteSource(id, { ok: false, reason: "no sitemap urls", q });
    return [];
  }
  const words = tokens(q).filter((w) => w.length > 2);
  // These offers skip the title filter later, so the category has to be proven
  // here: a product URL that does not name the product type is not evidence that
  // it belongs in this range, whatever the query matched.
  const picked = urls
    .map((u) => ({ u, hit: words.filter((w) => u.toLowerCase().includes(w)).length }))
    .filter((x) => x.hit > 0 && (!slugRe || slugRe.test(x.u)))
    .sort((a, b) => b.hit - a.hit)
    .slice(0, 3);
  const out: Offer[] = [];
  await Promise.all(
    picked.map(async ({ u }) => {
      try {
        const r = await fetch(u, { headers: { "user-agent": UA_DESK, accept: "text/html" }, signal: sig(12000) });
        if (!r.ok) return;
        const html = await r.text();
        out.push(...ldProducts(html, storeName, `https://${host}`));
      } catch {
        // one page failing is not the store failing
      }
    }),
  );
  noteSource(id, { ok: true, currency: "EGP", kept: out.length, catalog: urls.length, q });
  return out;
}

// A Shopify store that answers its own suggestion endpoint. Prices come back in
// the shop's currency, so cart.js is checked first: no EGP, no offers.
async function shopifySuggest(host: string, storeName: string, q: string): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  try {
    const cur = await fetch(`https://${host}/cart.js`, {
      headers: { "user-agent": UA_DESK, accept: "application/json" },
      signal: sig(10000),
    });
    if (!cur.ok) {
      noteSource(id, { ok: false, status: cur.status, q });
      return [];
    }
    const cart = (await cur.json()) as { currency?: string };
    if (String(cart.currency ?? "").toUpperCase() !== "EGP") {
      noteSource(id, { ok: false, currency: cart.currency ?? null, q });
      return [];
    }
    const r = await fetch(
      `https://${host}/search/suggest.json?q=${encodeURIComponent(q)}&resources%5Btype%5D=product&resources%5Blimit%5D=10`,
      { headers: { "user-agent": UA_DESK, accept: "application/json" }, signal: sig(12000) },
    );
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const data = (await r.json()) as any;
    const items: any[] = data?.resources?.results?.products ?? [];
    const out: Offer[] = [];
    for (const p of items) {
      const price = parseFloat(String(p?.price ?? "").replace(/,/g, ""));
      const title = String(p?.title ?? "").trim();
      const url = String(p?.url ?? "");
      if (!isFinite(price) || price <= 0 || !title) continue;
      out.push({
        store: storeName,
        title: title.slice(0, 140),
        price,
        url: url.startsWith("http") ? url : `https://${host}${url}`,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: "EGP", kept: out.length, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

async function amazonSearch(q: string): Promise<Offer[]> {
  try {
    const r = await fetch(`https://www.amazon.eg/s?k=${encodeURIComponent(q)}`, {
      headers: { "user-agent": UA_DESK, "accept-language": "en-EG,en;q=0.9" },
      signal: sig(18000),
    });
    if (!r.ok) {
      noteSource("amazon", { ok: false, status: r.status, q });
      return [];
    }
    const html = await r.text();
    const out: Offer[] = [];
    const blocks = html.split('data-asin="').slice(1);
    for (const b of blocks) {
      const asin = b.slice(0, b.indexOf('"'));
      if (!asin || asin.length < 8) continue;
      const cur = (b.match(/a-price-symbol">([A-Z]{3})</) || [])[1];
      // Currency guard: keep only prices Amazon prints as EGP.
      if (cur !== "EGP") continue;
      const whole = (b.match(/a-price-whole">([\d,\.]+)/) || [])[1];
      const frac = (b.match(/a-price-fraction">(\d+)/) || [])[1];
      const title =
        (b.match(/<span class="a-size-(?:medium|base-plus|large)[^"]*">([^<]{10,200})</) || [])[1] ||
        (b.match(/<h2[^>]*>.{0,200}?aria-label="([^"]{10,160})"/) || [])[1] ||
        (b.match(/alt="([^"]{10,160})"/) || [])[1];
      if (!whole || !title) continue;
      const price = parseFloat(whole.replace(/,/g, "")) + (frac ? parseFloat(`0.${frac}`) : 0);
      if (!isFinite(price) || price <= 0) continue;
      out.push({
        store: "أمازون مصر",
        title: title.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 140),
        price,
        url: `https://www.amazon.eg/dp/${asin}`,
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
        currency: "EGP",
      });
    }
    noteSource("amazon", { ok: true, status: r.status, bytes: html.length, kept: out.length, q });
    return out;
  } catch {
    return [];
  }
}

const STYLING_TOOL_RE = /straightener|curling|curler|hair ?dryer|blow ?dryer|clipper|trimmer|مكواة|سشوار|ماكينة قص|ماكينة تشذيب|مجفف شعر|بيلس/i;
const ACCESSORY_RE =
  /(replacement|spare|for parts|parts only|screen protector|protector|tempered|cover|pouch|case only|battery|charger|adapter|strap only|band only|watch band|watch strap|tool kit|opener|polish|cleaner|display stand|sample|tester|refill|decant|lot of|bundle of|(?:strap|band|bracelet|loop)\s+(?:compatible|for|replacement)|replacement\s+(?:strap|band|bracelet)|(?:strap|band)\s+\d{2}\s?mm|\b(?:band|strap|loop|bracelet)\b[^.]{0,40}\b(?:watch|smartwatch)\b|compatible with|compatible for|for apple watch|for samsung|for garmin|for huawei|for xiaomi|\bbands?\b[^.]{0,60}\bfor\b|all watch\b|watch\/|phone case|case for|\bcase\b|\bcases\b|suction|\bmount\b|\bholder\b|screen protector|tempered glass|lanyard|\bstand\b|\bcontroller\b|\bgamepad\b|\bcable\b|\badapter\b|\bstylus\b|\bcharger\b|\bearbud tips\b|\bcase cover\b|\bsponsored\b|\badvertisement\b|\bbatteries\b|\bbattery\b)/i;

// A brand-level search drags in everything the brand makes (calculators, lamps,
// clocks). When we know the category, the title has to name it.
const CATEGORY_TITLE_RE: Record<string, RegExp> = {
  watch: /watch|wristwatch|ساعة|ساعات/i,
  phone: /phone|smartphone|mobile|موبايل|هاتف/i,
  headphones: /headphone|earphone|earbud|headset|airpods|سماعة|سماعات/i,
  shoes: /shoe|sneaker|trainer|boot|جزمة|حذاء/i,
  bag: /bag|backpack|handbag|tote|luggage|شنطة|حقيبة/i,
  perfume: /perfume|parfum|eau de|cologne|fragrance|عطر/i,
  laptop: /laptop|notebook|macbook|لابتوب/i,
  tablet: /tablet|ipad|تابلت/i,
  appliance: /appliance|blender|mixer|kettle|vacuum|microwave|fridge|refrigerator|freezer|oven|cooker|stove|washer|washing|dryer|dishwasher|heater|fan|air ?fryer|deep ?fryer|جهاز منزلي|غسالة|ثلاجة|بوتاجاز|مروحة|تكييف|مكيف|فريزر|سخان|مكنسة|خلاط|كيتل/i,
  clothes: /shirt|t-shirt|dress|jacket|trouser|jeans|hoodie|abaya|هدوم|ملابس/i,
  skincare: /skin ?care|serum|moisturi[sz]er|cleanser|toner|sunscreen|sun ?screen|face ?wash|face ?cream|night ?cream|day ?cream|eye ?cream|mask|peeling|exfoliat|retinol|niacinamide|hyaluronic|بشرة|سيروم|مرطب|غسول|تونر|واقي شمس|ماسك|كريم/i,
  haircare: /shampoo|conditioner|hair ?mask|hair ?oil|hair ?serum|hair ?care|scalp|شامبو|بلسم|زيت شعر|حمام كريم|ماسك شعر|زيت للشعر/i,
  makeup: /makeup|foundation|mascara|lipstick|lip ?gloss|lip ?liner|eyeshadow|eye ?liner|eyeliner|blush|concealer|primer|bronzer|highlighter|nail ?polish|مكياج|كريم أساس|ماسكرا|أحمر شفاه|احمر شفاه|ايشادو|آيشادو|بلاشر|كونسيلر|برايمر|مناكير/i,
  personalcare: /deodorant|body ?wash|body ?lotion|shower ?gel|hand ?cream|soap|toothpaste|mouthwash|razor|شاور|لوشن|صابون|مزيل عرق|معجون|غسول جسم/i,
};

// Specialist stores sell one product family, so their titles are model codes with
// no product word ("CASIO - MTP-E735AR-7AVDF"). Their own catalogue is the
// evidence that the category matches. Off until Ahmed decides.
const TRUST_SPECIALIST_STORES = true;
const SPECIALIST_STORE_CATEGORIES: Record<string, string[]> = {
  "عزام ووتشز": ["watch"],
};
function storeCategoryTrust(store: string, catKey: string): boolean {
  if (!TRUST_SPECIALIST_STORES) return false;
  const cats = SPECIALIST_STORE_CATEGORIES[store];
  if (!cats) return false;
  // Without a category the store is still a specialist: leaving it in would let
  // boutique prices stand in for the whole market.
  return catKey ? cats.includes(catKey) : true;
}

const CATEGORY_WORD_EN: Record<string, string> = {
  watch: "watch",
  phone: "phone",
  headphones: "headphones",
  shoes: "shoes",
  bag: "bag",
  perfume: "perfume",
  laptop: "laptop",
  tablet: "tablet",
  appliance: "appliance",
  clothes: "clothes",
  skincare: "skincare",
  haircare: "shampoo",
  makeup: "makeup",
  personalcare: "body wash",
};

function catKeyFor(typeAr: string): string {
  for (const [k, v] of Object.entries(CATEGORY_AR)) if (v === typeAr) return k;
  return "";
}

function tokens(s: string) {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2);
}

// The same brand, written in Arabic. Small and explicit on purpose: a wrong
// alias would let unrelated products into a range.
const BRAND_ALIASES: Record<string, string[]> = {
  toshiba: ["توشيبا"],
  casio: ["كاسيو"],
  samsung: ["سامسونج", "سامسونغ"],
  lg: ["إل جي", "ال جي"],
  nikon: ["نيكون"],
  sony: ["سوني"],
  huawei: ["هواوي"],
  xiaomi: ["شاومي", "شياومي"],
  apple: ["آبل", "ايفون", "أيفون"],
  jbl: ["جي بي إل"],
  oraimo: ["اورايمو", "أورايمو"],
  kieslect: ["كيسليكت"],
  philips: ["فيليبس"],
  braun: ["براون"],
  seiko: ["سيكو"],
  citizen: ["سيتيزن"],
  lenovo: ["لينوفو"],
  dell: ["ديل"],
  anker: ["أنكر", "انكر"],
  fresh: ["فريش"],
  pert: ["برت بلس", "برت"],
  ordinary: ["ذا اورديناري", "اورديناري", "the ordinary"],
  loreal: ["لوريال", "لوريا"],
  headshoulders: ["هيد اند شولدرز", "هيد اند شولدر", "head & shoulders", "head and shoulders"],
  nivea: ["نيفيا"],
  dove: ["دوف"],
  garnier: ["جارنيه", "غارنييه"],
  maybelline: ["مايبيلين", "ميبيلين"],
  pantene: ["بانتين"],
  sunsilk: ["سانسيلك"],
  vaseline: ["فازلين"],
  clear: ["كلير"],
  tornado: ["تورنادو"],
  cetaphil: ["سيتافيل", "سيتافل"],
  bioderma: ["بيوديرما"],
  vichy: ["فيشي"],
  larocheposay: ["لاروش بوزيه", "لا روش بوزيه", "لاروش"],
  cerave: ["سيرافي", "سيرافيه"],
  neutrogena: ["نيوتروجينا"],
  eucerin: ["يوسيرين", "اورسين"],
  sebamed: ["سيباميد"],
  aveeno: ["افينو"],
  mustela: ["موستيلا"],
  herbalessences: ["هيربل اسنسز", "هيربل اسنس"],
  johnsons: ["جونسون"],
  biolane: ["بيولان"],
  ducray: ["دوكراي"],
  uriage: ["يوريج", "اورياج"],
  svr: ["اس في ار"],
  laperl: ["لا بيرل"],
  clerasi: ["كليراسي"],
};

// "Pert" must not match "Expert". Latin tokens match on word boundaries; Arabic
// tokens have no case or word breaks to rely on, so they stay substring matches.
function hasToken(haystack: string, tok: string) {
  if (!tok) return false;
  if (/[\u0600-\u06FF]/.test(tok)) return haystack.includes(tok);
  const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, "i").test(haystack);
}

function relevant(offers: Offer[], brand: string, model: string) {
  const bt = brand ? tokens(brand) : [];
  const mt = model ? tokens(model).filter((t) => /\d/.test(t) || t.length > 3) : [];
  const kept: Offer[] = [];
  let droppedAccessory = 0;
  let droppedMismatch = 0;
  for (const o of offers) {
    const t = o.title.toLowerCase();
    if (ACCESSORY_RE.test(t)) { droppedAccessory++; continue; }
    if (STYLING_TOOL_RE.test(t)) { droppedAccessory++; continue; }
    // A sitemap store's offer came from a product URL whose slug already matched
    // the query, so an Arabic product title must not be re-filtered away here.
    if (o.store === "شيفاء") { kept.push(o); continue; }
    // Arabic-titled stores can never match a Latin brand token. Trust their own
    // search only when the query carries no model number; with a model number the
    // number itself has to appear in the title, which works in any language.
    if (o.store === "دريم 2000" || o.store === "مكتبة ستور") {
      // tokens() drops short tokens, so "15" never reached it: read the model
      // number straight from the query instead.
      const digits = (model || "").match(/\d+/g) ?? [];
      const hasAlias = bt.some((b) => (BRAND_ALIASES[b] ?? []).length > 0);
      const aliasOk = bt.some((b) => (BRAND_ALIASES[b] ?? []).some((a) => t.includes(a)));
      const ok = digits.length ? digits.some((d) => t.includes(d)) : hasAlias ? aliasOk : null;
      if (ok === true) { kept.push(o); continue; }
    }
    const aliasHit = bt.some((b) => (BRAND_ALIASES[b] ?? []).some((a) => t.includes(a)));
    const brandHit = bt.length ? bt.some((b) => hasToken(t, b)) || aliasHit : true;
    const modelHit = mt.length ? mt.some((m) => hasToken(t, m)) : false;
    if (bt.length && !brandHit && !modelHit) { droppedMismatch++; continue; }
    if (mt.length && !modelHit) { droppedMismatch++; continue; }
    kept.push(o);
  }
  return { kept, droppedAccessory, droppedMismatch };
}

// What one unit actually costs. A "2 بسعر" bundle and a plain listing are not
// comparable at sticker price, so every ranking and every range uses this.
function effPrice(o: Offer) {
  return o.unit_price && o.unit_price > 0 ? o.unit_price : o.price;
}

// Bundles are written in the title, not in a field, so they are read from the
// words: "2 × 1", "1+1", "باكج 3", "2 قطع", "2 بسعر".
function bundleQty(title: string) {
  // Arabic titles carry diacritics ("اشترِ"), which break letter-by-letter
  // patterns, so they are stripped before anything is matched.
  const t = String(title)
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0670]/g, "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const clamp = (n: number) => (n >= 2 && n <= 12 ? n : 1);
  // "Buy 1 Get 1", "2 for the price of 1", "١+١", "باكج 3".
  let m = t.match(/buy\s*(\d{1,2})\s*get\s*(\d{1,2})/);
  if (m) return clamp(parseInt(m[1], 10) + parseInt(m[2], 10));
  m = t.match(/اشتر[يى]?\s*(\d{1,2})?\s*(?:و\s*)?(?:احصل|وهات|خد)\s*(?:على\s*)?(\d{1,2})/);
  if (m) return clamp((parseInt(m[1] ?? "1", 10) || 1) + parseInt(m[2], 10));
  m = t.match(/(\d{1,2})\s*for\s*(?:the\s*)?(?:price\s*of\s*)?(\d{1,2})/);
  if (m) return clamp(parseInt(m[1], 10));
  m = t.match(/(\d{1,2})\s*(?:x|×|\*)\s*1(?![0-9])/);
  if (m) return clamp(parseInt(m[1], 10));
  m = t.match(/(\d{1,2})\s*\+\s*(\d{1,2})(?![0-9])/);
  if (m) return clamp(parseInt(m[1], 10) + parseInt(m[2], 10));
  m = t.match(/(?:باكج|باقة|باكيت|مجموعة|عرض)\s*(\d{1,2})/);
  if (m) return clamp(parseInt(m[1], 10));
  m = t.match(/(\d{1,2})\s*(?:قطع|قطعة|حبة|عبوة)/);
  if (m) return clamp(parseInt(m[1], 10));
  m = t.match(/(\d{1,2})\s*بسعر/);
  if (m) return clamp(parseInt(m[1], 10));
  return 1;
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}

// A daily snapshot of a pharmacy catalogue. The capture runs outside the
// function (thousands of product pages do not fit an edge invocation) and is
// stored as dated chunks; a lookup reads the chunks and keeps the offers that
// name the query words, each carrying the date it was captured.
async function snapshotOffers(q: string, storeName: string): Promise<Offer[]> {
  const words = tokens(q).filter((w) => w.length > 3).slice(0, 3);
  if (!words.length) return [];
  const since = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  try {
    const r = await sb(
      `nazra_cache?key=like.${encodeURIComponent("snap:chefaa:%")}&created_at=gte.${encodeURIComponent(since)}&select=key,body`,
    );
    if (!r.ok) {
      noteSource("chefaa-snapshot", { ok: false, status: r.status, q });
      return [];
    }
    const chunks = (await r.json()) as any[];
    const out: Offer[] = [];
    const seen = new Set<string>();
    for (const ch of Array.isArray(chunks) ? chunks : []) {
      const body = ch?.body ?? {};
      const captured = String(body.captured_at ?? "").slice(0, 10) || null;
      for (const row of Array.isArray(body.rows) ? body.rows : []) {
        const name = String(row?.name ?? "");
        const lower = name.toLowerCase();
        if (!words.some((w) => lower.includes(w))) continue;
        const price = Number(row?.price);
        const url = String(row?.url ?? "");
        if (!isFinite(price) || price <= 0 || !name || !url || seen.has(url)) continue;
        seen.add(url);
        out.push({
          store: storeName,
          title: name.replace(/\s+/g, " ").trim().slice(0, 140),
          price,
          updated_at: captured,
          url,
          currency: "EGP",
          seller: null,
          seller_type: "unknown" as SellerType,
          seller_rating: null,
          seller_ratings: null,
        });
      }
    }
    out.sort((a, b) => a.price - b.price);
    noteSource("chefaa-snapshot", { ok: true, kept: out.length, chunks: chunks.length, q });
    return out.slice(0, 80);
  } catch (e) {
    noteSource("chefaa-snapshot", { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Chefaa's own storefront search runs on a public Meilisearch instance: the page
// ships a search-only key and the browser calls it directly, so the function can
// call it too instead of walking 4,692 product pages.
const CHEFAA_MS_KEY = "CHEFAA_MS_KEY_VALUE_REDACTED";
async function chefaaSearch(q: string, storeName: string): Promise<Offer[]> {
  try {
    const r = await fetch("https://meilisearch.chefaa.com/multi-search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${CHEFAA_MS_KEY}`,
        origin: "https://chefaa.com",
        "user-agent": UA_DESK,
      },
      body: JSON.stringify({ queries: [{ indexUid: "products_eg", q, limit: 60 }] }),
      signal: sig(12000),
    });
    if (!r.ok) {
      noteSource("chefaa", { ok: false, status: r.status, q });
      return [];
    }
    const data = (await r.json()) as any;
    const hits: any[] = data?.results?.[0]?.hits ?? [];
    const out: Offer[] = [];
    const seen = new Set<string>();
    for (const h of hits) {
      if (h?.in_stock === false || h?.out_of_stock === true) continue;
      if (String(h?.status ?? "").toLowerCase() === "inactive") continue;
      const price = Number(h?.final_price ?? h?.price);
      const title = String(h?.title_ar || h?.title_en || "").trim();
      const url = String(h?.url || h?.full_url || "");
      if (!isFinite(price) || price <= 0 || !title || !url || seen.has(url)) continue;
      seen.add(url);
      const regular = Number(h?.price);
      out.push({
        store: storeName,
        title: title.replace(/\s+/g, " ").slice(0, 140),
        price,
        was_price: isFinite(regular) && regular > price ? regular : null,
        url,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource("chefaa", { ok: true, currency: "EGP", kept: out.length, hits: hits.length, q });
    return out;
  } catch (e) {
    noteSource("chefaa", { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

// Awfar publishes Egyptian pharmacy storefronts on one platform, and their
// product search is open: POST /api/products/search with {"keyword": ...}.
// The payload carries no currency field, so the storefront's own config is read
// once and cached; no EGP there, no offers from this store.
// Verified from the Khabiry storefront config ("currency":"EGP") on 2026-12-21.
const KNOWN_AWFAR_CURRENCY = "EGP";

async function awfarSearch(host: string, storeName: string, q: string): Promise<Offer[]> {
  const id = host.replace(/^www\./, "").split(".")[0];
  try {
    const ck = `awfar:currency:${id}`;
    let cur = await cacheGet<string>(ck, 24 * 60 * 60 * 1000);
    if (!cur) {
      const page = await fetch(`https://${host}/en/products`, {
        headers: { "user-agent": UA_DESK, accept: "text/html" },
        signal: sig(12000),
      });
      const html = page.ok ? await page.text() : "";
      const m = html.match(/"currency"\s*:\s*"([A-Z]{3})"/);
      cur = m ? m[1] : "";
      if (cur) await cachePut(ck, cur);
    }
    // The storefront config is the evidence. When that page is slow from here the
    // last verified value is used instead of dropping a store that has answered
    // correctly before, and the value used is reported in /status.
    let currencySource = "page";
    if (!cur) {
      cur = KNOWN_AWFAR_CURRENCY;
      currencySource = "last-verified";
    }
    if (String(cur).toUpperCase() !== "EGP") {
      noteSource(id, { ok: false, currency: cur || null, q });
      return [];
    }
    const r = await fetch(`https://${host}/api/products/search`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "user-agent": UA_DESK },
      body: JSON.stringify({ keyword: q }),
      signal: sig(12000),
    });
    if (!r.ok) {
      noteSource(id, { ok: false, status: r.status, q });
      return [];
    }
    const data = (await r.json()) as any;
    const items: any[] = Array.isArray(data?.data) ? data.data : [];
    const out: Offer[] = [];
    const seen = new Set<string>();
    for (const it of items) {
      const price = Number(it?.price);
      const stock = Number(it?.stock ?? 0);
      const name = String(it?.name?.ar || it?.name?.en || "").trim();
      const slug = String(it?.slug?.en || it?.slug?.ar || "");
      const url = slug ? `https://${host}/en/products/${slug}` : "";
      if (!isFinite(price) || price <= 0 || !name || !url || seen.has(url)) continue;
      if (isFinite(stock) && stock <= 0) continue;
      seen.add(url);
      const qty = bundleQty(name);
      out.push({
        store: storeName,
        title: name.replace(/\s+/g, " ").slice(0, 140),
        price,
        bundle_qty: qty > 1 ? qty : undefined,
        unit_price: qty > 1 ? Math.round((price / qty) * 100) / 100 : undefined,
        url,
        currency: "EGP",
        seller: null,
        seller_type: "unknown" as SellerType,
        seller_rating: null,
        seller_ratings: null,
      });
    }
    noteSource(id, { ok: true, currency: cur, currencyFrom: currencySource, kept: out.length, hits: items.length, q });
    return out;
  } catch (e) {
    noteSource(id, { ok: false, error: String(e).slice(0, 120), q });
    return [];
  }
}

async function priceRangeRaw(q: string, brand: string, model: string, typeAr: string, catKeyHint = "") {
  // The caller's category key beats one guessed from the Arabic type words. The
  // photo path gets a free-text product type from the vision model
  // ("مستحضرة غسول للأطفال"), which never matches a CATEGORY_AR label, so every
  // beauty store used to be skipped and only Amazon and Noon were asked.
  const catHint = catKeyHint && ALLOWED_CATS.has(catKeyHint) ? catKeyHint : "";
  // A brand returned in Arabic ("كاسيو") never matches English listing titles,
  // so match on the model and the search query instead.
  const arabicAnswer = /[\u0600-\u06FF]/.test(brand) || /[\u0600-\u06FF]/.test(model);
  // An Arabic brand is translated to its Latin form when we know it, so English
  // listing titles can still be matched; only an unknown one is dropped.
  let arabicBrandRaw = "";
  if (/[\u0600-\u06FF]/.test(brand) || /[\u0600-\u06FF]/.test(q)) {
    // The alias can be longer than the brand word ("ذا اورديناري" vs "ذا"), so
    // the whole query is searched for it before the brand is given up on.
    const hit = Object.entries(BRAND_ALIASES)
      .map(([lat, als]) => ({ lat, al: als.find((a) => brand.includes(a) || q.includes(a)) }))
      .find((x) => x.al);
    if (hit && hit.al) {
      arabicBrandRaw = hit.al;
      brand = hit.lat;
    } else if (/[\u0600-\u06FF]/.test(brand)) {
      brand = "";
    }
  }
  // Stores are searched with the brand in Latin letters, because a store with
  // Latin titles cannot match an Arabic query and the other way round.
  const qStore = arabicBrandRaw && brand ? q.split(arabicBrandRaw).join(brand) : q;
  if (/[\u0600-\u06FF]/.test(model)) model = "";
  // Searching only the exact model returns nothing when a store has no listing
  // for it, which used to leave the page empty. A second, wider query (brand +
  // category word) gives the brand-level range something to stand on.
  const catWord = CATEGORY_WORD_EN[catHint || catKeyFor(typeAr)] ?? "";
  const raw = [qStore];
  if (brand && model) raw.push(`${brand} ${model}`);
  else if (brand) raw.push(`${brand} ${typeAr}`);
  if (brand && catWord) raw.push(`${brand} ${catWord}`);
  const queries: string[] = [];
  for (const x of raw) {
    const k = x.toLowerCase().trim();
    if (x && !queries.some((y) => y.toLowerCase().trim() === k)) queries.push(x);
    if (queries.length >= 2) break;
  }

  // A shared link has to answer quickly. Every store starts at once and the
  // lookup publishes whatever landed by the deadline, naming the ones still
  // running instead of making the user wait for the slowest store.
  // The published response must never pass 12s, and assembling the payload after
  // the race costs about a second: the stores get 9.5s, not 12.
  const LOOKUP_BUDGET_MS = 9500;
  const startedAt = Date.now();
  const deadlineAt = startedAt + LOOKUP_BUDGET_MS;
  const budgetLeft = () => Math.max(0, deadlineAt - Date.now());
  // Abort whatever is still in flight when the deadline lands: stopping to wait
  // is not the same as cancelling, and the sockets were what kept the function
  // alive past its promise.
  const ac = new AbortController();
  ACTIVE_SIGNAL = ac.signal;
  ac.signal.addEventListener("abort", () => {
    if (ACTIVE_SIGNAL === ac.signal) ACTIVE_SIGNAL = null;
  });
  setTimeout(() => ac.abort(), LOOKUP_BUDGET_MS);
  const bounded = <T,>(p: Promise<T>): Promise<T | null> =>
    Promise.race([
      p.catch(() => null),
      new Promise<null>((res) => setTimeout(() => res(null), budgetLeft())),
    ]);
  // Beauty and pharmacy retailers. They stock nothing else, so they are only
  // asked when the category is a beauty one: on a watch query they would spend
  // the time budget and return nothing.
  const catKeyJobs = catHint || catKeyFor(typeAr);
  const BEAUTY_CATS = new Set(["skincare", "haircare", "makeup", "perfume", "personalcare"]);
  const BEAUTY_STORES: { host: string; name: string }[] = [
    { host: "zynah.me", name: "زيناه" },
    { host: "shop.eva-cosmetics.com", name: "إيفا شوب" },
    { host: "deoora.com", name: "ديورا" },
    { host: "cosmoegypt.com", name: "كوزمو إيجيبت" },
    // Its suggest endpoint returns nothing, but the catalogue is readable and EGP.
    { host: "gbeauty.shop", name: "جي بيوتي" },
    // Beni Suef: suggest answers 417 (unsupported locale), products.json works.
    { host: "naturebeautyeg.com", name: "نيتشر بيوتي" },
  ];
  // WooCommerce shops need their own reader.
  // WooCommerce shops whose Arabic search returns nothing: they are asked in
  // English (the category word) instead, which is how their own catalogue is titled.
  const WOO_EN_STORES: { host: string; name: string }[] = [
    { host: "10point8.com", name: "10.8" },
    { host: "divabeautys.com", name: "ديفا بيوتي" },
  ];
  const WOO_STORES: { host: string; name: string }[] = [
    // Port Said: WooCommerce Store API, EGP major units, matches Arabic queries.
    { host: "7lzone.com", name: "حلزونة بورسعيد" },
    // Kafr El-Sheikh: EGP, currency_minor_unit 0, Arabic queries only.
    { host: "procare-eg.com", name: "بروكير" },
    // Beni Suef: EGP, currency_minor_unit 0.
    { host: "safwastore-eg.com", name: "عطارة الصفوة" },
    // Luxor. WordPress/Woo; its DNS does not resolve from every network, so the
    // live payload decides whether it contributes.
    { host: "nodystors.com", name: "نودي ستور" },
    // Nationwide pharmacy chain: WooCommerce Store API, EGP in minor units.
    { host: "gardeniapharmacies.com", name: "جاردينيا" },
    { host: "draser.online", name: "صيدليات د. آسر" },
    // Tanta / Delta, WooCommerce Store API with EGP minor units.
    // صيدلية وان moved out of this list: its store API answers in 16-32s, past
    // the deadline, so it is served from a daily catalogue (onePharmacySearch).
    { host: "af-pharmacy.com", name: "صيدليات د. أحمد فتحي" },
    { host: "ebrampharmacies.com", name: "صيدليات د. إبرام" },
    { host: "eldawaelmasry.com", name: "الدواء المصري" },
    { host: "elmahalawystores.com", name: "المحلاوي ستورز" },
  ];
  // Smaller Egyptian beauty shops. Their whole catalogue is too heavy to pull on
  // every lookup, so they are read through their own search endpoint instead.
  const SUGGEST_STORES: { host: string; name: string }[] = [
    { host: "koreanbloomeg.com", name: "كوريان بلوم" },
    { host: "koreangloweg.com", name: "كوريان جلو" },
    { host: "miolora.com", name: "ميولورا" },
    { host: "skinpopeg.com", name: "سكين بوب" },
    { host: "yourdoctor-eg.com", name: "يور دكتور" },
    { host: "bloompharmacy.com", name: "بلوم فارماسي" },
    { host: "feryandlola.com", name: "فيري آند لولا" },
    { host: "refectbeauty.com", name: "ريفكت بيوتي" },
    { host: "malak.eg", name: "ملاك" },
    { host: "velmira-eg.com", name: "فلميرا" },
    // Alexandria, Shopify storefront, currency EGP per its own meta.json.
    { host: "nourpharmacies.com", name: "صيدليات نور" },
    // Verified EGP on their own storefronts (cart.js currency plus a real product
    // price from the search endpoint).
    { host: "anwar.store", name: "صيدليات أنور" },
    { host: "shop.omranpharmacies.com", name: "صيدليات عمران" },
    { host: "bonbonii.com", name: "بونبوني" },
    { host: "marhbastore.com", name: "مرحبا" },
    { host: "glowegypt.com", name: "جلو كوزمتكس" },
    { host: "eg.feel22.com", name: "فيل 22" },
    // Cairo / New Cairo storefronts, EGP confirmed (meta.json currency, or cart.js).
    { host: "fast-for-cosmetics.myshopify.com", name: "FAST" },
    { host: "maqamcosmetics.com", name: "مقام كوزمتكس" },
    { host: "xoxo-eg.com", name: "XOXO بيوتي" },
    { host: "eg.lolabeauty.com", name: "لولا بيوتي" },
  ];
  // وفرلك sells wholesale. It is on trial with Ahmed, so it lives in one block:
  // delete these three lines and the store is gone from every query.
  const WHOLESALE_STORES: { host: string; name: string }[] = [
    { host: "waffarlk.com", name: "وفرلك" },
  ];

  // Some catalogues are titled in English only. Give them the Latin brand when
  // the query has one, otherwise the English category word.
  const enQuery = /[A-Za-z]/.test(queries[0])
    ? queries[0]
    : (CATEGORY_EN[catKeyJobs] || "shampoo");
  const beautyJobs = BEAUTY_CATS.has(catKeyJobs)
    ? [
        ...BEAUTY_STORES.map((b) => ({ store: b.name, p: shopifyCatalog(b.host, b.name, queries[0]) })),
        ...WOO_STORES.map((b) => ({ store: b.name, p: wooSearch(b.host, b.name, queries[0]) })),
        ...WOO_EN_STORES.map((b) => ({ store: b.name, p: wooSearch(b.host, b.name, enQuery) })),
        { store: "بيور كوزمو", p: purecosmoSearch(queries[0], "بيور كوزمو") },
        {
          store: "فارما وان",
          // Its catalogue is Arabic-titled, so a Latin brand query finds nothing.
          // Ask the Arabic type word when the first query comes back empty.
          p: (async () => {
            const first = await pharma1Search(queries[0], "فارما وان");
            if (first.length) return first;
            const arabicWord = typeAr && typeAr !== queries[0] ? typeAr : "";
            return arabicWord ? await pharma1Search(arabicWord, "فارما وان") : [];
          })(),
        },
        ...SUGGEST_STORES.map((b) => ({ store: b.name, p: shopifySuggestOrCatalog(b.host, b.name, b.host === "eg.lolabeauty.com" ? enQuery : queries[0]) })),
        { store: "صيدليات الخبيري", p: awfarSearch("demo-web.awfar.io", "صيدليات الخبيري", queries[0]) },
        { store: "الطرشوبي", p: tarshoobySearch(queries[0], "الطرشوبي") },
        { store: "صيدلية المصري", p: magentoSearch("almasrypharmacy.com", "صيدلية المصري", queries[0]) },
        { store: "وجوه", p: facesSearch(queries[0], CATEGORY_EN[catKeyJobs] ?? "", "وجوه") },
        ...WHOLESALE_STORES.map((b) => ({ store: b.name, p: wooSearch(b.host, b.name, queries[0], { wholesale: true }) })),
        {
          store: "شيفاء",
          p: (async () => {
            const viaSearch = await chefaaSearch(queries[0], "شيفاء");
            if (viaSearch.length) return viaSearch;
            return await sitemapStore(
              "chefaa.com",
              "شيفاء",
              queries[0],
              "https://chefaa.com/__sitemap__/products-eg-0.xml",
              CATEGORY_TITLE_RE[catKeyJobs] ?? null,
            );
          })(),
        },
      ]
    : [];
  // The general list is asked on every lookup, so a shop that sells watches and
  // lighters has to be gated by category or it answers beauty queries with its own
  // catalogue. GC ستورز is a watch and Zippo shop and was never beauty; it became
  // the cheapest "price" for a toothpaste search because nothing stopped it being
  // asked. A specialist is asked only for the category it sells, and for a query
  // whose type we could not read at all ("other"), where narrowing would be a guess.
  const catAll = catKeyJobs;
  const TECH_CATS = new Set(["phone", "laptop", "tablet", "headphones", "appliance", "watch"]);
  const askTech = TECH_CATS.has(catAll) || catAll === "other";
  const askWatch = catAll === "watch" || catAll === "other";
  let onePharmacyIn = true;
  const onePharmacyJob = async (): Promise<Offer[]> => {
    const cat = await onePharmacyCatalog();
    if (!cat) {
      onePharmacyIn = false;
      return [];
    }
    return onePharmacyMatch(cat, queries[0]);
  };
  const jobs: { store: string; p: Promise<Offer[]> }[] = [
    ...beautyJobs,
    { store: ONE_PHARMACY.name, p: onePharmacyJob() },
    ...queries.map((x) => ({ store: "نون", p: noonSearch(x) })),
    ...queries.map((x) => ({ store: "أمازون مصر", p: amazonSearch(x) })),
    { store: "جوميا", p: jumiaSearch(queries[0]) },
    ...queries.map((x) => ({ store: "دريم 2000", p: dreamSearch(x) })),
    ...queries.map((x) => ({ store: "مكتبة ستور", p: maktabaSearch(x) })),
    ...(askTech ? [{ store: "تك هب", p: shopifySuggest("techub.com.eg", "تك هب", queries[0]) }] : []),
    ...(askTech ? [{ store: "توشيبا مصر", p: shopifyCatalog("toshiba-egypt.myshopify.com", "توشيبا مصر", queries[0]) }] : []),
    ...(askWatch ? [{ store: "GC ستورز", p: shopifyCatalog("gcshopeg.com", "GC ستورز", queries[0]) }] : []),
    ...(askWatch ? [{ store: "عزام ووتشز", p: shopifyCatalog("azzamwatches.com", "عزام ووتشز", queries[0]) }] : []),
  ];
  const landed: Offer[] = [];
  const answered = new Set<string>();
  for (const j of jobs) {
    j.p.then((v) => {
      landed.push(...v);
      answered.add(j.store);
    }).catch(() => {
      answered.add(j.store);
    });
  }
  await Promise.race([
    Promise.all(jobs.map((j) => j.p)).then(() => undefined),
    new Promise((res) => setTimeout(res, budgetLeft())),
  ]);
  const slowStores = [...new Set(jobs.filter((j) => !answered.has(j.store)).map((j) => j.store))];
  const excludedStores = onePharmacyIn ? [] : [ONE_PHARMACY.name];
  let offers = landed;

  const seen = new Set<string>();
  offers = offers.filter((o) => {
    const k = o.url;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // Read the seller off the product page for the cheapest few, before any pool is
  // chosen, so the first-party preference works on facts instead of guesses.
  // Amazon's product pages do not print the seller in the HTML at all, so asking
  // them costs a megabyte and a second per page and answers nothing. Only Noon
  // pages are worth reading.
  const cheapestFew = [...offers]
    .sort((a, b) => a.price - b.price)
    .filter((o) => o.url.includes("noon.com"))
    .slice(0, 5);
  await bounded(
    Promise.all(
      cheapestFew.map(async (o) => {
        const s = await sellerFor(o.url);
        if (!s) return;
        o.seller = s.name;
        o.seller_rating = s.rating;
        o.seller_ratings = s.ratings;
        o.seller_type = s.first ? "first_party" : "marketplace";
      }),
    ),
  );

  // A range built on one store is not a market. If fewer than two stores
  // answered with enough offers, ask the silent ones once more before deciding.
  const countByStore = () => {
    const m = new Map<string, number>();
    for (const o of offers) m.set(o.store, (m.get(o.store) ?? 0) + 1);
    return m;
  };
  let storeCounts = countByStore();
  // Boutique stores do not count as "a market": a range built only from them is
  // exactly the case the retry exists to fix.
  const specialistNames = new Set(Object.keys(SPECIALIST_STORE_CATEGORIES));
  const healthyStores = () =>
    [...storeCounts.entries()].filter(([st, c]) => c >= 5 && !specialistNames.has(st)).length;
  if (healthyStores() < 2 && budgetLeft() > LOOKUP_BUDGET_MS / 2) {
    const retries: Promise<Offer[]>[] = [];
    if ((storeCounts.get("نون") ?? 0) === 0) retries.push(noonSearch(q));
    if ((storeCounts.get("أمازون مصر") ?? 0) === 0) retries.push(amazonSearch(q));
    if ((storeCounts.get("دريم 2000") ?? 0) === 0) retries.push(dreamSearch(q));
    if ((storeCounts.get("مكتبة ستور") ?? 0) === 0) retries.push(maktabaSearch(q));
    if ((storeCounts.get("تك هب") ?? 0) === 0) retries.push(shopifySuggest("techub.com.eg", "تك هب", q));
    if ((storeCounts.get("GC ستورز") ?? 0) === 0) retries.push(shopifyCatalog("gcshopeg.com", "GC ستورز", q));
    if ((storeCounts.get("عزام ووتشز") ?? 0) === 0) retries.push(shopifyCatalog("azzamwatches.com", "عزام ووتشز", q));
    for (const b of BEAUTY_STORES) {
      if (BEAUTY_CATS.has(catKeyFor(typeAr)) && (storeCounts.get(b.name) ?? 0) === 0) {
        retries.push(shopifyCatalog(b.host, b.name, q));
      }
    }
    for (const b of WOO_STORES) {
      if (BEAUTY_CATS.has(catKeyFor(typeAr)) && (storeCounts.get(b.name) ?? 0) === 0) {
        retries.push(wooSearch(b.host, b.name, q));
      }
    }
    for (const b of WOO_EN_STORES) {
      if (BEAUTY_CATS.has(catKeyFor(typeAr)) && (storeCounts.get(b.name) ?? 0) === 0) {
        retries.push(wooSearch(b.host, b.name, enQuery));
      }
    }
    if ((storeCounts.get("بيور كوزمو") ?? 0) === 0 && BEAUTY_CATS.has(catKeyFor(typeAr))) {
      retries.push(purecosmoSearch(q, "بيور كوزمو"));
    }
    if ((storeCounts.get("فارما وان") ?? 0) === 0 && BEAUTY_CATS.has(catKeyFor(typeAr))) {
      retries.push(pharma1Search(q, "فارما وان"));
    }
    for (const b of SUGGEST_STORES) {
      if (BEAUTY_CATS.has(catKeyFor(typeAr)) && (storeCounts.get(b.name) ?? 0) === 0) {
        retries.push(shopifySuggest(b.host, b.name, q));
      }
    }
    if (retries.length) {
      const extra = (await bounded(Promise.all(retries)))?.flat() ?? [];
      const seenUrls = new Set(offers.map((o) => o.url));
      for (const o of extra) {
        if (seenUrls.has(o.url)) continue;
        seenUrls.add(o.url);
        offers.push(o);
      }
      storeCounts = countByStore();
    }
  }
  // Stores we asked and heard nothing from: the card says so instead of
  // presenting a partial market as the whole one.
  const STORE_SOURCE: Record<string, string> = {
    "نون": "noon",
    "أمازون مصر": "amazon",
    "دريم 2000": "dream2000",
    "مكتبة ستور": "maktabastore",
    "تك هب": "techub",
    "GC ستورز": "gcshopeg",
    "توشيبا مصر": "toshiba-egypt",
    "عزام ووتشز": "azzamwatches",
    "جوميا": "jumia",
    "زيناه": "zynah",
    "إيفا شوب": "eva-cosmetics",
    "ديورا": "deoora",
    "كوزمو إيجيبت": "cosmoegypt",
    "10.8": "10point8",
    "كوريان بلوم": "koreanbloomeg",
    "كوريان جلو": "koreangloweg",
    "ميولورا": "miolora",
    "سكين بوب": "skinpopeg",
    "يور دكتور": "yourdoctor-eg",
    "بلوم فارماسي": "bloompharmacy",
    "فيري آند لولا": "feryandlola",
    "ريفكت بيوتي": "refectbeauty",
    "ملاك": "malak",
    "فلميرا": "velmira-eg",
    "شيفاء": "chefaa",
    "صيدليات الخبيري": "awfar-khabiry",
  };
  const unreachableStores = Object.entries(STORE_SOURCE)
    .filter(([, src]) => (sourceStats[src] as { ok?: boolean } | undefined)?.ok === false)
    .map(([store]) => store);
  const partial = healthyStores() < 2 || slowStores.length > 0;

  // A store that answers a query with its whole catalogue is not answering the
  // query. Compare scripts, not languages: an Arabic query against a store whose
  // titles are Latin is a legitimate English catalogue and is kept, and a Latin
  // query against Arabic titles is the same case mirrored. But when a store's
  // titles are in the query's own script and none of them contains a single word
  // of it, the store echoed itself back and its offers are dropped.
  {
    const qScript = /[\u0600-\u06FF]/.test(q) ? "ar" : "latin";
    const nrmTok = (x: string) =>
      x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    const qToks = tokens(q).map(nrmTok).filter(Boolean);
    if (qToks.length) {
      const byStore = new Map<string, Offer[]>();
      for (const o of offers) {
        const a = byStore.get(o.store);
        if (a) a.push(o); else byStore.set(o.store, [o]);
      }
      // Only the stores that proved by test that they answer any term with their
      // own catalogue are judged this way. Applying the token test to every store
      // costs real coverage: a perfume shop's titles say «بارفان» and «أو دو
      // تواليت», never «عطر», and the query is right even when the word is absent.
      const ECHO_STORES = new Set(["فلميرا", "جلو كوزمتكس", "صيدليات عمران", "زيناه", "عزام ووتشز"]);
      const echo: string[] = [];
      for (const [store, list] of byStore) {
        if (!ECHO_STORES.has(store)) continue;
        const hasAr = list.some((o) => /[\u0600-\u06FF]/.test(o.title));
        const hasLat = list.some((o) => /[A-Za-z]/.test(o.title));
        const titleScript = hasAr ? "ar" : hasLat ? "latin" : "";
        if (!titleScript || titleScript !== qScript) continue;
        const hit = list.some((o) => { const h = nrmTok(o.title); return qToks.some((t) => h.includes(t)); });
        if (!hit) echo.push(store);
      }
      if (echo.length) {
        const gone = new Set(echo);
        offers = offers.filter((o) => !gone.has(o.store));
      }
    }
  }

  const total = offers.length;

  // A brand no returned title mentions means the wider "brand + category" query
  // did the work, and its results are about the category, not the thing someone
  // asked for. Stores differ in how literally they search: GC ستورز (a watch and
  // Zippo shop) answers any term with its own catalogue, so an unrelated string
  // became a "brand" and its 2,540 EGP watch showed up as the cheapest price for
  // a toothpaste search. Nothing matched the brand, so nothing is published.
  if (brand && total) {
    const norm = (x: string) =>
      x.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, "");
    const bt = tokens(brand).map(norm).filter(Boolean);
    if (bt.length && !offers.some((o) => { const h = norm(o.title); return bt.some((b) => h.includes(b)); })) {
      return {
        offers: [], low: null, high: null, median: null, byStore: [],
        brandFallback: false, modelHits: 0, categoryInferred: null, sellerNote: null,
        storeConflict: false, mainStore: null, count: 0, total: 0,
        dropped: total, droppedAccessory: 0, droppedMismatch: total,
        cheapest: null, priceSanity: null, specialistStores: [],
        unreachableStores, excludedStores, slowStores, partial: true, noMatch: true,
      } as any;
    }
  }

  let kept: Offer[], droppedAccessory: number, droppedMismatch: number;
  if (arabicAnswer && !brand && !model) {
    kept = offers.filter((o) => !ACCESSORY_RE.test(o.title.toLowerCase()));
    droppedAccessory = total - kept.length;
    droppedMismatch = 0;
  } else {
    ({ kept, droppedAccessory, droppedMismatch } = relevant(offers, brand, model));
  }

  // Brand-level ranges: keep only offers whose title names the category.
  if (!model) {
    const re = CATEGORY_TITLE_RE[catKeyFor(typeAr)] ?? null;
    if (re) {
      const before = kept.length;
      const catKey0 = catKeyFor(typeAr);
      const filtered = kept.filter((o) => re.test(o.title) || storeCategoryTrust(o.store, catKey0));
      if (filtered.length >= 3) {
        droppedMismatch += before - filtered.length;
        kept = filtered;
      }
    }
  }

  // The headline range comes from the platform's own stock (sold by Noon itself).
  // Marketplace sellers only join when first-party coverage is thin, and strong
  // ratings are the bar; anything we cannot attribute stays out of the headline.
  const WIDEN_NOTE = "زودنا بائعين بتقييم عالي لأن عروض المتجر نفسه قليلة";
  const UNKNOWN_NOTE = "بائع بعض العروض دي مش معروف عندنا، فخد بالك واتأكد من البائع";
  const firstParty = kept.filter((o) => o.seller_type === "first_party");
  const strongMarket = kept.filter(
    (o) => o.seller_type === "marketplace" && (o.seller_rating ?? 0) >= 4 && (o.seller_ratings ?? 0) >= 20,
  );
  const unattributed = kept.filter((o) => !o.seller_type || o.seller_type === "unknown");

  // The pool has to stay representative. Reading sellers off a handful of
  // product pages must not shrink the range to those few offers, so widening is
  // driven by how much of the market is still missing, not by a count of three.
  const dedupe = (list: Offer[]) => {
    const seen = new Set<string>();
    return list.filter((o) => (seen.has(o.url) ? false : (seen.add(o.url), true)));
  };
  const floor = Math.max(8, Math.ceil(kept.length * 0.3));
  let pool = dedupe(firstParty);
  if (pool.length < floor) pool = dedupe([...pool, ...strongMarket]);
  if (pool.length < floor) pool = dedupe([...pool, ...unattributed]);

  // The note is derived from the pool that was actually used, never from the
  // branch that picked it, so the label always matches the numbers.
  let sellerNote: string | null = null;
  const fpInPool = pool.filter((o) => o.seller_type === "first_party").length;
  const mkInPool = pool.filter((o) => o.seller_type === "marketplace").length;
  const unkInPool = pool.filter((o) => !o.seller_type || o.seller_type === "unknown").length;
  if (fpInPool < 3) {
    if (mkInPool > 0) sellerNote = WIDEN_NOTE;
    else if (unkInPool > 0) sellerNote = UNKNOWN_NOTE;
  }
  if (pool.length === 0 && kept.length > 0) {
    sellerNote = "العروض اللي لقيناها من بائعين على المتجر بتقييم منخفض، فمش بنحسبها في النطاق";
  }

  if (pool.length === 0 && brand) {
    const bt = tokens(brand);
    pool = offers.filter((o) => !ACCESSORY_RE.test(o.title.toLowerCase()) && bt.some((b) => hasToken(o.title.toLowerCase(), b)));
  }

  // If nothing matched the model, fall back to the brand so the page never shows
  // an empty card when the stores simply have no listing for that exact model.
  let brandFallback = false;
  if (pool.length === 0 && brand) {
    const bt = tokens(brand);
    const alt = offers.filter((o) => !ACCESSORY_RE.test(o.title.toLowerCase()) && bt.some((b) => hasToken(o.title.toLowerCase(), b)));
    if (alt.length) {
      pool = alt;
      brandFallback = true;
    }
  }

  // Whatever pool we ended up with, a known category must still show up in the
  // title: a Casio calculator is not a Casio watch.
  const catRe = CATEGORY_TITLE_RE[catKeyFor(typeAr)] ?? null;
  if (catRe) {
    const catKey1 = catKeyFor(typeAr);
    const typed = pool.filter((o) => catRe.test(o.title) || storeCategoryTrust(o.store, catKey1));
    if (typed.length >= 3) {
      droppedMismatch += pool.length - typed.length;
      pool = typed;
    }
  }

  // No category given (a typed search that skipped the type row): do not mix
  // calculators into a watch range. Keep the dominant category in the pool and
  // say so on the card, instead of silently blending product types.
  let categoryInferred: string | null = null;
  if (!catRe && pool.length >= 6) {
    const counts = new Map<string, number>();
    for (const o of pool) {
      for (const [k, re] of Object.entries(CATEGORY_TITLE_RE)) {
        if (re.test(o.title)) counts.set(k, (counts.get(k) ?? 0) + 1);
      }
    }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= Math.max(3, Math.ceil(pool.length * 0.4))) {
      const re = CATEGORY_TITLE_RE[top[0]];
      const filtered = pool.filter((o) => re.test(o.title));
      if (filtered.length >= 3) {
        droppedMismatch += pool.length - filtered.length;
        pool = filtered;
        categoryInferred = top[0];
      }
    }
  }

  // A trusted specialist store never enters the headline: its prices are a
  // different market (boutique dealers), and mixing them inflates the median and
  // makes ordinary offers look suspicious. It gets its own line instead.
  const catKeyPool = catKeyFor(typeAr);
  const specialistPool = pool.filter((o) => storeCategoryTrust(o.store, catKeyPool));
  if (specialistPool.length) pool = pool.filter((o) => !storeCategoryTrust(o.store, catKeyPool));

  // How many offers in the final pool actually name the model? The level label
  // is decided by this, not by which branch produced the pool.
  const mtokens = model ? tokens(model).filter((t) => /\d/.test(t) || t.length > 3) : [];
  const modelHits = mtokens.length
    ? pool.filter((o) => mtokens.some((m) => o.title.toLowerCase().includes(m))).length
    : 0;

  // Wholesale offers are kept apart from the retail pool from here on: they are
  // shown with their own tag but never set a range, a median or a verdict.
  const wholesalePool = pool.filter((o) => o.wholesale === true);
  if (wholesalePool.length) pool = pool.filter((o) => o.wholesale !== true);
  const wholesaleOnly = !pool.length && wholesalePool.length > 0;

  // No upper-side price filter. It was built and measured on 22 Dec and taken
  // out the same hour: against «شامبو» it dropped فيل 22's Kerastase Chronologiste
  // at 2,760 (13× that shop's median) and its L'Oreal Serie Expert at 1,397, both
  // genuine premium products, while the error that motivated it (Sébium Sensitive
  // at 6,300 beside 1,100-1,200 in the same shop) sits at only 5.3× and would not
  // have been caught. A shop-level median cannot separate a premium brand from a
  // typo; that needs brand-level comparison, which is a different piece of work.
  const rejectedHigh: { store: string; title: string; price: number; store_median: number; multiple: number }[] = [];

  const prices = pool.map((o) => effPrice(o)).filter((p) => p > 0).sort((a, b) => a - b);
  if (!prices.length) {
    if (wholesaleOnly) {
      return {
        offers: wholesalePool.slice(0, 60),
        low: null, high: null, median: null, byStore: [],
        directory: DAMIETTA_DIRECTORY, directory_ar: DAMIETTA_DIRECTORY_LABEL,
        brandFallback: false, modelHits: 0, categoryInferred: null, sellerNote,
        storeConflict: false, mainStore: null, count: 0, total,
        dropped: total - wholesalePool.length, droppedAccessory, droppedMismatch,
        cheapest: null, priceSanity: null, specialistStores: [],
        unreachableStores, excludedStores, slowStores, partial: true,
        wholesaleOnly: true, wholesaleCount: wholesalePool.length,
      } as any;
    }
    return { offers: [], low: null, high: null, median: null, byStore: [], brandFallback: false, modelHits: 0, categoryInferred: null, sellerNote, storeConflict: false, mainStore: null, count: 0, total, dropped: total, droppedAccessory, droppedMismatch, cheapest: null, priceSanity: null, specialistStores: [], unreachableStores, excludedStores, slowStores, partial: true };
  }

  const groups = new Map<string, number[]>();
  for (const o of pool) {
    if (!groups.has(o.store)) groups.set(o.store, []);
    groups.get(o.store)!.push(effPrice(o));
  }
  // Where a store actually delivers. Anything not listed ships nationwide;
  // a local shop carries its own governorate so the app never offers a city
  // the shop does not serve.
  const STORE_GOV: Record<string, string> = {
    "دريم 2000": "القاهرة",
    "مكتبة ستور": "القاهرة",
    "صيدليات نور": "الإسكندرية",
  };
  const byStore = [...groups.entries()]
    .map(([store, arr]) => {
      const sorted = arr.sort((a, b) => a - b);
      return {
        store,
        gov: STORE_GOV[store] ?? "كل مصر",
        count: sorted.length,
        first_party: pool.filter((o) => o.store === store && o.seller_type === "first_party").length,
        low: Math.round(quantile(sorted, 0.25)),
        high: Math.round(quantile(sorted, 0.75)),
        median: Math.round(quantile(sorted, 0.5)),
      };
    })
    .sort((a, b) => b.count - a.count);

  const main = byStore[0] ?? { low: 0, high: 0, median: 0 };
  // When the top two stores price the same product family very differently
  // (imports vs local stock), one merged figure would be misleading.
  const second = byStore[1];
  const storeConflict = !!(
    second && main.median && second.median &&
    Math.max(main.median, second.median) / Math.min(main.median, second.median) > 1.8
  );
  // The headline range covers every store in the pool. Taking one store's range
  // while listing a cheaper offer from another store produced a card whose
  // numbers contradicted its own offer list.
  const median = Math.round(quantile(prices, 0.5));
  const low = Math.round(quantile(prices, 0.25));
  const high = Math.round(quantile(prices, 0.75));
  const sortedOffers = [...pool].sort((a, b) => effPrice(a) - effPrice(b));

  const specialistStores = (() => {
    const groups = new Map<string, number[]>();
    for (const o of specialistPool) {
      if (!groups.has(o.store)) groups.set(o.store, []);
      groups.get(o.store)!.push(o.price);
    }
    return [...groups.entries()].map(([store, ps]) => {
      const sorted = ps.slice().sort((a, b) => a - b);
      return {
        store,
        count: ps.length,
        low: Math.round(quantile(sorted, 0.25)),
        high: Math.round(quantile(sorted, 0.75)),
        median: Math.round(quantile(sorted, 0.5)),
      };
    });
  })();
  // A price far under the market is a warning in itself, not a bargain to hide.
  // Two questions, because a brand spans models and a model spans stores.
  // Model known: is this cheap for that model? Brand-level: is this cheap even
  // for the cheap end of the cheapest store that has enough offers to judge?
  const eligible = byStore.filter((st) => st.count >= 5 && st.median > 0);
  const cheapestStore = eligible.length
    ? eligible.reduce((a, b) => (b.median < a.median ? b : a))
    : null;
  const mtokens2 = model ? tokens(model).filter((t) => /\d/.test(t) || t.length > 3) : [];
  const modelPool = mtokens2.length
    ? pool.filter((o) => mtokens2.some((m) => o.title.toLowerCase().includes(m)))
    : [];
  let baseline = median;
  let basis: "model" | "store_p25" | "pool_median" = "pool_median";
  if (mtokens2.length && modelPool.length >= 3) {
    baseline = quantile(modelPool.map((o) => effPrice(o)).sort((a, b) => a - b), 0.5);
    basis = "model";
  } else if (cheapestStore) {
    baseline = cheapestStore.low;
    basis = "store_p25";
  }
  const priceSanity =
    sortedOffers[0] && baseline > 0 && effPrice(sortedOffers[0]) < baseline * 0.55
      ? {
          store: sortedOffers[0].store,
          price: effPrice(sortedOffers[0]),
          median: Math.round(baseline),
          basis,
          ratio: Math.round((effPrice(sortedOffers[0]) / baseline) * 100),
        }
      : null;

  // Per-store diagnostics: where each store's offers are lost, if they are.
  const storeDebug = (() => {
    const m = new Map<string, { fetched: number; afterRelevant: number; inPool: number }>();
    const bump = (store: string, field: "fetched" | "afterRelevant" | "inPool") => {
      if (!m.has(store)) m.set(store, { fetched: 0, afterRelevant: 0, inPool: 0 });
      m.get(store)![field] += 1;
    };
    for (const o of offers) bump(o.store, "fetched");
    for (const o of kept) bump(o.store, "afterRelevant");
    for (const o of pool) bump(o.store, "inPool");
    return [...m.entries()].map(([store, v]) => ({ store, ...v })).sort((a, b) => b.fetched - a.fetched);
  })();

  return {
    // The app shows a page of offers and lets the user raise it in settings,
    // so the payload carries more than one screenful.
    offers: [...sortedOffers, ...wholesalePool].slice(0, 60),
    low, high, median,
    wholesaleOnly: false,
    wholesaleCount: wholesalePool.length,
    byStore,
    directory: DAMIETTA_DIRECTORY,
    directory_ar: DAMIETTA_DIRECTORY_LABEL,
    brandFallback,
    modelHits,
    categoryInferred,
    sellerNote,
    storeConflict,
    mainStore: byStore[0]?.store ?? null,
    count: pool.length,
    total,
    dropped: total - pool.length - wholesalePool.length,
    droppedAccessory,
    droppedMismatch,
    cheapest: sortedOffers[0]
      ? {
          store: sortedOffers[0].store,
          price: effPrice(sortedOffers[0]),
          sticker: sortedOffers[0].price,
          bundle_qty: sortedOffers[0].bundle_qty ?? null,
          url: sortedOffers[0].url,
          title: sortedOffers[0].title,
        }
      : null,
    priceSanity,
    priceHighDropped: rejectedHigh,
    specialistStores,
    storeDebug,
    unreachableStores,
    slowStores,
    excludedStores,
    partial,
  };
}


// Two spellings of the same search must land on the same cache row: trimming,
// collapsing spaces and dropping tatweel/harakat changes nothing about what a
// store is asked, only whether the answer is already here.
function cacheNorm(s: string) {
  return String(s ?? "").replace(/[\u0640\u064B-\u0652\u0670]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

async function priceRange(q: string, brand: string, model: string, typeAr: string, catKeyHint = "") {
  const key = `v107:price:${cacheNorm(q)}|${cacheNorm(brand)}|${cacheNorm(model)}|${cacheNorm(typeAr)}|${catKeyHint}`;
  const hit = await cacheGet<Awaited<ReturnType<typeof priceRangeRaw>>>(key, PRICE_TTL_MS);
  if (hit) return hit;
  const fresh = await priceRangeRaw(q, brand, model, typeAr, catKeyHint);
  if (fresh.count > 0) await cachePut(key, fresh);
  return fresh;
}

// ---------- checklists ----------

const CHECKLISTS: Record<string, string[]> = {
  watch: [
    "قارن وزن الساعة: الأصلي تقيل ومتوازن، التقليد خفيف أوي.",
    "بص على علبة الساعة والكتالوج والضمان: كرت ضمان معتمد باسم الوكيل ورقم سيريال مطبوع.",
    "اقرا رقم الموديل على ظهر الساعة وقارنه بالصورة الرسمية على موقع البراند.",
    "جرّب كل الزراير والتاريخ والعقارب: الأصلي حركته ناعمة ومظبوطة.",
    "شوف التشطيب: حواف الاستانلس ناعمة، مفيش زوايا حادة ولا لحام باين.",
    "اسأل البايع: بضمان وكيل ولا ضمان محل؟ والاستبدال خلال كام يوم؟",
  ],
  phone: [
    "اتأكد من الـ IMEI في الجهاز (*#06#) ومقارنته بالعلبة والفاتورة.",
    "افتح إعدادات الضمان/الحالة في النظام وشوف تاريخ أول تشغيل.",
    "جرّب الكاميرا والشاشة والسماعات واللمس قبل ما تدفع.",
    "اتأكد إن الجهاز جديد مش مجدد (Refurbished) ولا مستعمل بإعادة تغليف.",
    "اطلب فاتورة ضريبية باسمك وضمان محلي معتمد.",
    "قارن سعر السوق قبل الشراء: فرق كبير أوي في السعر علامة خطر.",
  ],
  headphones: [
    "جرّب الصوت على أقصى درجة: مفيش تشويش ولا طقطقة.",
    "اتأكد من الـ Serial Number في التطبيق الرسمي للبراند.",
    "شوف خامة الجلد والإسفنج وحواف الخياطة.",
    "جرّب عزل الضوضاء ووضع الشفافية لو الموديل بيدعمها.",
    "اتأكد من الشاحن الأصلي ومدة الضمان.",
  ],
  shoes: [
    "قارن المقاس بمقاسك الحقيقي: الجزم الأصلية بتختلف عن التقليد في العرض.",
    "شوف الخياطة والغراء: مفيش زيادات غراء أو خيوط سايبة.",
    "اتأكد من الكود على اللسان والعلبة إنهم متطابقين.",
    "بص على النعل: خامة مرنة ومرنة بشكل متساوي.",
    "اسأل هل السعر شامل الضريبة وهل فيه استبدال للمقاس.",
  ],
  bag: [
    "شوف الخياطة على الأطراف وحواف الجلد.",
    "اتأكد من الأزرار والسحابات: ثقيلة وبتقفل بثبات.",
    "بص على اللوجو: الحروف مظبوطة ومسافات متساوية.",
    "اتأكد من السيريال/الكارت المرفق بالمنتج.",
    "قارن خامة البطانة الداخلية بالصور الرسمية.",
  ],
  perfume: [
    "اتأكد من السيريال على العلبة والزجاجة إنهم متطابقين.",
    "شوف سبراي البخاخة: بخة ناعمة ومتساوية.",
    "اقرا تاريخ الإنتاج/الانتهاء على العلبة.",
    "اسأل هل هو تيستر ولا علبة كاملة، وسعر السوق للـ 100 مل.",
    "لو السعر أقل من نص سعر السوق، ده سبب كافي للتشكيك.",
  ],
  laptop: [
    "اتأكد من السيريال في BIOS/النظام ومقارنته بالعلبة والفاتورة.",
    "جرّب الشاشة (البكسلات الميتة) والكيبورد واللمس والمنافذ.",
    "شوف ساعات التشغيل على الهارد (SMART) لو مستعمل.",
    "اتأكد إن الشاحن أصلي بنفس الوات المطلوب.",
    "اطلب ضمان محلي وفاتورة باسمك.",
  ],
  tablet: [
    "اتأكد من السيريال ومطابقته مع العلبة.",
    "جرّب الشاشة واللمس والقلم لو مدعوم.",
    "اتأكد من سعة التخزين الفعلية من الإعدادات.",
    "اسأل هل الجهاز Cellular ولا Wi-Fi فقط.",
    "اطلب ضمان محلي معتمد.",
  ],
  appliance: [
    "اتأكد من بلد الصنع المكتوبة على الملصق الخلفي.",
    "اطلب ضمان الوكيل المحلي ومدة الضمان.",
    "اتأكد من الفولت والتردد المناسبين لمصر (220V/50Hz).",
    "جرّب الجهاز في المحل أو اطلب تجربة قبل الاستلام.",
    "قارن سعر الموديل في أكتر من محل قبل الدفع.",
  ],
  clothes: [
    "شوف خامة القماش ووزنه من الصورة المقرّبة.",
    "اتأكد من مقاسات البراند الحقيقية قبل الطلب.",
    "بص على الخياطة والملصق الداخلي (المقاس والبلد).",
    "اسأل عن سياسة الاستبدال لو المقاس مش مظبوط.",
  ],
  other: [
    "اطلب صورة إضافية من زوايا مختلفة وبارتداد (مقرّبة) على التفاصيل.",
    "اتأكد من السيريال/الكود على المنتج نفسه وليس بس على العلبة.",
    "اطلب فاتورة ضريبية وضمان مكتوب.",
    "قارن السعر بأكتر من بائع قبل الدفع.",
    "لو البايع رافض يبعت صور زيادة أو سعر أقل من السوق بكتير، خد حذرك.",
  ],
};

function buildChecklist(categoryKey: string, extra: string[] | undefined) {
  const base = CHECKLISTS[categoryKey] ?? CHECKLISTS.other;
  const merged = [...base];
  for (const e of extra ?? []) {
    const s = String(e).trim();
    if (s && !merged.some((m) => m.includes(s.slice(0, 18)))) merged.push(s);
  }
  return merged.slice(0, 9);
}


// ---------- barcode path (no AI, no quota) ----------

async function upcLookup(code: string) {
  try {
    const r = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(code)}`, {
      headers: { accept: "application/json", "user-agent": UA_DESK },
      signal: sig(12000),
    });
    if (!r.ok) return null;
    const j = await r.json();
    const it = j?.items?.[0];
    if (!it) return null;
    return {
      title: String(it.title ?? "").slice(0, 160),
      brand: String(it.brand ?? "").slice(0, 60),
      category: String(it.category ?? "").slice(0, 80),
      image: it.images?.[0] ?? null,
    };
  } catch {
    return null;
  }
}

function guessCategory(text: string): string {
  const t = text.toLowerCase();
  const map: [RegExp, string][] = [
    [/watch|clock|ساعة/, "watch"],
    [/phone|mobile|smartphone/, "phone"],
    [/headphone|earbud|earphone|speaker/, "headphones"],
    [/shoe|sneaker|boot|sandal/, "shoes"],
    [/bag|handbag|backpack|luggage/, "bag"],
    [/perfume|fragrance|cologne/, "perfume"],
    [/laptop|notebook computer/, "laptop"],
    [/tablet|ipad/, "tablet"],
    [/appliance|blender|vacuum|microwave|iron|kettle/, "appliance"],
    [/shampoo|conditioner|hair ?mask|hair ?oil|شامبو|بلسم|زيت شعر/, "haircare"],
    [/serum|moisturi[sz]er|cleanser|sunscreen|skin ?care|skincare|سيروم|مرطب|غسول|واقي شمس|بشرة/, "skincare"],
    [/makeup|mascara|lipstick|foundation|eyeshadow|eyeliner|blush|concealer|مكياج|ماسكرا|أحمر شفاه|كريم أساس/, "makeup"],
    [/deodorant|body ?wash|body ?lotion|toothpaste|صابون|لوشن|مزيل عرق/, "personalcare"],
    [/shirt|dress|jean|trouser|jacket|clothing/, "clothes"],
  ];
  for (const [re, key] of map) if (re.test(t)) return key;
  return "other";
}

async function webLookup(code: string) {
  try {
    const r = await fetch(`https://www.bing.com/search?q=${encodeURIComponent('"' + code + '"')}`, {
      headers: { "user-agent": UA_DESK, "accept-language": "en-US,en;q=0.9" },
      signal: sig(15000),
    });
    if (!r.ok) return null;
    const html = await r.text();
    const m = html.match(/<h2[^>]*>\s*<a[^>]*>([\s\S]{5,180}?)<\/a>/);
    if (!m) return null;
    const title = m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
    if (!title || title.length < 6) return null;
    return { title, brand: "", category: "", image: null };
  } catch {
    return null;
  }
}

async function barcodePath(code: string) {
  const clean = code.replace(/[^0-9A-Za-z]/g, "");
  if (clean.length < 8 || clean.length > 14) return null;
  const info = (await upcLookup(clean)) ?? (await webLookup(clean));
  const brand = info?.brand ?? "";
  const title = info?.title ?? "";
  const catKey = guessCategory(`${title} ${info?.category ?? ""}`);
  const query = [brand, title].filter(Boolean).join(" ").slice(0, 90) || clean;
  let prices = await priceRange(query, brand, "", CATEGORY_AR[catKey] ?? "");
  let infoOk = info;
  if (info && !info.brand && !prices.count) {
    infoOk = null;
    prices = await priceRange(clean, "", "", "");
  }
  return {
    analysis: {
      product_type_ar: CATEGORY_AR[catKey] ?? "منتج",
      category_key: catKey,
      brand_guess: brand || null,
      brand_confidence: infoOk ? "medium" : "low",
      model_guess: null,
      visible_signs: [],
      summary_ar: infoOk
        ? `الباركود ${clean} طلع على: ${title || brand}.`
        : `الباركود ${clean} مش مسجّل في قواعد بيانات المنتجات، ومفيش عروض مطابقة ليه. جرّب تصوّر المنتج نفسه عشان التحليل البصري.`,
      search_query: query,
      barcode: clean,
      matched_title: infoOk ? (title || null) : null,
    },
    prices: {
      currency: "EGP",
      low: prices.low,
      high: prices.high,
      median: prices.median,
      count: prices.count,
      total: prices.total,
      dropped: prices.dropped,
      cheapest: prices.cheapest,
      by_store: prices.byStore ?? [],
      wholesale_only: (prices as any).wholesaleOnly ?? false,
      wholesale_count: (prices as any).wholesaleCount ?? 0,
      directory: (prices as any).directory ?? [],
      directory_ar: (prices as any).directory_ar ?? null,
      main_store: prices.mainStore ?? null,
      offers: prices.offers,
    },
    checklist: buildChecklist(catKey, []),
    meta: { provider: "barcode", ms: 0, date: today(), barcode: clean },
  };
}

// ---------- handler ----------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  const url = new URL(req.url);

  // Snapshot writer: the daily capture runs outside the function and posts
  // dated chunks of rows here.
  // A wrong price, a wrong product, a shop that does not answer: the reporter
  // taps a reason and we store the context ourselves, so nothing personal is
  // asked of them and nothing personal is collected.
  if (req.method === "POST" && url.pathname.endsWith("/report")) {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, error: "bad json" }, 400);
    }
    const clip = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
    // A page older than v2 sends no offer context, so its report could not be
    // acted on. Tell it to refresh instead of silently storing an empty row.
    const clientV = Number(body?.v ?? 0);
    if (!(clientV >= 2)) {
      return json({ ok: false, error: "outdated", message_ar: "النسخة اللي عندك قديمة — حدّث الصفحة (اسحب لتحت) وجرّب تاني." }, 426);
    }
    const reason = clip(body?.reason, 80);
    if (!reason) return json({ ok: false, error: "reason required" }, 400);
    const priceNum = Number(body?.price);
    const row = {
      reason,
      note: clip(body?.note, 500) || null,
      query: clip(body?.query, 200) || null,
      product: clip(body?.product, 200) || null,
      price: isFinite(priceNum) && priceNum > 0 ? Math.round(priceNum * 100) / 100 : null,
      store: clip(body?.store, 120) || null,
      gov: clip(body?.gov, 60) || null,
      page: clip(body?.page, 60) || null,
      // The exact listing the person was looking at, when they reported one.
      offer_url: clip(body?.offer_url, 400) || null,
      offer_title: clip(body?.offer_title, 300) || null,
      no_context: body?.no_context === true,
    };
    try {
      const r = await sb("nazra_reports", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify(row),
      });
      if (!r.ok) return json({ ok: false, error: "store failed" }, 502);
      return json({ ok: true });
    } catch (e) {
      return json({ ok: false, error: "store failed", detail: String(e).slice(0, 80) }, 502);
    }
  }

  // One reader for both routes: the token link and the in-app code return the
  // same list, so there is a single place that decides what a report shows.
  const loadReports = async () => {
    let rows: any[] = [];
    try {
      const r = await sb("nazra_reports?select=*&order=created_at.desc&limit=200");
      rows = r.ok ? await r.json() : [];
    } catch {
      rows = [];
    }
    return {
      ok: true,
      count: rows.length,
      reports: rows.map((r) => ({
        at: String(r.created_at ?? ""),
        reason: r.reason ?? "",
        note: r.note ?? "",
        query: r.query ?? "",
        product: r.product ?? "",
        price: r.price ?? null,
        store: r.store ?? "",
        gov: r.gov ?? "",
        page: r.page ?? "",
      })),
    };
  };

  // The reports as JSON. The readable page lives on the site and reads this.
  if (req.method === "GET" && url.pathname.endsWith("/reports")) {
    // Read-only token, separate from the snapshot writer so a leaked reports
    // link cannot write anything.
    const expected = Deno.env.get("REPORTS_TOKEN") ?? "REPORTS_TOKEN_VALUE_REDACTED";
    if ((url.searchParams.get("token") ?? "") !== expected) {
      return new Response("forbidden", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    return json(await loadReports());
  }

  // The in-app route: a code typed once on his own phone. It is checked here,
  // never in the page, and a wrong code gets the same plain answer every time.
  if (req.method === "POST" && url.pathname.endsWith("/admin/reports")) {
    let body: any = {};
    try {
      body = await req.json();
    } catch {
      return json({ ok: false, error: "bad json" }, 400);
    }
    const expected = Deno.env.get("ADMIN_CODE") ?? "ADMIN_CODE_VALUE_REDACTED";
    const given = String(body?.code ?? "").trim();
    let diff = given.length === expected.length ? 0 : 1;
    for (let i = 0; i < expected.length; i++) {
      diff |= (given.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
    }
    if (diff !== 0) {
      await new Promise((r) => setTimeout(r, 450));
      return json({ ok: false, error: "bad code" }, 401);
    }
    return json(await loadReports());
  }

  if (req.method === "POST" && url.pathname.endsWith("/snapshot")) {
    // Random admin token for the capture job; the secret can override it.
    const expected = Deno.env.get("SNAPSHOT_TOKEN") ?? "SNAPSHOT_TOKEN_VALUE_REDACTED";
    const token = req.headers.get("x-snapshot-token") ?? "";
    if (!expected || token !== expected) return json({ error: "forbidden" }, 403);
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: "bad json" }, 400);
    }
    const chunk = Number(body?.chunk ?? 0);
    const rows = (Array.isArray(body?.rows) ? body.rows : [])
      .map((r: any) => ({
        name: String(r.name ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
        price: Number(r.price),
        url: String(r.url ?? "").slice(0, 300),
        category: String(r.category ?? "").slice(0, 80),
      }))
      .filter((r: any) => r.name && r.url && isFinite(r.price) && r.price > 0);
    if (!rows.length) return json({ stored: 0 });
    await cachePut(`snap:chefaa:${chunk}`, { captured_at: new Date().toISOString(), rows });
    return json({ stored: rows.length, chunk });
  }

  if (req.method === "GET" && url.pathname.endsWith("/status")) {
    const rows = [];
    for (const p of PROVIDERS) {
      const used = p.key ? await usedToday(p.id) : null;
      rows.push({
        provider: p.id,
        configured: Boolean(p.key),
        model: p.model,
        daily_limit: p.daily,
        used_today: used,
        remaining: used === null ? null : Math.max(0, p.daily - used),
      });
    }
    const configured = rows.filter((r) => r.configured);
    const pool = await devicePoolToday();
    return json({
      date: today(),
      devices_today: pool.devices,
      analyses_today: pool.analyses,
      device_daily_limit: DEVICE_DAILY,
      sources: sourceStats,
      providers: rows,
      total_daily_cap: configured.reduce((s, r) => s + r.daily_limit, 0),
      total_remaining: configured.reduce((s, r) => s + (r.remaining ?? 0), 0),
    });
  }

  // No photo, no vision call: a typed model or brand goes straight to the price search.
  // Temporary diagnostics: which Egypt price sources can this runtime read at all?
  if (req.method === "GET" && url.pathname.endsWith("/probe")) {
    const UA_M = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    const targets: [string, string, string][] = [
      ["noon-html-mobile", "https://www.noon.com/egypt-en/search/?q=casio%20watch", UA_M],
      ["noon-svc", "https://www.noon.com/_svc/catalog/api/v3/u/search?q=casio%20watch&limit=10", UA_M],
      ["jumia-mobile", "https://www.jumia.com.eg/catalog/?q=casio%20watch", UA_M],
      ["btech", "https://btech.com/en/catalogsearch/result/?q=casio%20watch", UA_DESK],
      ["2b", "https://2b.com.eg/en/catalogsearch/result/?q=casio%20watch", UA_DESK],
      ["elaraby", "https://www.elarabygroup.com/en/catalogsearch/result/?q=casio", UA_DESK],
      ["rayashop", "https://www.rayashop.com/eg/en/catalogsearch/result/?q=casio", UA_DESK],
      ["amazon", "https://www.amazon.eg/s?k=casio%20watch", UA_DESK],
    ];
    const testUrl = url.searchParams.get("url");
    if (testUrl) {
      const s = await sellerFor(testUrl);
      let info: Record<string, unknown>;
      try {
        const rr = await fetch(testUrl, {
          headers: { "user-agent": testUrl.includes("noon.com") ? UA_MOBILE : UA_DESK, accept: "text/html", "accept-language": "en-EG,en;q=0.9" },
          signal: sig(12000),
        });
        const tt = await rr.text();
        info = {
          status: rr.status,
          bytes: tt.length,
          plainSeller: tt.includes('"seller":{"@type"'),
          escSeller: tt.includes('\\"seller\\":{\\"@type\\"'),
          soldBy: tt.includes("Sold by"),
          amazonSellerId: tt.includes("sellerProfileTriggerId"),
        };
      } catch (e) {
        info = { err: String(e).slice(0, 90) };
      }
      return json({ seller: s, info });
    }
    const rows = await Promise.all(
      targets.map(async ([name, u, ua]) => {
        try {
          const r = await fetch(u, { headers: { "user-agent": ua, accept: "text/html,application/json", "accept-language": "en-EG,en;q=0.9" }, signal: sig(15000) });
          const t = await r.text();
          return { name, status: r.status, bytes: t.length, egp: (t.match(/EGP/g) || []).length, cards: (t.match(/plp-product-box|<article|product-item/g) || []).length, head: t.slice(0, 70).replace(/\s+/g, " ") };
        } catch (e) {
          return { name, err: String(e).slice(0, 80) };
        }
      }),
    );
    return json({ probe: rows });
  }

  if (req.method === "POST" && url.pathname.endsWith("/lookup")) {
    let b: any;
    try {
      b = await req.json();
    } catch {
      return json({ error: "الطلب مش سليم" }, 400);
    }
    const q = String(b?.q ?? "").trim().slice(0, 80);
    if (q.length < 2) return json({ error: "اكتب اسم البراند أو الموديل" }, 400);
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
    if (!(await ipAllowed(ip, 200))) return json({ error: "وصلت للحد اليومي من البحث. جرّب تاني بكره." }, 429);

    const started = Date.now();
    const catKey = CATEGORY_AR[b?.category] ? String(b.category) : guessCategory(q);
    const typeAr = CATEGORY_AR[catKey] ?? "منتج";
    const typeEn = CATEGORY_EN[catKey] ?? "";
    const words = q.split(/\s+/);
    // "Casio EF-312D" reads as brand + model; a single word is a brand-level lookup.
    const hasModel = words.length > 1 && /\d/.test(words.slice(1).join(" "));
    // The brand is the first word that is not a product-type word: taking the
    // whole query as the brand let the type word qualify every listing, and an
    // Arabic query like "غسالة توشيبا" starts with the type, not the brand.
    const TYPE_STOP = /^(غسالة|ساعة|ساعات|موبايل|تليفون|تلفزيون|سماعة|سماعات|لابتوب|تابلت|مكنسة|ثلاجة|بوتاجاز|مروحة|تكييف|مكيف|حاسبة|شامبو|بلسم|سيروم|كريم|ماسك|غسول|تونر|لوشن|عطر|مكياج|ماسكرا|أحمر|احمر|مزيل|صابون|زيت|شاور|واقي|watch|watches|phone|headphones|earbuds|laptop|tablet|washing|machine|tv|calculator|refrigerator|shampoo|conditioner|serum|cream|mask|cleanser|toner|lotion|perfume|makeup|mascara|lipstick|foundation|deodorant|soap)$/i;
    let brand = words.find((w) => !TYPE_STOP.test(w)) ?? words[0];
    // A two-letter brand word ("La Roche Posay") leaves no usable token once
    // short tokens are dropped, and an empty token list turns the brand filter
    // off entirely, which is how face creams got into a sunscreen range.
    if (brand.replace(/[^\p{L}]/gu, "").length <= 2 && words.length > 1) brand = words.slice(0, 2).join(" ");
    const model = hasModel ? words.slice(1).join(" ") : "";
    const prices = await priceRange(q, brand, model, typeAr, catKey);
    const level: "model" | "brand" = hasModel && prices.modelHits >= 3 ? "model" : "brand";
    return json({
      source: "manual",
      analysis: {
        product_type_ar: typeAr,
        category_key: catKey,
        brand_guess: brand || null,
        brand_confidence: "high",
        model_guess: model || null,
        model_confidence: hasModel ? "high" : "none",
        model_pinned: hasModel,
        visible_signs: [],
        summary_ar: "",
        search_query: q,
      },
      prices: {
        currency: "EGP",
        low: prices.low,
        high: prices.high,
        median: prices.median,
        count: prices.count,
        total: prices.total,
        dropped: prices.dropped,
        dropped_accessory: prices.droppedAccessory,
        dropped_mismatch: prices.droppedMismatch,
        cheapest: prices.cheapest,
        by_store: prices.byStore ?? [],
      wholesale_only: (prices as any).wholesaleOnly ?? false,
      wholesale_count: (prices as any).wholesaleCount ?? 0,
      directory: (prices as any).directory ?? [],
      directory_ar: (prices as any).directory_ar ?? null,
        main_store: prices.mainStore ?? null,
        level,
        label_ar: level === "brand" ? BRAND_LEVEL_NOTE : null,
        store_conflict: prices.storeConflict === true,
        store_note_ar: prices.storeConflict === true
          ? "المتاجر بتختلف في السعر بشكل كبير — بص على سعر كل متجر قبل ما تقرر"
          : null,
        seller_note_ar: prices.sellerNote ?? null,
      price_sanity: (prices as any).priceSanity ?? null,
      price_high_dropped: (prices as any).priceHighDropped ?? [],
      price_high_dropped: (prices as any).priceHighDropped ?? [],
      specialist_stores: (prices as any).specialistStores ?? [],
      unreachable_stores: (prices as any).unreachableStores ?? [],
      unreachable_ar: ((prices as any).unreachableStores ?? []).length
        ? `مقدرناش نوصل: ${((prices as any).unreachableStores as string[]).join("، ")}`
        : null,
      excluded_stores: (prices as any).excludedStores ?? [],
      excluded_ar: ((prices as any).excludedStores ?? []).length
        ? `مش داخلة المقارنة النهاردة: ${((prices as any).excludedStores as string[]).join("، ")}`
        : null,
      slow_stores: (prices as any).slowStores ?? [],
      store_debug: (prices as any).storeDebug ?? [],
      partial: (prices as any).partial === true,
      partial_ar: (prices as any).partial === true
        ? (((prices as any).slowStores ?? []) as string[]).length
          ? `نطاق جزئي — لسه بيرد: ${((prices as any).slowStores as string[]).join("، ")}`
          : "النطاق ده من متجر واحد بس، فخد بالك إنه مش السوق كله"
        : null,
      price_sanity_ar: (prices as any).priceSanity
        ? `سعر أقل من السوق بشكل كبير: أرخص عرض عند ${(prices as any).priceSanity.store} بـ ${Math.round((prices as any).priceSanity.price)} جنيه، والوسيط ${Math.round((prices as any).priceSanity.median)} جنيه — وده في نفسه علامة خطر`
        : null,
      category_inferred: (prices as any).categoryInferred ?? null,
      category_note_ar: (prices as any).categoryInferred
        ? `حصرنا النطاق على ${CATEGORY_AR[(prices as any).categoryInferred] ?? "نوع واحد"} عشان مفيش نوع محدد`
        : null,
        unavailable: prices.total === 0,
        no_match: (prices as any).noMatch === true,
        unavailable_ar: (prices as any).noMatch === true
          ? "مفيش نتائج للبحث ده — جرّب اسم منتج أو براند."
          : prices.total === 0 ? "الأسعار مش متاحة دلوقتي، جرّب تاني بعد دقيقة" : null,
        offers: prices.offers,
      },
      checklist: buildChecklist(catKey, []),
      meta: { provider: "lookup", vision_used: false, ms: Date.now() - started, date: today() },
    });
  }

  if (req.method === "POST" && url.pathname.endsWith("/barcode")) {
    let b: any;
    try {
      b = await req.json();
    } catch {
      return json({ error: "الطلب مش سليم" }, 400);
    }
    const started = Date.now();
    const out = await barcodePath(String(b?.code ?? ""));
    if (!out) return json({ error: "الباركود مش مقروء" }, 400);
    out.meta.ms = Date.now() - started;
    return json(out);
  }

// Prices are recomputed on every request: the vision reading is worth caching for
// a month, a price is not, so a repeat photo never shows last month's range.
async function priceSection(a: any) {
  const brand = (a.brand_guess ?? "").trim();
  const rawModel = (a.model_guess ?? "").trim();
  const modelConf = String(a.model_confidence ?? "none").toLowerCase();
  const pinned = !!rawModel && modelConf === "high" && /\d/.test(rawModel) && !/[\u0600-\u06FF]/.test(rawModel);
  const model = pinned ? rawModel : "";
  const typeAr = (a.product_type_ar ?? "").trim();
  const catKey = a.category_key ?? "other";
  const typeEn = CATEGORY_EN[catKey] ?? "";
  // Egyptian beauty catalogues are titled in Arabic, so the search word a store
  // receives has to be Arabic too. The English key is an internal filter value
  // and never goes out in a query.
  const TYPE_WORD_AR: Record<string, string> = {
    skincare: "كريم",
    haircare: "شامبو",
    makeup: "ميك أب",
    perfume: "عطر",
    personalcare: "مزيل عرق",
  };
  const typeWord = TYPE_WORD_AR[catKey] ?? typeEn;
  // A known brand is already a precise query: Shopify and WooCommerce search AND
  // their words, so "Cetaphil كريم" only returns Cetaphil items whose Arabic title
  // happens to contain كريم (measured: 9 kept of 142, against 92 for the brand
  // alone). The type word is therefore used only when there is no brand to search.
  const brandQuery = brand || typeWord;
  const query = pinned
    ? (a.search_query && a.search_query.trim()) || [brand, model].filter(Boolean).join(" ") || typeAr
    : brandQuery || (a.search_query ?? "").trim() || typeAr;

  let prices = await priceRange(query, brand, model, typeAr, catKey);
  let level: "model" | "brand" = pinned && prices.modelHits >= 3 ? "model" : "brand";
  let modelRange: { low: number | null; high: number | null; median: number | null; count: number } | null = null;

  // Even with a pinned model, check the brand-wide range. When the two disagree by
  // more than 2x the model read is not trustworthy, so the brand range leads and
  // both numbers are shown rather than one silent figure.
  if (pinned && prices.median && brandQuery) {
    const brandPrices = await priceRange(brandQuery, brand, "", typeAr, catKey);
    const bm = brandPrices.median;
    const mm = prices.median;
    if (bm && mm && (bm / mm > 2 || mm / bm > 2)) {
      modelRange = { low: prices.low, high: prices.high, median: mm, count: prices.count };
      prices = brandPrices;
      level = "brand";
    }
  }

  const priceOut = {
      currency: "EGP",
      low: prices.low,
      high: prices.high,
      median: prices.median,
      count: prices.count,
      total: prices.total,
      dropped: prices.dropped,
      dropped_accessory: prices.droppedAccessory,
      dropped_mismatch: prices.droppedMismatch,
      cheapest: prices.cheapest,
      by_store: prices.byStore ?? [],
      wholesale_only: (prices as any).wholesaleOnly ?? false,
      wholesale_count: (prices as any).wholesaleCount ?? 0,
      directory: (prices as any).directory ?? [],
      directory_ar: (prices as any).directory_ar ?? null,
      main_store: prices.mainStore ?? null,
      level,
      label_ar: level === "brand" ? BRAND_LEVEL_NOTE : null,
      store_conflict: prices.storeConflict === true,
      store_note_ar: prices.storeConflict === true
        ? "المتاجر بتختلف في السعر بشكل كبير — بص على سعر كل متجر قبل ما تقرر"
        : null,
      model_range: modelRange,
      brand_query: brandQuery || null,
      seller_note_ar: prices.sellerNote ?? null,
      price_sanity: (prices as any).priceSanity ?? null,
      specialist_stores: (prices as any).specialistStores ?? [],
      unreachable_stores: (prices as any).unreachableStores ?? [],
      unreachable_ar: ((prices as any).unreachableStores ?? []).length
        ? `مقدرناش نوصل: ${((prices as any).unreachableStores as string[]).join("، ")}`
        : null,
      excluded_stores: (prices as any).excludedStores ?? [],
      excluded_ar: ((prices as any).excludedStores ?? []).length
        ? `مش داخلة المقارنة النهاردة: ${((prices as any).excludedStores as string[]).join("، ")}`
        : null,
      slow_stores: (prices as any).slowStores ?? [],
      partial: (prices as any).partial === true,
      partial_ar: (prices as any).partial === true
        ? (((prices as any).slowStores ?? []) as string[]).length
          ? `نطاق جزئي — لسه بيرد: ${((prices as any).slowStores as string[]).join("، ")}`
          : "النطاق ده من متجر واحد بس، فخد بالك إنه مش السوق كله"
        : null,
      price_sanity_ar: (prices as any).priceSanity
        ? `سعر أقل من السوق بشكل كبير: أرخص عرض عند ${(prices as any).priceSanity.store} بـ ${Math.round((prices as any).priceSanity.price)} جنيه، والوسيط ${Math.round((prices as any).priceSanity.median)} جنيه — وده في نفسه علامة خطر`
        : null,
      category_inferred: (prices as any).categoryInferred ?? null,
      category_note_ar: (prices as any).categoryInferred
        ? `حصرنا النطاق على ${CATEGORY_AR[(prices as any).categoryInferred] ?? "نوع واحد"} عشان مفيش نوع محدد`
        : null,
      unavailable: prices.total === 0,
      unavailable_ar: prices.total === 0 ? "الأسعار مش متاحة دلوقتي، جرّب تاني بعد دقيقة" : null,
      offers: prices.offers,
  };
  return { prices: priceOut, level, modelRange, brandQuery, query, pinned, brand, model, rawModel, modelConf, typeAr };
}

  if (req.method !== "POST") return json({ error: "استخدم POST على /analyze" }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ error: "الطلب مش سليم" }, 400);
  }

  const image: string = body?.image ?? "";
  const note: string = (body?.note ?? "").toString().slice(0, 300);
  if (!image.startsWith("data:image/")) return json({ error: "مفيش صورة في الطلب" }, 400);
  if (image.length > 7_000_000) return json({ error: "الصورة كبيرة أوي، جرّب صورة أصغر" }, 413);

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  if (!(await ipAllowed(ip, 40))) {
    return json({ error: "وصلت للحد اليومي من التحليلات من الشبكة دي. جرّب تاني بكره." }, 429);
  }

  const started = Date.now();
  const device = String(body?.device ?? "").slice(0, 64) || "unknown";

  // A repeat photo of the same product costs no vision quota at all.
  const imageHash = await sha256Hex(image);
  const noteKey = note ? ":" + (await sha256Hex(note)).slice(0, 8) : "";
  const cacheKey = `v11:analysis:${imageHash}${noteKey}`;
  const cached = await cacheGet<Record<string, unknown>>(cacheKey, CACHE_TTL_MS);
  if (cached) {
    const a0 = (cached as any).analysis;
    const meta = {
      ...(cached.meta as Record<string, unknown>),
      cached: true,
      ms: Date.now() - started,
      remaining: Math.max(0, DEVICE_DAILY - (await deviceUsage(device))),
      limit: DEVICE_DAILY,
    };
    if (!a0) return json({ ...cached, meta });
    const sec0 = await priceSection(a0);
    return json({
      ...cached,
      analysis: { ...a0, model_pinned: sec0.pinned && sec0.level === "model" },
      prices: sec0.prices,
      meta,
    });
  }

  const usedByDevice = await deviceUsage(device);
  if (usedByDevice >= DEVICE_DAILY) {
    return json({
      exhausted: true,
      message_ar: RESET_AR,
      remaining: 0,
      limit: DEVICE_DAILY,
    });
  }

  const vision = await analyse(image, note);

  if (!vision.parsed) {
    return json(
      {
        error: "موديلات الرؤية مش راجعة نتيجة دلوقتي. جرّب تاني بعد شوية.",
        detail: vision.errors,
      },
      502,
    );
  }

  const a = vision.parsed;
  const brand = (a.brand_guess ?? "").trim();
  const rawModel = (a.model_guess ?? "").trim();
  const modelConf = String(a.model_confidence ?? "none").toLowerCase();
  // A model is only treated as known when it was read clearly off the photo and
  // written in Latin letters: Arabic model names never match English listings,
  // and a guessed model would turn a brand-wide range into a fake model range.
  const pinned = !!rawModel && modelConf === "high" && /\d/.test(rawModel) && !/[\u0600-\u06FF]/.test(rawModel);
  const model = pinned ? rawModel : "";
  const typeAr = (a.product_type_ar ?? "").trim();
  const catKey = a.category_key ?? "other";
  const typeEn = CATEGORY_EN[catKey] ?? "";
  const brandQuery = [brand, typeEn].filter(Boolean).join(" ").trim();

  const query = pinned
    ? (a.search_query && a.search_query.trim()) ||
      [brand, model].filter(Boolean).join(" ") ||
      typeAr
    : brandQuery || (a.search_query ?? "").trim() || typeAr;

  const sec = await priceSection(a);
  const payload = {
    analysis: {
      product_type_ar: typeAr,
      category_key: a.category_key ?? "other",
      brand_guess: brand || null,
      brand_confidence: a.brand_confidence ?? "low",
      model_guess: model || rawModel || null,
      model_confidence: modelConf,
      model_pinned: pinned && sec.level === "model",
      visible_signs: Array.isArray(a.visible_signs) ? a.visible_signs.slice(0, 6) : [],
      summary_ar: a.summary_ar ?? "",
      search_query: query,
    },
    prices: sec.prices,
    checklist: buildChecklist(a.category_key ?? "other", a.extra_checks),
    meta: {
      provider: vision.provider,
      usage: lastUsage,
      providers_tried: vision.errors,
      ms: Date.now() - started,
      date: today(),
      cached: false,
    },
  };
  await deviceBump(device);
  payload.meta.remaining = Math.max(0, DEVICE_DAILY - (usedByDevice + 1));
  payload.meta.limit = DEVICE_DAILY;
  // The cache holds the reading, never the price: prices are recomputed per request.
  const { prices: _p, ...cacheBody } = payload as Record<string, unknown>;
  await cachePut(cacheKey, cacheBody);
  return json(payload);
});
