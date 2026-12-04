'use strict';

/**
 * Where the game keeps private data in Azure Blob Storage.
 *
 * STORAGE_URL (preferred): a SAS URL for a whole private container, e.g.
 *   https://<account>.blob.core.windows.net/registry?sv=…&sr=c&sp=rcwd&sig=…
 * Everything lives inside it: users.json (player registry) and horns/ (goal horn gallery).
 * Permissions needed: Read, Create, Write, Delete.
 *
 * USERS_BLOB_URL (older): a SAS URL for users.json alone. Still works for the registry, but horns
 * need STORAGE_URL.
 */

function parse(raw) {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
}

function containerUrl() {
  return process.env.STORAGE_URL ? parse(process.env.STORAGE_URL) : null;
}

/** SAS URL for one file in the container, or null when there's no container key. */
function fileUrl(name) {
  const c = containerUrl();
  if (!c) return null;
  const u = new URL(c.toString());
  u.pathname = u.pathname.replace(/\/+$/, '') + '/' + name.split('/').map(encodeURIComponent).join('/');
  return u.toString();
}

/** SAS URL for the player registry file. */
function usersUrl() {
  const f = fileUrl('users.json');
  if (f) return f;
  const legacy = process.env.USERS_BLOB_URL ? parse(process.env.USERS_BLOB_URL) : null;
  return legacy ? legacy.toString() : null;
}

/** What the health check may say about the key: never the URL or signature. */
function describeKey() {
  const which = process.env.STORAGE_URL ? 'STORAGE_URL' : process.env.USERS_BLOB_URL ? 'USERS_BLOB_URL' : null;
  if (!which) return { setting: null };
  const u = parse(process.env[which]);
  if (!u) return { setting: which, parseable: false };
  const parts = u.pathname.split('/').filter(Boolean);
  const se = u.searchParams.get('se');
  return {
    setting: which,
    scope: which === 'STORAGE_URL' ? (parts.length === 1 ? 'container' : 'not-a-container') : parts.length >= 2 ? 'file' : 'not-a-file',
    hasSignature: u.searchParams.has('sig'),
    permissions: u.searchParams.get('sp') || '',
    resourceType: u.searchParams.get('sr') || '',
    expires: se || '',
    expired: se ? Date.parse(se) < Date.now() : false,
  };
}

module.exports = { containerUrl, fileUrl, usersUrl, describeKey };
