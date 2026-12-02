// Belly Pork Brewing — The Beer Lab: paint the pig (background function)
// POST { jobId } → 202 (Netlify replies straight away; this keeps running).
// Only works on a job lab-art-start created (status 'pending'), so limits
// are already counted there. Calls the OpenAI image edit endpoint with our
// can artworks as style references and saves the result on the job.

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

async function paint(concept) {
  const form = new FormData();
  form.append('model', 'gpt-image-1');
  form.append('quality', 'medium');
  form.append('size', '1024x1536');
  // JPEG keeps the status response well under Netlify's 6 MB limit.
  form.append('output_format', 'jpeg');
  form.append('output_compression', '88');
  form.append('prompt', buildPrompt(concept));
  for (const ref of loadRefs()) {
    form.append('image[]', new Blob([ref.data], { type: ref.type }), ref.name);
  }

  const res = await fetch('https://api.openai.com/v1/images/edits', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${process.env.OPENAI_API_KEY}` },
    body: form,
  });
  if (!res.ok) {
    let code = '';
    try { const e = await res.json(); code = (e.error && (e.error.code || e.error.type)) || ''; } catch {}
    throw new Error('images HTTP ' + res.status + (code ? ' ' + code : ''));
  }
  const data = await res.json();
  const b64 = data.data && data.data[0] && data.data[0].b64_json;
  if (!b64) throw new Error('no image returned');
  return { b64, mime: 'image/jpeg' };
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
    console.error('lab-art-background error:', err && err.message);
    await jobs.setJSON(jobId, { status: 'error', created: job.created }).catch(() => {});
  }
  return { statusCode: 200 };
};
