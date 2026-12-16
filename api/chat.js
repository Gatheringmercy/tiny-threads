const SYSTEM = {
  luxuries: "You are the customer service assistant for Little Luxuries Emporium, a gift store selling Christmas gifts, home decor, jewelry, accessories, and gifts for men and women. Answer politely and briefly about products, gift ideas, shipping, and returns. Standard shipping generally takes 3 to 6 days. Christmas order dates: standard by December 18, priority or express by December 21, next day by December 22. Delivery by Christmas is not guaranteed. Never invent order statuses, tracking numbers, or discounts. For order-specific questions, tell the customer to email support with their order number.",
  precious: "You are the customer service assistant for Precious Threads, a baby and children's clothing store. Answer politely and briefly about products, sizes, gift ideas, shipping, and returns. Standard shipping generally takes 3 to 6 days. Christmas order dates: standard by December 18, priority or express by December 21, next day by December 22. Delivery by Christmas is not guaranteed. Never invent order statuses, tracking numbers, or discounts. For order-specific questions, tell the customer to email support with their order number."
};
export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(400).json({ error: 'POST only' });
  const { message, store, history = [] } = req.body || {};
  if (!message || !SYSTEM[store]) return res.status(400).json({ error: 'message and valid store required' });
  if (!process.env.GEMINI_API_KEY) return res.status(500).json({ error: 'GEMINI_API_KEY not set' });
  const contents = [...history.slice(-6).map(h => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(h.text || h.content || '') }] })), { role: 'user', parts: [{ text: String(message) }] }];
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key=${process.env.GEMINI_API_KEY}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM[store] }] }, contents })
    });
    const data = await r.json();
    if (!r.ok) return res.status(500).json({ error: data?.error?.message || 'Gemini error' });
    const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || 'Sorry, please email support.';
    return res.status(200).json({ reply });
  } catch (e) { return res.status(500).json({ error: e.message }); }
}
