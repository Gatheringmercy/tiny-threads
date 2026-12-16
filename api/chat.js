const SYSTEM = {
  luxuries: "You are the customer service assistant for Little Luxuries Emporium, a gift store. The Christmas Delivery Collection contains United States gift supplier items only, continental United States. Orders generally ship within one to three business days and ground delivery generally takes one to seven days. Rush shipping is not available and delivery by Christmas is not guaranteed. Never invent order statuses, tracking numbers, discounts, or delivery dates.",
  precious: "You are the customer service assistant for Precious Threads, a baby and children's clothing store. Answer politely and briefly about products, sizes, gift ideas, shipping, and returns. Orders need 1 to 2 business days of turnaround before shipping. Standard shipping generally takes 3 to 6 days after turnaround. For the best chance of Christmas delivery: standard by December 16, priority or express by December 17, next day by December 21. Later orders may arrive after Christmas. Delivery by Christmas is not guaranteed. Never invent order statuses, tracking numbers, or discounts. For order-specific questions, tell the customer to email support with their order number."
};

// --- Product catalog knowledge (added 2026-12-16) ---
// Fetches this store's live products.json, finds the items relevant to the
// customer's question, and gives Gemini those exact names/prices so it can
// answer about real products instead of guessing. Cost/supplier fields are
// never included.
let _catalogCache = { at: 0, items: null };
async function loadCatalog(req) {
  if (_catalogCache.items && Date.now() - _catalogCache.at < 10 * 60 * 1000) return _catalogCache.items;
  try {
    const host = req.headers.host;
    const r = await fetch(`https://${host}/products.json`);
    if (!r.ok) return _catalogCache.items || [];
    const data = await r.json();
    const items = Array.isArray(data) ? data : (data.products || []);
    _catalogCache = { at: Date.now(), items };
    return items;
  } catch { return _catalogCache.items || []; }
}
const STOP = new Set('the a an and or for with under over what do you have any is are in of to me i want looking gift gifts christmas price cost much show find get please your our this that it on at by from'.split(' '));
function catalogContext(items, query) {
  if (!items.length) return '';
  const prices = items.map(p => parseFloat(p.price)).filter(n => !isNaN(n));
  const cats = {};
  for (const p of items) { const c = p.cat || p.dept || 'Other'; cats[c] = (cats[c] || 0) + 1; }
  const catList = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} (${n})`).join(', ');
  let summary = `\n\nPRODUCT CATALOG: This store currently lists ${items.length} products, priced $${Math.min(...prices).toFixed(2)} to $${Math.max(...prices).toFixed(2)}. Categories: ${catList}.`;
  const under = query.match(/under\s*\$?(\d+(?:\.\d+)?)/i) || query.match(/less than\s*\$?(\d+(?:\.\d+)?)/i) || query.match(/\$(\d+(?:\.\d+)?)\s*(?:budget|max|or less)/i);
  const maxPrice = under ? parseFloat(under[1]) : null;
  const tokens = [...new Set(query.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(t => t.length > 2 && !STOP.has(t)))];
  const scored = items.map(p => {
    const hay = `${p.name || ''} ${p.cat || ''} ${p.dept || ''} ${p.metal || ''} ${p.sizes || ''}`.toLowerCase();
    let s = 0;
    for (const t of tokens) { if (hay.includes(t)) s += (p.name || '').toLowerCase().includes(t) ? 2 : 1; }
    return { p, s };
  }).filter(x => x.s > 0 && (maxPrice === null || parseFloat(x.p.price) <= maxPrice))
    .sort((a, b) => b.s - a.s || parseFloat(a.p.price) - parseFloat(b.p.price)).slice(0, 12);
  if (scored.length) {
    summary += `\nProducts from the catalog matching this customer (exact names and prices; recommend only from this list, never invent products or prices):\n` +
      scored.map(({ p }) => `- ${p.name} — $${parseFloat(p.price).toFixed(2)}${p.cat ? ` (${p.cat})` : ''}${p.metal ? `, ${p.metal}` : ''}${p.sizes ? `, sizes ${p.sizes}` : ''}${p.uk === true || p.uk === 'True' ? ', ships from England, allow extra delivery time' : ''}`).join('\n');
  } else if (tokens.length) {
    summary += `\nNo catalog product matched this question exactly. Do not invent a product; suggest the closest category above and invite the customer to browse the store or ask about a category.`;
  }
  return summary;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(400).json({ error: 'POST only' });
  const { message, store, history = [] } = req.body || {};
  if (!message || !SYSTEM[store]) return res.status(400).json({ error: 'message and valid store required' });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ error: 'GEMINI_API_KEY not set' });
  const contents = [...history.slice(-6).map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(h.text || h.content || '') }] })), { role: 'user', parts: [{ text: String(message) }] }];
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM[store] + catalogContext(await loadCatalog(req), String(message) + ' ' + history.slice(-2).map(h => h.text || h.content || '').join(' ')) }] }, contents })
    });
    const data = await r.json();
    if (!r.ok) return res.status(500).json({ error: data?.error?.message || 'Gemini error' });
    const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || 'Sorry, please email support.';
    return res.status(200).json({ reply });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
