'use strict';

const { app } = require('@azure/functions');
const { handleSignalRequest } = require('../signalCore');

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
