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
