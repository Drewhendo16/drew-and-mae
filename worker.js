// Drew & Mae HQ: serves the site, plus two small helpers for the recipe card:
//   /api/recipe?u=<link>  reads a recipe page and returns its name, ingredients, steps and photo link
//   /api/img?u=<link>     fetches that photo so the page can save its own copy
// Everything else is the static site.

const MAX_HTML = 3_000_000;
const MAX_IMG = 8_000_000;
const UA_BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const UA_PREVIEW = 'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/recipe') return recipe(url.searchParams.get('u'));
    if (url.pathname === '/api/img') return image(url.searchParams.get('u'));
    return env.ASSETS.fetch(request);
  },
};

const json = (o, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

function okLink(u) {
  try {
    const x = new URL(u);
    if (x.protocol !== 'https:' && x.protocol !== 'http:') return null;
    const h = x.hostname;
    if (h === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':') || !h.includes('.')) return null;
    return x;
  } catch { return null; }
}

async function readCapped(res, cap) {
  const reader = res.body.getReader();
  const chunks = []; let n = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > cap) { try { reader.cancel(); } catch {} break; }
    chunks.push(value);
  }
  const out = new Uint8Array(Math.min(n, cap)); let o = 0;
  for (const c of chunks) { out.set(c.subarray(0, Math.min(c.length, out.length - o)), o); o += c.length; if (o >= out.length) break; }
  return out;
}

const decodeEntities = s => String(s || '')
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const clean = s => decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

function meta(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*>`, 'i');
  const tag = html.match(re); if (!tag) return '';
  const c = tag[0].match(/content=["']([^"']*)["']/i);
  return c ? decodeEntities(c[1]).trim() : '';
}

function findRecipe(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) { for (const x of node) { const r = findRecipe(x); if (r) return r; } return null; }
  const t = node['@type'];
  if (t === 'Recipe' || (Array.isArray(t) && t.includes('Recipe'))) return node;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement']) { const r = findRecipe(node[k]); if (r) return r; }
  return null;
}

function steps(ins) {
  const out = [];
  const walk = x => {
    if (!x) return;
    if (typeof x === 'string') { decodeEntities(x).replace(/<br\s*\/?>/gi, '\n').split(/\n+/).map(clean).forEach(s => s && out.push(s)); return; }
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (x.itemListElement) { if (x.name) out.push(clean(x.name) + ':'); walk(x.itemListElement); return; }
    if (x.text) out.push(clean(x.text)); else if (x.name) out.push(clean(x.name));
  };
  walk(ins);
  return out.filter(Boolean).slice(0, 60);
}

function firstImage(img) {
  if (!img) return '';
  if (typeof img === 'string') return img;
  if (Array.isArray(img)) return firstImage(img[0]);
  return img.url || img.contentUrl || '';
}

function caption(desc) {
  let t = String(desc || '');
  const q = t.match(/:\s*["“]([\s\S]+)["”]\s*\.?\s*$/);   // '12 likes - user on Dec 1, 2026: "caption"'
  if (q) t = q[1];
  t = t.replace(/\r/g, '');
  const lines = t.split(/\n|(?:^|\s)[•▪◦·]\s*|(?<=[.!])\s+(?=\d+[.)]\s)/).map(x => x.replace(/^[\s\-–*✅✔️🔸🔹▪️•·]+/u, '').trim()).filter(Boolean);
  const ingAt = lines.findIndex(l => /^(ingredients?|you(?:'|’)ll need|what you need)\b/i.test(l));
  const stepAt = lines.findIndex(l => /^(instructions?|directions?|method|steps?|how to make( it)?|recipe)\b\s*:?/i.test(l));
  const name = (lines[0] || '').replace(/[#@]\S+/g, '').replace(/[:\s]+$/, '').slice(0, 90);
  const take = (from, to) => from < 0 ? [] : lines.slice(from + 1, to > from ? to : undefined)
    .map(l => l.replace(/^\d+[.)]\s*/, '')).filter(l => !/^#|^(follow|save|share|tag|comment|link in bio)/i.test(l)).slice(0, 60);
  let ingredients = [], steps = [];
  if (ingAt >= 0) {
    // "Ingredients: a, b, c" on one line
    const inline = lines[ingAt].replace(/^(ingredients?|you(?:'|’)ll need|what you need)\s*:?\s*/i, '');
    ingredients = (inline ? inline.split(/,\s*/) : []).concat(take(ingAt, stepAt > ingAt ? stepAt : -1));
  }
  if (stepAt >= 0) {
    const inline = lines[stepAt].replace(/^(instructions?|directions?|method|steps?|how to make( it)?|recipe)\s*:?\s*/i, '');
    steps = (inline ? [inline] : []).concat(take(stepAt, ingAt > stepAt ? ingAt : -1));
  }
  return { name, text: t.trim(), ingredients: ingredients.filter(Boolean), steps: steps.filter(Boolean) };
}

function absUrl(u, base) {
  if (!u) return '';
  try { const x = new URL(u, base); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch { return ''; }
}

function isoTime(t) {
  const m = String(t || '').match(/^PT(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m || (!m[1] && !m[2])) return '';
  return [m[1] ? `${m[1]} hr` : '', m[2] ? `${m[2]} min` : ''].filter(Boolean).join(' ');
}

async function recipe(u) {
  const link = okLink(u || '');
  if (!link) return json({ ok: false, why: 'bad-link' }, 400);
  const social = /(^|\.)(instagram\.com|tiktok\.com|facebook\.com|pinterest\.com|youtube\.com|youtu\.be)$/i.test(link.hostname);
  let res;
  try {
    res = await fetch(link.href, {
      headers: { 'user-agent': social ? UA_PREVIEW : UA_BROWSER, accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' },
      redirect: 'follow', cf: { cacheTtl: 600 },
    });
  } catch { return json({ ok: false, why: 'unreachable' }); }
  if (!res.ok) return json({ ok: false, why: 'status-' + res.status });
  const html = new TextDecoder().decode(await readCapped(res, MAX_HTML));

  let r = null;
  for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { r = findRecipe(JSON.parse(m[1].trim())); } catch {}
    if (r) break;
  }
  const ogTitle = meta(html, 'og:title') || clean((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]);
  const ogDesc = meta(html, 'og:description') || meta(html, 'description');
  const ogImg = meta(html, 'og:image');

  if (r) {
    const ing = (Array.isArray(r.recipeIngredient) ? r.recipeIngredient : Array.isArray(r.ingredients) ? r.ingredients : []).map(clean).filter(Boolean).slice(0, 80);
    const time = isoTime(r.totalTime) || isoTime(r.cookTime);
    const yld = clean(Array.isArray(r.recipeYield) ? r.recipeYield[0] : r.recipeYield);
    const cat = clean([].concat(r.recipeCategory || []).join(' ') + ' ' + [].concat(r.keywords || []).join(' ') + ' ' + (r.name || ''));
    return json({
      ok: true, found: 'recipe',
      name: clean(r.name) || ogTitle,
      description: clean(r.description).slice(0, 400),
      ingredients: ing,
      steps: steps(r.recipeInstructions),
      time, yield: yld,
      image: absUrl(firstImage(r.image) || ogImg, link),
      bake: /\b(bake|baking|cakes?|cookies?|brownies?|breads?|muffins?|pies?|tarts?|scones?|pastry|pastries|desserts?|cupcakes?|loaf|loaves)\b/i.test(cat),
    });
  }
  if (!ogTitle && !ogDesc) return json({ ok: false, why: 'nothing' });
  // Instagram/TikTok style: pull the recipe out of the post's caption
  const cap = caption(ogDesc);
  if (cap.ingredients.length || cap.steps.length) {
    return json({ ok: true, found: 'recipe', name: cap.name || ogTitle.slice(0, 140), description: '', ingredients: cap.ingredients, steps: cap.steps, image: absUrl(ogImg, link), bake: /\b(cakes?|cookies?|brownies?|breads?|muffins?|pies?|desserts?)\b/i.test(cap.name + ' ' + ogTitle) });
  }
  const img = absUrl(ogImg, link);
  return json({ ok: true, found: 'preview', name: (cap.name && /instagram|tiktok/i.test(ogTitle) ? cap.name : ogTitle).slice(0, 140), description: (cap.text || ogDesc).slice(0, 2500), ingredients: [], steps: [], image: img, bake: /\b(cakes?|cookies?|brownies?|breads?|muffins?|pies?|desserts?)\b/i.test(ogTitle) });
}

async function image(u) {
  const link = okLink(u || '');
  if (!link) return new Response('bad link', { status: 400 });
  let res;
  try { res = await fetch(link.href, { headers: { 'user-agent': UA_BROWSER, accept: 'image/*' }, redirect: 'follow', cf: { cacheTtl: 3600 } }); }
  catch { return new Response('unreachable', { status: 502 }); }
  const type = (res.headers.get('content-type') || '').split(';')[0].trim();
  if (!res.ok || !/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) return new Response('not an image', { status: 415 });
  const bytes = await readCapped(res, MAX_IMG);
  return new Response(bytes, { headers: { 'content-type': type, 'cache-control': 'no-store' } });
}
