// Hedged team sync backend — Cloudflare Worker + KV (free tier).
// Auth: har request me team password header aata hai; server uska SHA-256
// secret PW_HASH se match karta hai. Page me koi token/key nahi hai,
// isliye data public-write nahi hai. Galat password = 401.
// Bindings: KV namespace "HEDGED_KV", secret "PW_HASH" (password ka SHA-256 hex).

const ALLOWED_ORIGINS = [
  "https://kuldeeplinux.github.io",
  "http://localhost:8791",
  "http://127.0.0.1:8791",
];
const STATUSES = ["Not called", "Interested", "Call back", "No answer", "Not interested"];
const KEY = "hedged-state-v1";

function cors(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin);
  return {
    "Access-Control-Allow-Origin": ok ? origin : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Hedged-Password",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function cleanMap(obj, valueOk, maxEntries) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj).slice(0, maxEntries)) {
    if (/^\d{7,15}$/.test(k) && valueOk(v)) out[k] = v;
  }
  return out;
}

function cleanPatch(p) {
  const patch = {};
  if (!p || typeof p !== "object") return patch;
  if (p.status) patch.status = cleanMap(p.status, v => STATUSES.includes(v), 5000);
  if (p.notes) patch.notes = cleanMap(p.notes, v => typeof v === "string" && v.length <= 300, 5000);
  if (typeof p.msg === "string" && p.msg.length <= 2000) patch.msg = p.msg;
  if (p.card && typeof p.card === "object") {
    const c = {};
    if (p.card.fields && typeof p.card.fields === "object") {
      c.fields = {};
      for (const [k, v] of Object.entries(p.card.fields).slice(0, 30)) {
        if (/^[a-z0-9_]{1,30}$/i.test(k) && typeof v === "string" && v.length <= 600) c.fields[k] = v;
      }
    }
    if (typeof p.card.design === "string" && p.card.design.length <= 40) c.design = p.card.design;
    if (Number.isInteger(p.card.tpl) && p.card.tpl >= 0 && p.card.tpl < 1000) c.tpl = p.card.tpl;
    if (typeof p.card.logo === "string" && p.card.logo.length <= 320000 &&
        (p.card.logo === "" || p.card.logo.startsWith("data:image/"))) c.logo = p.card.logo;
    if (Object.keys(c).length) patch.card = c;
  }
  return patch;
}

async function readState(env) {
  const raw = await env.HEDGED_KV.get(KEY);
  if (!raw) return { rev: 0, data: { status: {}, notes: {}, msg: "", card: null }, updatedAt: 0 };
  try { return JSON.parse(raw); }
  catch (e) { return { rev: 0, data: { status: {}, notes: {}, msg: "", card: null }, updatedAt: 0 }; }
}


// ---- PageSpeed: Worker secret PSI_KEY ho to exact Google score ----
// PSI_KEY sirf Cloudflare Worker secret me rehta hai, page/code/chat me kabhi nahi.
// Secret na ho to Google keyless try, warna apna
// server speed check. Apna score sach label ke saath jata hai, Google ka
// bolke nahi dikhaya jata. User ko key/setup kabhi nahi mangna.
async function tryGooglePSI(target, strategy, env) {
  try {
    const api = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=" +
      encodeURIComponent(target) + "&strategy=" + strategy +
      "&category=performance&category=accessibility&category=best-practices&category=seo" +
      (env && env.PSI_KEY ? "&key=" + encodeURIComponent(env.PSI_KEY) : "");
    const res = await fetch(api, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) return null;
    const d = await res.json();
    const lh = d.lighthouseResult || {}, cats = lh.categories || {}, aud = lh.audits || {};
    if (!cats.performance) return null;
    const sc = k => cats[k] && cats[k].score != null ? Math.round(cats[k].score * 100) : null;
    const metrics = [["first-contentful-paint","First Contentful Paint"],["largest-contentful-paint","Largest Contentful Paint"],["total-blocking-time","Total Blocking Time"],["cumulative-layout-shift","Cumulative Layout Shift"],["speed-index","Speed Index"]]
      .map(x => { const a = aud[x[0]] || {}; return { lab: x[1], val: a.displayValue || "–", score: a.score }; });
    const opps = Object.values(aud).filter(a => a && a.score != null && a.score < 0.9 && a.details && (a.details.type === "opportunity" || a.scoreDisplayMode === "metricSavings"))
      .sort((a,b) => a.score - b.score).slice(0, 15)
      .map(a => ({ title: a.title, desc: (a.description||"").replace(/\[([^\]]+)\]\([^)]+\)/g,"$1"), val: a.displayValue||"", score: a.score }));
    return { source: "google", label: "Google PageSpeed ka exact score",
      performance: sc("performance"), accessibility: sc("accessibility"),
      bestPractices: sc("best-practices"), seo: sc("seo"), metrics, opps,
      finalUrl: lh.finalDisplayedUrl || lh.finalUrl || target, fetchTime: lh.fetchTime || "" };
  } catch (e) { return null; }
}

function clampScore(v){ return Math.max(0, Math.min(100, Math.round(v))); }

async function ownSpeedCheck(target, strategy) {
  const ua = strategy === "desktop"
    ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
    : "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Mobile Safari/537.36";
  const t0 = Date.now();
  const res = await fetch(target, { headers: { "User-Agent": ua, "Accept-Encoding": "gzip, br" },
    redirect: "follow", signal: AbortSignal.timeout(12000) });
  const ttfb = Date.now() - t0;
  const html = await res.text();
  const total = Date.now() - t0;
  const bytes = new TextEncoder().encode(html).length;
  const count = re => (html.match(re) || []).length;
  const scripts = count(/<script[\s>]/gi), styles = count(/<link[^>]+stylesheet/gi),
        images = count(/<img[\s>]/gi), inlineKB = Math.round(count(/<style[\s>]/gi) ? (html.match(/<style[^>]*>[\s\S]*?<\/style>/gi)||[]).join("").length/1024 : 0);
  const enc = (res.headers.get("content-encoding") || "").toLowerCase();
  const cache = res.headers.get("cache-control") || "";
  const https = res.url.startsWith("https://");
  const hasTitle = /<title[^>]*>[^<]{3,}<\/title>/i.test(html);
  const hasMetaDesc = /<meta[^>]+name=["']description["']/i.test(html);
  const hasViewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  const imgNoAlt = count(/<img(?![^>]*\balt=)[^>]*>/gi);
  const lang = /<html[^>]+lang=/i.test(html);
  // Transparent formula, Google ke thresholds jaisi soch: tez TTFB/total,
  // chhota HTML, kam requests, compression/cache/https = zyada score.
  let perf = 100;
  perf -= Math.min(28, Math.max(0, (ttfb - 200) / 55));
  perf -= Math.min(20, Math.max(0, (total - 800) / 110));
  perf -= Math.min(15, Math.max(0, (bytes/1024 - 100) / 30));
  perf -= Math.min(15, Math.max(0, (scripts + styles - 10) * 0.6));
  perf -= Math.min(8, Math.max(0, (images - 20) * 0.3));
  if (!enc) perf -= 6;
  if (!cache) perf -= 4;
  if (!https) perf -= 10;
  if (strategy === "mobile") perf -= 5; // mobile network/CPU slow hota hai
  const seo = clampScore(40 + (hasTitle?20:0) + (hasMetaDesc?20:0) + (hasViewport?10:0) + (https?10:0));
  const acc = clampScore(50 + (lang?15:0) + (hasViewport?15:0) + (imgNoAlt===0?20:Math.max(0,20-imgNoAlt*2)));
  const bp = clampScore(50 + (https?25:0) + (enc?15:0) + (cache?10:0));
  const opps = [];
  if (ttfb > 600) opps.push({title:"Server slow jawab de raha hai (TTFB)", desc:"Hosting/cache sudharo, TTFB 600ms se kam rakho.", val:(ttfb/1000).toFixed(2)+" s", score:0.4});
  if (bytes/1024 > 300) opps.push({title:"HTML bahut bada hai", desc:"Page ka HTML halka karo, faltu code hatao.", val:Math.round(bytes/1024)+" KB", score:0.5});
  if (scripts > 15) opps.push({title:"Bahut zyada JavaScript files", desc:"Scripts kam/combine karo, defer lagao.", val:scripts+" scripts", score:0.5});
  if (!enc) opps.push({title:"Compression (gzip/brotli) band hai", desc:"Server par gzip ya brotli on karo.", val:"", score:0.6});
  if (!cache) opps.push({title:"Browser cache headers nahi hain", desc:"Cache-Control header lagao taaki repeat visit tez ho.", val:"", score:0.6});
  if (!https) opps.push({title:"HTTPS nahi hai", desc:"SSL lagao, bina HTTPS score aur trust dono girte hain.", val:"", score:0.2});
  if (!hasMetaDesc) opps.push({title:"Meta description nahi hai", desc:"SEO ke liye meta description add karo.", val:"", score:0.6});
  if (imgNoAlt > 0) opps.push({title:"Images me alt text nahi hai", desc:"Har image me alt text do, accessibility/SEO sudhrega.", val:imgNoAlt+" images", score:0.6});
  const sec = ms => (ms/1000).toFixed(2)+" s";
  return { source: "hexbytes", label: "HexBytes Speed Score — server se real check, Google ka exact score nahi",
    performance: clampScore(perf), accessibility: acc, bestPractices: bp, seo,
    metrics: [
      {lab:"Server jawab (TTFB)", val:sec(ttfb), score: ttfb<=600?0.95:ttfb<=1200?0.6:0.3},
      {lab:"Page HTML load", val:sec(total), score: total<=1500?0.95:total<=3000?0.6:0.3},
      {lab:"HTML size", val:Math.round(bytes/1024)+" KB", score: bytes/1024<=150?0.95:bytes/1024<=400?0.6:0.3},
      {lab:"Scripts / CSS / Images", val:scripts+" / "+styles+" / "+images, score: scripts+styles<=15?0.9:0.5},
      {lab:"Compression", val:enc||"band hai", score: enc?0.95:0.3},
    ], opps, finalUrl: res.url, fetchTime: new Date().toISOString(), status: res.status };
}

async function pageSpeed(target, strategy, env) {
  let u;
  try { u = new URL(target); } catch (e) { return { error: "Sahi website URL daalo" }; }
  if (!/^https?:$/.test(u.protocol)) return { error: "Sirf http/https website chalegi" };
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host.endsWith(".local"))
    return { error: "Private/local address check nahi hoga" };
  const g = await tryGooglePSI(u.href, strategy, env);
  if (g) return g;
  try { return await ownSpeedCheck(u.href, strategy); }
  catch (e) { return { error: "Website khul nahi rahi, URL check karke phir try karo" }; }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const headers = { ...cors(origin), "Content-Type": "application/json", "Cache-Control": "no-store" };
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

    const pw = request.headers.get("X-Hedged-Password") || "";
    if (!env.PW_HASH || !pw || (await sha256Hex(pw)) !== env.PW_HASH) {
      await new Promise(r => setTimeout(r, 600)); // brute-force slow karo
      return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers });
    }

    const url = new URL(request.url);
    if (url.pathname === "/pagespeed") {
      if (request.method !== "GET") return new Response(JSON.stringify({ error: "method" }), { status: 405, headers });
      const target = url.searchParams.get("url") || "";
      const strategy = url.searchParams.get("strategy") === "desktop" ? "desktop" : "mobile";
      const out = await pageSpeed(target, strategy, env);
      return new Response(JSON.stringify(out), { status: out.error ? 400 : 200, headers });
    }
    if (url.pathname !== "/state") {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers });
    }

    if (request.method === "GET") {
      const state = await readState(env);
      return new Response(JSON.stringify(state), { status: 200, headers });
    }

    if (request.method === "POST") {
      let body;
      try { body = await request.json(); }
      catch (e) { return new Response(JSON.stringify({ error: "bad json" }), { status: 400, headers }); }
      const patch = cleanPatch(body && body.patch);
      const state = await readState(env);
      const d = state.data;
      if (patch.status) Object.assign(d.status, patch.status);
      if (patch.notes) Object.assign(d.notes, patch.notes);
      if (typeof patch.msg === "string") d.msg = patch.msg;
      if (patch.card) d.card = Object.assign({}, d.card || {}, patch.card);
      state.rev += 1;
      state.updatedAt = Date.now();
      await env.HEDGED_KV.put(KEY, JSON.stringify(state));
      return new Response(JSON.stringify(state), { status: 200, headers });
    }

    return new Response(JSON.stringify({ error: "method" }), { status: 405, headers });
  },
};
