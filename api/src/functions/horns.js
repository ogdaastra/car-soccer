'use strict';

const { app } = require('@azure/functions');
const { handleHornRequest } = require('../hornsCore');

app.http('horns', {
  methods: ['GET', 'POST', 'DELETE'],
  authLevel: 'anonymous',
  route: 'horns',
  handler: async (request) => {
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
