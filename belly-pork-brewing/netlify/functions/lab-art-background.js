// Belly Pork Brewing — The Beer Lab: paint the pig (background function)
// POST { jobId } → 202 (Netlify replies straight away; this keeps running).
// Only works on a job lab-art-start created (status 'pending'), so limits
// are already reserved there; if painting fails the reservation is refunded
// here, so failed jobs don't use up anyone's quota. Calls the OpenAI image edit endpoint with our
// can artworks as style references and saves the result on the job.
// Model: LAB_IMAGE_MODEL env var (default gpt-image-2.5-sunburst), falling
// back once to gpt-image-2 if the model is rejected.

const fs = require('fs');
const path = require('path');
const { getStore, connectLambda } = require('@netlify/blobs');

const ID_RE = /^[a-f0-9]{32}$/;
const MAX_REFS = 5;

function assetDir() {
  const candidates = [
    path.join(__dirname, 'lab-assets'),
    path.join(__dirname, 'netlify', 'functions', 'lab-assets'),
    path.join(process.cwd(), 'netlify', 'functions', 'lab-assets'),
    path.resolve(__dirname, '..', '..', 'netlify', 'functions', 'lab-assets'),
  ];
  return candidates.find(d => fs.existsSync(d));
}

function loadRefs() {
  const dir = assetDir();
  if (!dir) throw new Error('style references missing');
  const files = fs.readdirSync(dir).filter(f => /^style-.*\.(jpe?g|png|webp)$/i.test(f));
  // Shuffle so each pig gets a slightly different mix of references.
  for (let i = files.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [files[i], files[j]] = [files[j], files[i]];
  }
  const picked = files.slice(0, MAX_REFS);
  if (picked.length < 3) throw new Error('not enough style references');
  return picked.map(f => {
    const ext = path.extname(f).slice(1).toLowerCase();
    const type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return { name: f, type, data: fs.readFileSync(path.join(dir, f)) };
  });
}

function buildPrompt(concept) {
  const p = concept.palette || {};
  const palette = [p.bg, p.bg2, p.accent].filter(Boolean).join(', ') || 'bright and bold';
  return 'Flat label illustration in exactly the style of the reference images: bold black ink outlines, '
    + 'chunky cartoon pig character with a cheeky face, simple textured shading, a bright seaside or pub scene. '
    + `Subject: ${concept.pigScene}. Palette hints: ${palette}. `
    + 'ABSOLUTELY NO text, letters, numbers, logos, banners or badges. Portrait, fills the whole frame.';
}

const DEFAULT_MODEL = 'gpt-image-2.5-sunburst';
const FALLBACK_MODEL = 'gpt-image-2';

function isModelError(d) {
  return d.param === 'model' || d.code === 'model_not_found'
    || /model/i.test(d.message) && /does not exist|not found|invalid/i.test(d.message);
}

async function paint(concept) {
  const primary = process.env.LAB_IMAGE_MODEL || DEFAULT_MODEL;
  const models = primary === FALLBACK_MODEL ? [primary] : [primary, FALLBACK_MODEL];
  const prompt = String(buildPrompt(concept));
  const refs = loadRefs();
  let withQuality = true;
  for (let i = 0; i < models.length; i++) {
    try {
      const img = await editImage(models[i], prompt, refs, withQuality);
      console.log('lab-art-background: image model succeeded:', models[i]);
      return img;
    } catch (err) {
      const d = err.detail;
      if (!d) throw err;
      console.warn('lab-art-background attempt failed:', models[i], JSON.stringify(d));
      if (withQuality && d.param === 'quality') { withQuality = false; i--; continue; } // same model, no quality
      if (isModelError(d) && i < models.length - 1) continue; // next model
      throw err;
    }
  }
}

async function editImage(model, prompt, refs, withQuality) {
  const form = new FormData();
  form.append('model', model);
  if (withQuality) form.append('quality', 'medium');
  form.append('size', '1024x1536');
  form.append('n', '1');
  form.append('prompt', prompt);
  for (const ref of refs) {
    form.append('image[]', new Blob([ref.data], { type: ref.type }), ref.name);
  }

  const res = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  });
  if (!res.ok) {
    let e = {};
    try { e = (await res.json()).error || {}; } catch {}
    const err = new Error('images HTTP ' + res.status + (e.code ? ' ' + e.code : ''));
    err.detail = {
      status: res.status,
      code: e.code || e.type || null,
      param: e.param || null,
      // OpenAI messages can echo a masked key; strip anything key-shaped anyway.
      message: String(e.message || '').replace(/sk-[A-Za-z0-9_*-]+/g, '[key]').slice(0, 500),
    };
    throw err;
  }
  const data = await res.json();
  const b64 = data.data && data.data[0] && data.data[0].b64_json;
  if (!b64) throw new Error('no image returned');
  return { b64, mime: 'image/png' }; // gpt-image default output
}

// Gives back the slot lab-art-start reserved (same logic lives there).
async function refundArtSlot(keys) {
  if (!Array.isArray(keys)) return;
  const store = getStore('lab-rate-limits');
  await Promise.all(keys.map(async k => {
    if (typeof k !== 'string' || !k.startsWith('art/')) return;
    const v = await store.get(k, { type: 'json' });
    const n = (v && v.n) || 0;
    if (n > 0) await store.setJSON(k, { n: n - 1 });
  }));
}

exports.handler = async function (event) {
  if (event.httpMethod !== 'POST') return { statusCode: 405 };

  let jobId;
  try { jobId = JSON.parse(event.body || '').jobId; } catch { return { statusCode: 400 }; }
  if (typeof jobId !== 'string' || !ID_RE.test(jobId)) return { statusCode: 400 };

  let jobs;
  try {
    connectLambda(event);
    jobs = getStore('lab-art-jobs');
  } catch (err) {
    console.error('lab-art-background blobs error:', err && err.message);
    return { statusCode: 500 };
  }

  const job = await jobs.get(jobId, { type: 'json' }).catch(() => null);
  if (!job || job.status !== 'pending' || !job.concept || !job.concept.pigScene) return { statusCode: 404 };

  // Claim it so a repeated trigger can't paint (and pay) twice.
  await jobs.setJSON(jobId, { status: 'running', created: job.created });

  try {
    if (!process.env.OPENAI_API_KEY) throw new Error('no API key');
    const img = await paint(job.concept);
    await jobs.setJSON(jobId, { status: 'done', created: job.created, mime: img.mime, image: img.b64 });
  } catch (err) {
    const detail = (err && err.detail) || { message: String((err && err.message) || err).slice(0, 500) };
    console.error('lab-art-background error:', err && err.message, JSON.stringify(detail));
    await jobs.setJSON(jobId, { status: 'error', created: job.created, error: detail }).catch(() => {});
    await refundArtSlot(job.slot).catch(e => console.error('lab-art-background refund error:', e && e.message));
  }
  return { statusCode: 200 };
};
