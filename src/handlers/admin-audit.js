/* =========================================================
   GET /api/admin/audit: the audit log, newest first, in pages   (users.manage)

   ?limit=50        rows per page (1 to 100, default 50)
   ?before=<id>     only rows older than this id (the next page)

   Returns { entries: [...], next_before: <id> | null }.
   Paging by id (not page numbers) means new rows arriving while someone
   reads can't shift the pages and show a row twice.
   ========================================================= */

import { json, parseId } from '../lib/http.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

export async function listAudit(request, env, { url }) {
  const limitParam = url.searchParams.get('limit');
  let limit = DEFAULT_LIMIT;
  if (limitParam !== null) {
    if (!/^\d{1,3}$/.test(limitParam)) return badRequest(`limit must be a number from 1 to ${MAX_LIMIT}.`);
    limit = Math.min(Math.max(Number(limitParam), 1), MAX_LIMIT);
  }

  const beforeParam = url.searchParams.get('before');
  const before = beforeParam === null ? null : parseId(beforeParam);
  if (beforeParam !== null && before === null) return badRequest('before must be an audit entry id.');

  // Ask for one extra row to know whether there is another page
  const columns = 'id, actor_email, action, target, details, created_at';
  const statement = before
    ? env.DB.prepare(`SELECT ${columns} FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?`).bind(before, limit + 1)
    : env.DB.prepare(`SELECT ${columns} FROM audit_log ORDER BY id DESC LIMIT ?`).bind(limit + 1);
  const { results } = await statement.all();

  const entries = results.slice(0, limit).map((row) => ({ ...row, details: parseDetails(row.details) }));
  const nextBefore = results.length > limit ? entries[entries.length - 1].id : null;
  return json({ entries, next_before: nextBefore });
}

function parseDetails(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function badRequest(error) {
  return json({ ok: false, error }, 400);
}
