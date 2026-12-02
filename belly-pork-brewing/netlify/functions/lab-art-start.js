// Belly Pork Brewing — The Beer Lab: start a pig painting
// POST { conceptId } → { jobId }
// Checks the art limits, creates a pending job (holding the stored concept)
// and kicks off lab-art-background, which does the slow OpenAI call.

const crypto = require('crypto');
const { getStore, connectLambda } = require('@netlify/blobs');

const ID_RE = /^[a-f0-9]{32}$/;

const LIMITS = { perIp: 3, total: 40, month: 150 };

const MSG = {
  bad: "Graham's lost that beer mat, boy. Make the beer again and he'll paint it.",
  ipLimit: "Graham's painted you three pigs today, boy. His wrist's gone. Come back tomorrow.",
  dayLimit: "Graham's run out of paint for today, boy. Try again tomorrow.",
  monthLimit: "Graham's spent the whole month's paint money down the pub, boy. Next month.",
  broken: "Graham's knocked his paint pot over. Your pig'll have to stay as he is, boy.",
};

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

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

// Returns null if allowed (and counts it), otherwise the 429 message.
async function takeArtSlot(event) {
  const store = getStore('lab-rate-limits');
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  const month = now.slice(0, 7);
  const ipHash = crypto.createHash('sha256').update(day + '|art|' + clientIp(event.headers)).digest('hex').slice(0, 32);
  const mates = matesOk(event.headers);

  const ipKey = `art/${day}/ip/${ipHash}`;
  const totalKey = `art/${day}/total`;
  const monthKey = `art/month/${month}`;

  const read = k => store.get(k, { type: 'json' }).then(v => (v && v.n) || 0);
  const [ipCount, totalCount, monthCount] = await Promise.all([read(ipKey), read(totalKey), read(monthKey)]);

  if (monthCount >= LIMITS.month) return MSG.monthLimit; // hard cap, even for mates
  if (!mates) {
    if (totalCount >= LIMITS.total) return MSG.dayLimit;
    if (ipCount >= LIMITS.perIp) return MSG.ipLimit;
  }

  await Promise.all([
    store.setJSON(ipKey, { n: ipCount + 1 }),
    store.setJSON(totalKey, { n: totalCount + 1 }),
    store.setJSON(monthKey, { n: monthCount + 1 }),
  ]);
  return null;
}

function siteUrl(event) {
  // Same site the request came in on (works for production, previews and netlify dev).
  const host = (event.headers || {}).host;
  if (host) return (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? 'http://' : 'https://') + host;
  return process.env.URL;
}

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: { Allow: 'POST' }, body: 'Method Not Allowed' };
  }

  let conceptId;
  try {
    conceptId = JSON.parse(event.body || '').conceptId;
  } catch {
    return json(400, { error: MSG.bad });
  }
  if (typeof conceptId !== 'string' || !ID_RE.test(conceptId)) return json(400, { error: MSG.bad });

  if (!process.env.OPENAI_API_KEY) return json(500, { error: MSG.broken });

  try {
    connectLambda(event);
    const concepts = getStore('lab-concepts');
    const concept = await concepts.get(conceptId, { type: 'json' });
    if (!concept) return json(404, { error: MSG.bad });

    const limited = await takeArtSlot(event);
    if (limited) return json(429, { error: limited });

    const jobId = crypto.randomBytes(16).toString('hex');
    await getStore('lab-art-jobs').setJSON(jobId, {
      status: 'pending',
      created: Date.now(),
      concept: { name: concept.name, style: concept.style, pigScene: concept.pigScene, palette: concept.palette },
    });
    // One painting per concept.
    await concepts.delete(conceptId);

    // Background functions answer 202 straight away; the work carries on.
    const res = await fetch(siteUrl(event) + '/.netlify/functions/lab-art-background', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId }),
    });
    if (!res.ok) throw new Error('background trigger HTTP ' + res.status);

    return json(200, { jobId });
  } catch (err) {
    console.error('lab-art-start error:', err && err.message);
    return json(502, { error: MSG.broken });
  }
};
