// Belly Pork Brewing — The Beer Lab: is the pig painted yet?
// GET ?jobId= → { status: 'pending' | 'done' | 'error', image? }
// A finished job is deleted the first time it's fetched.

const { getStore, connectLambda } = require('@netlify/blobs');

const ID_RE = /^[a-f0-9]{32}$/;

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

exports.handler = async function (event) {
  if (event.httpMethod !== 'GET') {
    return { statusCode: 405, headers: { Allow: 'GET' }, body: 'Method Not Allowed' };
  }
  const jobId = (event.queryStringParameters || {}).jobId;
  if (typeof jobId !== 'string' || !ID_RE.test(jobId)) return json(400, { status: 'error' });

  try {
    connectLambda(event);
    const jobs = getStore('lab-art-jobs');
    const job = await jobs.get(jobId, { type: 'json' });
    if (!job) return json(404, { status: 'error' });

    if (job.status === 'done' && job.image) {
      await jobs.delete(jobId);
      return json(200, { status: 'done', image: `data:${job.mime || 'image/png'};base64,${job.image}` });
    }
    if (job.status === 'error') {
      await jobs.delete(jobId);
      return json(200, { status: 'error' });
    }
    return json(200, { status: 'pending' });
  } catch (err) {
    console.error('lab-art-status error:', err && err.message);
    return json(502, { status: 'error' });
  }
};
