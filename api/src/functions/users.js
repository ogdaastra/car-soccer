'use strict';

const { app } = require('@azure/functions');
const { handleUsersMe, handleUserTags, handleManage, handleHealth } = require('../usersCore');

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function reply(res) {
  return { status: res.status, headers: res.headers, jsonBody: res.jsonBody };
}

// Registers the signed-in player and tells the game about their beta / ban / admin / tag status
app.http('usersMe', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'users/me',
  handler: async (request) =>
    reply(await handleUsersMe({ principal: request.headers.get('x-ms-client-principal'), body: await readJson(request) })),
});

// Lets a signed-in player toggle their unlocked scoreboard tags (DEV / BETA / CONTRIBUTOR) on or off
app.http('usersTags', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'users/tags',
  handler: async (request) =>
    reply(await handleUserTags({ principal: request.headers.get('x-ms-client-principal'), body: await readJson(request) })),
});

// Admin panel: list + manage players ("manage" because the Functions host reserves "admin")
app.http('manageUsers', {
  methods: ['GET', 'POST'],
  authLevel: 'anonymous',
  route: 'manage/users',
  handler: async (request) =>
    reply(
      await handleManage({
        method: request.method,
        path: 'users',
        principal: request.headers.get('x-ms-client-principal'),
        body: request.method === 'POST' ? await readJson(request) : null,
      })
    ),
});

app.http('manageAudit', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'manage/audit',
  handler: async (request) =>
    reply(await handleManage({ method: 'GET', path: 'audit', principal: request.headers.get('x-ms-client-principal'), body: null })),
});

// Storage health check (is USERS_BLOB_URL working?). Reports no secrets.
app.http('usersHealth', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'users/health',
  handler: async () => reply(await handleHealth()),
});
