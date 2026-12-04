'use strict';

const { app } = require('@azure/functions');
const { handleHornRequest, MAX_BYTES } = require('../hornsCore');
const { hornUploadAccess } = require('../usersCore');

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

/** Read the request body, giving up as soon as it passes `limit` bytes (returns null). */
async function readCapped(request, limit) {
  if (!request.body) return Buffer.alloc(0);
  const chunks = [];
  let total = 0;
  for await (const chunk of request.body) {
    total += chunk.length;
    if (total > limit) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

app.http('horns', {
  methods: ['GET', 'POST', 'DELETE'],
  authLevel: 'anonymous',
  route: 'horns',
  handler: async (request) => {
    const principal = request.headers.get('x-ms-client-principal');
    let body = null;
    if (request.method === 'POST') {
      // beta (or admin-granted) players only; banned players never
      const access = await hornUploadAccess(principal);
      if (!access.ok) return { status: access.status, headers: JSON_HEADERS, jsonBody: { error: access.error } };
      const declared = Number(request.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > MAX_BYTES) {
        return { status: 413, headers: JSON_HEADERS, jsonBody: { error: `Clip is too large (max ${MAX_BYTES / 1024} KB).` } };
      }
      try {
        body = await readCapped(request, MAX_BYTES);
      } catch {
        body = null;
      }
      if (body === null) return { status: 413, headers: JSON_HEADERS, jsonBody: { error: `Clip is too large (max ${MAX_BYTES / 1024} KB).` } };
    }
    const res = await handleHornRequest({ method: request.method, query: request.query, principal, body });
    if (res.body) return { status: res.status, headers: res.headers, body: res.body };
    return { status: res.status, headers: res.headers, jsonBody: res.jsonBody };
  },
});
