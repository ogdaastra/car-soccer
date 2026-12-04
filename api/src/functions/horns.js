'use strict';

const { app } = require('@azure/functions');
const { handleHornRequest } = require('../hornsCore');
const { banFor, banMessage } = require('../usersCore');

app.http('horns', {
  methods: ['GET', 'POST', 'DELETE'],
  authLevel: 'anonymous',
  route: 'horns',
  handler: async (request) => {
    if (request.method === 'POST') {
      // banned accounts can't add horns to the gallery
      const ban = await banFor(request.headers.get('x-ms-client-principal'));
      if (ban) {
        return {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          jsonBody: { error: banMessage(ban) },
        };
      }
    }
    let body = null;
    if (request.method === 'POST') {
      try {
        body = Buffer.from(await request.arrayBuffer());
      } catch {
        body = null;
      }
    }
    const res = await handleHornRequest({
      method: request.method,
      query: request.query,
      principal: request.headers.get('x-ms-client-principal'),
      body,
    });
    if (res.body) return { status: res.status, headers: res.headers, body: res.body };
    return { status: res.status, headers: res.headers, jsonBody: res.jsonBody };
  },
});
