'use strict';

const { app } = require('@azure/functions');
const { handleProgress } = require('../usersCore');

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// Level, XP, Nitro crates and earned garage items for the signed-in player.
//   GET /api/progress · POST /api/progress/win · POST /api/progress/open
app.http('progress', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'progress/{action?}',
  handler: async (request) => {
    const res = await handleProgress({
      method: request.method,
      action: request.params.action || '',
      principal: request.headers.get('x-ms-client-principal'),
      body: request.method === 'POST' ? await readJson(request) : null,
    });
    return { status: res.status, headers: res.headers, jsonBody: res.jsonBody };
  },
});
