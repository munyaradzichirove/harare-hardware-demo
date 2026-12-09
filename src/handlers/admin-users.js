/* =========================================================
   Admin users API (only reached after requireAdmin() passes)
   - GET    /api/admin/me         who am I: { email, name, role, permissions }  (any admin)
   - GET    /api/admin/users      all users, including inactive                (users.manage)
   - POST   /api/admin/users      add { email, name, role }                    (users.manage)
   - PUT    /api/admin/users/:id  change { name, role, is_active }             (users.manage)
   - DELETE /api/admin/users/:id  deactivate (is_active = 0), never a real delete

   Rules, checked here AND (for the last one) by a trigger in the database:
   - Nobody can change their own role or deactivate themselves.
   - Only a super_admin can create, change or remove a super_admin.
   - The last active super_admin can never be demoted or deactivated.

   Adding someone here is not enough to let them in: their email must also be
   allowed by the Cloudflare Access policy (done by hand for now).
   ========================================================= */

import { json, readJsonObject, parseId, fieldErrors } from '../lib/http.js';
import { auditChange, auditInsert, diff } from '../lib/audit.js';
import { ROLES, canManageRoles } from '../lib/permissions.js';

const COLUMNS = 'id, email, name, role, is_active, created_at, updated_at, created_by';
const EMAIL_PATTERN = /^[^\s@,;<>()"']+@[^\s@,;<>()"']+\.[^\s@,;<>()"']+$/;
const MAX_NAME = 100;
const LAST_SUPER_ADMIN = 'This is the last active super_admin. Make someone else a super_admin first.';

/* ---------- Handlers ---------- */

export async function getMe(request, env, { admin }) {
  return json({ email: admin.email, name: admin.name, role: admin.role, permissions: admin.permissions });
}

export async function listUsers(request, env) {
  const { results } = await env.DB.prepare(`SELECT ${COLUMNS} FROM users ORDER BY id`).all();
  return json(results);
}

export async function createUser(request, env, { admin }) {
  const body = await readJsonObject(request);
  if (body.response) return body.response;

  const fields = {};
  const email = typeof body.data.email === 'string' ? body.data.email.trim().toLowerCase() : '';
  if (!email) fields.email = 'Email is required.';
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) fields.email = 'Enter a valid email address.';
  const name = checkName(body.data.name, fields);
  const role = checkRole(body.data.role, fields);
  if (Object.keys(fields).length > 0) return fieldErrors(fields);

  if (!canManageRoles(admin, role)) return onlySuperAdmin();

  const existing = await env.DB.prepare('SELECT id, is_active FROM users WHERE email = ?').bind(email).first();
  if (existing) return emailTaken(existing);

  try {
    const [insert] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO users (email, name, role, created_by) VALUES (?, ?, ?, ?) RETURNING ${COLUMNS}`,
      ).bind(email, name, role, admin.email),
      auditInsert(env, admin, 'user.create', 'user:', { email, name, role }),
    ]);
    const created = insert.results[0];
    console.log(`Admin ${admin.email} added user ${created.id} as ${role}`);
    return json(created, 201);
  } catch (error) {
    // Two admins adding the same email at the same moment
    if (String(error?.message || error).includes('UNIQUE constraint failed: users.email')) {
      return fieldErrors({ email: 'A user with this email already exists.' });
    }
    throw error;
  }
}

export async function updateUser(request, env, { params, admin }) {
  const id = parseId(params.id);
  if (!id) return notFound();

  const body = await readJsonObject(request);
  if (body.response) return body.response;

  const target = await getUser(env, id);
  if (!target) return notFound();

  const fields = {};
  const name = checkName(body.data.name, fields);
  const role = checkRole(body.data.role, fields);
  let isActive = target.is_active; // unchanged unless sent
  if (body.data.is_active !== undefined && body.data.is_active !== null) {
    if (body.data.is_active === true || body.data.is_active === 1) isActive = 1;
    else if (body.data.is_active === false || body.data.is_active === 0) isActive = 0;
    else fields.is_active = 'is_active must be true or false.';
  }
  // Email is the identity Cloudflare Access checks, so it can't be edited
  if (body.data.email !== undefined && String(body.data.email).trim().toLowerCase() !== target.email) {
    fields.email = "Email can't be changed. Add a new user instead.";
  }
  if (Object.keys(fields).length > 0) return fieldErrors(fields);

  const after = { name, role, is_active: isActive };
  const blocked = await checkRules(env, admin, target, after);
  if (blocked) return blocked;

  const changes = diff(target, after, ['name', 'role', 'is_active']);
  if (Object.keys(changes).length === 0) return json(target); // nothing to save

  return saveUser(env, admin, target, after, 'user.update', changes);
}

export async function deactivateUser(request, env, { params, admin }) {
  const id = parseId(params.id);
  if (!id) return notFound();

  const target = await getUser(env, id);
  if (!target) return notFound();

  const after = { name: target.name, role: target.role, is_active: 0 };
  const blocked = await checkRules(env, admin, target, after);
  if (blocked) return blocked;

  if (target.is_active === 0) return json(target); // already inactive

  return saveUser(env, admin, target, after, 'user.deactivate', { is_active: [1, 0] });
}

/* ---------- Rules ---------- */

// Returns an error response if this change isn't allowed, or null
async function checkRules(env, admin, target, after) {
  // An owner can't touch a super_admin, or make anyone one
  if (!canManageRoles(admin, target.role, after.role)) return onlySuperAdmin();

  if (target.id === admin.id) {
    if (after.role !== target.role) return forbidden("You can't change your own role.");
    if (after.is_active !== 1) return forbidden("You can't deactivate yourself.");
  }

  // Would this remove the last active super_admin? (The database trigger also stops it.)
  const losesSuperAdmin =
    target.role === 'super_admin' && target.is_active === 1 && (after.role !== 'super_admin' || after.is_active !== 1);
  if (losesSuperAdmin) {
    const { count } = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM users WHERE role = 'super_admin' AND is_active = 1",
    ).first();
    if (count <= 1) return conflict(LAST_SUPER_ADMIN);
  }
  return null;
}

async function saveUser(env, admin, target, after, action, changes) {
  try {
    const [update] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE users SET name = ?, role = ?, is_active = ?, updated_at = datetime('now')
         WHERE id = ? RETURNING ${COLUMNS}`,
      ).bind(after.name, after.role, after.is_active, target.id),
      auditChange(env, admin, action, `user:${target.id}`, { email: target.email, changes }),
    ]);
    const saved = update.results[0];
    if (!saved) return notFound();
    console.log(`Admin ${admin.email} ${action} user ${target.id}`);
    return json(saved);
  } catch (error) {
    // The database trigger: two super_admins demoting each other at the same moment
    if (String(error?.message || error).includes('last_active_super_admin')) return conflict(LAST_SUPER_ADMIN);
    throw error;
  }
}

/* ---------- Validation ---------- */

function checkName(value, fields) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name) fields.name = 'Name is required.';
  else if (name.length > MAX_NAME) fields.name = `Name must be ${MAX_NAME} characters or fewer.`;
  return name;
}

function checkRole(value, fields) {
  if (!ROLES.includes(value)) fields.role = `Role must be one of: ${ROLES.join(', ')}.`;
  return value;
}

async function getUser(env, id) {
  return env.DB.prepare(`SELECT ${COLUMNS} FROM users WHERE id = ?`).bind(id).first();
}

/* ---------- Responses ---------- */

function emailTaken(existing) {
  const hint = existing.is_active ? '' : ' It is inactive: reactivate it instead.';
  return fieldErrors({ email: `A user with this email already exists.${hint}` });
}

function notFound() {
  return json({ ok: false, error: 'User not found.' }, 404);
}

function forbidden(error) {
  return json({ ok: false, error }, 403);
}

function onlySuperAdmin() {
  return forbidden('Only a super_admin can add, change or remove a super_admin.');
}

function conflict(error) {
  return json({ ok: false, error }, 409);
}
