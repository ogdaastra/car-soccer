'use strict';

const { app } = require('@azure/functions');
const { handleSignalRequest } = require('../signalCore');
const { banFor, banMessage } = require('../usersCore');

app.http('signal', {
  methods: ['GET', 'POST', 'OPTIONS'],
  authLevel: 'anonymous',
  route: 'signal',
  handler: async (request) => {
    let body = null;
    if (request.method === 'POST') {
      try {
        body = await request.json();
      } catch {
        body = null;
      }
    }
    // banned accounts can't host or join online rooms
    if (body && (body.action === 'create' || body.action === 'join')) {
      const ban = await banFor(request.headers.get('x-ms-client-principal'));
      if (ban) {
        return {
          status: 403,
          headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
          jsonBody: { ok: false, banned: true, error: banMessage(ban) },
        };
      }
    }
    const res = handleSignalRequest(request.method, body);
    if (res.status === 204) {
      return { status: 204, headers: res.headers };
    }
    return {
      status: res.status,
      headers: res.headers,
      jsonBody: res.jsonBody,
    };
  },
});
