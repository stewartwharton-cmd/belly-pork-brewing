// Belly Pork Brewing — The Beer Lab: concept generator
// POST { name, style?, abv? } → Graham invents a beer around the name.
//
// Needs OPENAI_API_KEY (same as the chat function).
// Optional LAB_MATES_CODE: requests with a matching x-mates-code header get
// higher rate limits.

const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');

const MODEL = 'gpt-4o-mini'; // same model as chat.js

const NAME_RE = /^[A-Za-z0-9 #&'!?.,-]+$/;
const NAME_MAX = 28;
const STYLES = ['Pale Ale', 'IPA', 'Double IPA', 'Pilsner', 'Stout', 'Sour', 'Lager', 'Hazy'];
const ABV_MIN = 3.0;
const ABV_MAX = 12.0;

const LIMITS = {
  normal: { perIp: 15, total: 300 },
  mates:  { perIp: 200, total: 1000 },
};

// The existing range — new labels must look clearly different.
const RESERVED_COLOURS = {
  purple: '#5B2A86',
  teal: '#1FA3A6',
  orange: '#F28A1E',
  yellow: '#F5C518',
  'hot pink': '#FF1DBC',
};

const FALLBACK_PALETTE = { bg: '#FF1DBC', bg2: '#0B0B0C', accent: '#0B0B0C' };

const MSG = {
  bad: "That's not a name, boy. Letters, numbers and a bit of punctuation, 28 characters tops.",
  flagged: "Even Graham won't print that one, boy.",
  limited: "Graham's gone for a run. Try again tomorrow, boy.",
  broken: "Graham's knocked his pint over the notes. Give it another go in a minute, boy.",
};

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

// ─── Validation ───────────────────────────────────────────────────────────
function validate(body) {
  if (!body || typeof body !== 'object') return null;
  const { name, style, abv } = body;

  if (typeof name !== 'string') return null;
  if (name.length > NAME_MAX || !name.trim() || !NAME_RE.test(name)) return null;

  let outStyle = null;
  if (style !== undefined && style !== null && style !== '' && style !== 'Auto') {
    if (typeof style !== 'string' || !STYLES.includes(style)) return null;
    outStyle = style;
  }

  let outAbv = null;
  if (abv !== undefined && abv !== null && abv !== '' && abv !== 'Auto') {
    const n = typeof abv === 'number' ? abv : Number(abv);
    if (!Number.isFinite(n)) return null;
    outAbv = clampAbv(n);
  }

  return { name, style: outStyle, abv: outAbv };
}

function clampAbv(n) {
  return Math.round(Math.min(ABV_MAX, Math.max(ABV_MIN, n)) * 10) / 10;
}

// ─── Rate limiting (Netlify Blobs) ────────────────────────────────────────
function clientIp(headers) {
  const h = headers || {};
  return h['x-nf-client-connection-ip']
    || (h['x-forwarded-for'] || '').split(',')[0].trim()
    || h['client-ip']
    || 'unknown';
}

function matesOk(headers) {
  const code = process.env.LAB_MATES_CODE;
  const given = (headers || {})['x-mates-code'];
  if (!code || typeof given !== 'string' || !given) return false;
  const a = crypto.createHash('sha256').update(code).digest();
  const b = crypto.createHash('sha256').update(given).digest();
  return crypto.timingSafeEqual(a, b);
}

// Returns true if the request is allowed (and counts it).
async function takeRateSlot(event) {
  const store = getStore('lab-rate-limits');
  const day = new Date().toISOString().slice(0, 10);
  // Only a salted hash of the IP is stored, never the IP itself.
  const ipHash = crypto.createHash('sha256').update(day + '|' + clientIp(event.headers)).digest('hex').slice(0, 32);
  const limits = matesOk(event.headers) ? LIMITS.mates : LIMITS.normal;

  const ipKey = `${day}/ip/${ipHash}`;
  const totalKey = `${day}/total`;

  const [ipCount, totalCount] = await Promise.all([
    store.get(ipKey, { type: 'json' }).then(v => (v && v.n) || 0),
    store.get(totalKey, { type: 'json' }).then(v => (v && v.n) || 0),
  ]);

  if (ipCount >= limits.perIp || totalCount >= limits.total) return false;

  await Promise.all([
    store.setJSON(ipKey, { n: ipCount + 1 }),
    store.setJSON(totalKey, { n: totalCount + 1 }),
  ]);
  return true;
}

// ─── OpenAI ───────────────────────────────────────────────────────────────
async function isFlagged(name) {
  const res = await fetch('https://api.openai.com/v1/moderations', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({ model: 'omni-moderation-latest', input: name }),
  });
  if (!res.ok) throw new Error('moderation HTTP ' + res.status);
  const data = await res.json();
  return Boolean(data.results && data.results.some(r => r.flagged));
}

const RESPONSE_SCHEMA = {
  name: 'beer_concept',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['style', 'abv', 'tagline', 'tasting', 'grahamQuote', 'brownyInsult', 'palette', 'pigScene'],
    properties: {
      style: { type: 'string', enum: STYLES },
      abv: { type: 'number' },
      tagline: { type: 'string' },
      tasting: {
        type: 'object',
        additionalProperties: false,
        required: ['appearance', 'aroma', 'taste', 'pairsWith'],
        properties: {
          appearance: { type: 'string' },
          aroma: { type: 'string' },
          taste: { type: 'string' },
          pairsWith: { type: 'string' },
        },
      },
      grahamQuote: { type: 'string' },
      brownyInsult: { type: 'string' },
      palette: {
        type: 'object',
        additionalProperties: false,
        required: ['bg', 'bg2', 'accent'],
        properties: {
          bg: { type: 'string' },
          bg2: { type: 'string' },
          accent: { type: 'string' },
        },
      },
      pigScene: { type: 'string' },
    },
  },
};

function systemPrompt(style, abv) {
  const reserved = Object.entries(RESERVED_COLOURS).map(([k, v]) => `${k} ${v}`).join(', ');
  return `You are Graham, Head of Taste at Belly Pork Brewing Co. in rural Suffolk. You are sarcastic, dry and convinced you are hilarious. You call everyone "boy" and sometimes "bor", and you speak with natural Suffolk dialect ("that's wholly good, that is", dropped g's, "squit", "on the huh", "lummee").

Someone has given you a beer name. Invent the beer that goes with it.

RULES
- Rude and funny, cheeky innuendo is welcome, but never swear and never use slurs or anything hateful.
- Always big up Graham (yourself). Always insult Browny, the useless co-founder.
- Never rewrite, correct or censor the beer name. Do not repeat it back in a cleaned-up form.
- Style: ${style ? `it is a ${style}. Use exactly "${style}".` : `infer the most fitting style from the name. Choose one of: ${STYLES.join(', ')}.`}
- ABV: ${abv !== null ? `it is ${abv.toFixed(1)}%. Use exactly ${abv.toFixed(1)}.` : `infer a believable ABV for the style and name, between ${ABV_MIN} and ${ABV_MAX}, one decimal place.`}
- tagline: at most 10 words, punchy, for the can.
- tasting: appearance, aroma, taste, pairsWith. One short sentence each, in Graham's voice.
- grahamQuote: at most 25 words, Graham bragging about this beer or himself.
- brownyInsult: at most 15 words, a cutting line about Browny.
- palette: bg, bg2 and accent as 6-digit hex colours like #2E7D32. bg and bg2 form a vertical background gradient for the can label; accent is used for paint spatter and a tag, so it must contrast strongly with bg. Match the mood of the name. The palette must be clearly different from the existing Belly Pork range, so avoid anything close to: ${reserved}.
- pigScene: one sentence describing what the Belly Pork pig (pink, wears sunglasses) is doing in the label illustration, inspired by the name. The sentence must not contain any text, words, letters, names, brands or logos, and must not ask for any to appear.

Reply with JSON only, matching the schema.`;
}

async function generate(name, style, abv) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: 'system', content: systemPrompt(style, abv) },
        { role: 'user', content: `Beer name: ${JSON.stringify(name)}` },
      ],
      response_format: { type: 'json_schema', json_schema: RESPONSE_SCHEMA },
      max_tokens: 700,
      temperature: 0.9,
    }),
  });
  if (!res.ok) throw new Error('chat HTTP ' + res.status);
  const data = await res.json();
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('empty completion');
  return JSON.parse(content);
}

// ─── Output cleaning ──────────────────────────────────────────────────────
function text(v, maxChars) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

function words(v, maxWords) {
  const parts = text(v, 400).split(' ').filter(Boolean);
  if (parts.length <= maxWords) return parts.join(' ');
  return parts.slice(0, maxWords).join(' ').replace(/[,;:\-–—]+$/, '') + '…';
}

function hex(v, fallback) {
  const s = String(v || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) return ('#' + s.slice(1).split('').map(c => c + c).join('')).toUpperCase();
  return fallback;
}

function clean(raw, name, style, abv) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const t = r.tasting && typeof r.tasting === 'object' ? r.tasting : {};
  const p = r.palette && typeof r.palette === 'object' ? r.palette : {};
  const modelAbv = Number(r.abv);

  return {
    name, // exactly as typed
    style: style || (STYLES.includes(r.style) ? r.style : 'Pale Ale'),
    abv: abv !== null ? abv : clampAbv(Number.isFinite(modelAbv) ? modelAbv : 5.0),
    tagline: words(r.tagline, 10),
    tasting: {
      appearance: text(t.appearance, 200),
      aroma: text(t.aroma, 200),
      taste: text(t.taste, 200),
      pairsWith: text(t.pairsWith, 200),
    },
    grahamQuote: words(r.grahamQuote, 25),
    brownyInsult: words(r.brownyInsult, 15),
    palette: {
      bg: hex(p.bg, FALLBACK_PALETTE.bg),
      bg2: hex(p.bg2, FALLBACK_PALETTE.bg2),
      accent: hex(p.accent, FALLBACK_PALETTE.accent),
    },
    pigScene: text(r.pigScene, 300),
  };
}

// ─── Handler ──────────────────────────────────────────────────────────────
exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: { Allow: 'POST' }, body: 'Method Not Allowed' };
  }

  let body;
  try {
    body = JSON.parse(event.body || '');
  } catch {
    return json(400, { error: MSG.bad });
  }
  const input = validate(body);
  if (!input) return json(400, { error: MSG.bad });

  if (!process.env.OPENAI_API_KEY) return json(500, { error: MSG.broken });

  try {
    connectLambda(event);
    if (!(await takeRateSlot(event))) return json(429, { error: MSG.limited });
  } catch (err) {
    console.error('lab-concept rate limit error:', err);
    return json(503, { error: MSG.broken });
  }

  try {
    if (await isFlagged(input.name)) return json(400, { error: MSG.flagged });
  } catch (err) {
    console.error('lab-concept moderation error:', err);
    return json(502, { error: MSG.broken });
  }

  try {
    const raw = await generate(input.name, input.style, input.abv);
    const concept = clean(raw, input.name, input.style, input.abv);
    // Keep what the painter needs server-side; the client only gets an id,
    // so it can never send its own pigScene for art.
    if (concept.pigScene) {
      try {
        const conceptId = crypto.randomBytes(16).toString('hex');
        await getStore('lab-concepts').setJSON(conceptId, {
          name: concept.name,
          style: concept.style,
          pigScene: concept.pigScene,
          palette: concept.palette,
          created: Date.now(),
        });
        concept.conceptId = conceptId;
      } catch (err) {
        console.error('lab-concept store error:', err && err.message); // label still works, just no art
      }
    }
    return json(200, concept);
  } catch (err) {
    console.error('lab-concept generation error:', err);
    return json(502, { error: MSG.broken });
  }
};
