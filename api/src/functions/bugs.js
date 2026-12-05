'use strict';

const { app } = require('@azure/functions');
const { handleReport, handleManageBugs } = require('../bugsCore');

async function readJson(request) {
  try {
    const text = await request.text();
    if (text.length > 8000) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const reply = (res) => ({ status: res.status, headers: res.headers, jsonBody: res.jsonBody });

// "Report a bug" from the game: anyone, rate limited
app.http('bugReport', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'bugs',
  handler: async (request) =>
    reply(
      await handleReport({
        principal: request.headers.get('x-ms-client-principal'),
        ip: request.headers.get('x-forwarded-for') || request.headers.get('x-client-ip'),
        body: await readJson(request),
      })
    ),
});

// Admin panel: read and triage reports
app.http('manageBugs', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'manage/bugs',
  handler: async (request) =>
    reply(
      await handleManageBugs({
        method: request.method,
        principal: request.headers.get('x-ms-client-principal'),
        body: request.method === 'POST' ? await readJson(request) : null,
      })
    ),
});
