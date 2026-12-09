/* =========================================================
   Audit log: one row per admin change in the audit_log table.

   These return D1 prepared statements instead of running them, so a handler
   can put the change AND its audit row in one env.DB.batch([...]). A batch
   runs as a single transaction: either both are saved or neither is, so a
   change can never happen without its audit row.

   details is a short JSON object of the change, e.g.
     { "changes": { "price": [12.5, 14.99] } }   (old value, new value)
   ========================================================= */

const MAX_DETAILS_CHARS = 2000;

// Audit row for a change to an existing record, e.g. target "product:7".
// Written only if the statement just before it in the batch changed a row.
export function auditChange(env, actor, action, target, details) {
  return env.DB.prepare(
    `INSERT INTO audit_log (actor_email, action, target, details)
     SELECT ?, ?, ?, ? WHERE changes() > 0`,
  ).bind(actor.email, action, target, detailsJson(details));
}

// Audit row for a record the statement just before it in the batch INSERTED.
// The target is prefix + the new row's id, e.g. "product:" -> "product:13".
export function auditInsert(env, actor, action, targetPrefix, details) {
  return env.DB.prepare(
    `INSERT INTO audit_log (actor_email, action, target, details)
     SELECT ?, ?, ? || last_insert_rowid(), ? WHERE changes() > 0`,
  ).bind(actor.email, action, targetPrefix, detailsJson(details));
}

// Audit row on its own (for changes outside D1, like an R2 upload)
export function auditEvent(env, actor, action, target, details) {
  return env.DB.prepare(
    'INSERT INTO audit_log (actor_email, action, target, details) VALUES (?, ?, ?, ?)',
  ).bind(actor.email, action, target, detailsJson(details));
}

// Only the fields whose value changed: { field: [old, new], ... }
export function diff(before, after, fields) {
  const changes = {};
  for (const field of fields) {
    const oldValue = before[field] ?? null;
    const newValue = after[field] ?? null;
    if (oldValue !== newValue) changes[field] = [oldValue, newValue];
  }
  return changes;
}

function detailsJson(details) {
  if (details === undefined || details === null) return null;
  const text = JSON.stringify(details);
  return text.length <= MAX_DETAILS_CHARS ? text : JSON.stringify({ truncated: true });
}
