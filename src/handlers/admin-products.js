/* =========================================================
   Admin product API (only reached after requireAdmin() passes)
   - GET    /api/admin/products      all products, including inactive  (products.read)
   - POST   /api/admin/products      create                            (products.write)
   - PUT    /api/admin/products/:id  update (send every field)         (products.write;
                                     changing is_active also needs products.delete)
   - DELETE /api/admin/products/:id  soft delete (is_active = 0)       (products.delete)

   Every change is saved together with its audit_log row (see src/lib/audit.js).

   Every query is a prepared statement: values are passed with bind(),
   never pasted into the SQL text, so input can't change the query.
   ========================================================= */

import { json, readJsonObject, parseId, fieldErrors } from '../lib/http.js';
import { auditChange, auditInsert, diff } from '../lib/audit.js';
import { can } from '../lib/permissions.js';

const COLUMNS = 'id, sku, name, category, description, price, stock, image, is_active, created_at, updated_at';

// Image paths an admin may set: an R2 image (/img/products/<file>) or the old images/ fallback
const IMAGE_PATH_PATTERN = /^(\/img\/products\/|images\/)[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const SKU_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const MAX_PRICE = 1_000_000;
const MAX_STOCK = 1_000_000;
// Fields compared for the audit log
const AUDITED_FIELDS = ['sku', 'name', 'category', 'description', 'price', 'stock', 'image', 'is_active'];

/* ---------- Handlers ---------- */

export async function listAllProducts(request, env) {
  const { results } = await env.DB.prepare(`SELECT ${COLUMNS} FROM products ORDER BY id`).all();
  return json(results);
}

export async function createProduct(request, env, { admin }) {
  const body = await readJsonObject(request);
  if (body.response) return body.response;

  const checked = validateProduct(body.data);
  if (checked.fields) return fieldErrors(checked.fields);
  const p = checked.value;

  if (await skuTaken(env, p.sku)) return fieldErrors({ sku: 'This SKU is already used by another product.' });

  const isActive = p.is_active ?? 1;
  try {
    const [insert] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO products (sku, name, category, description, price, stock, image, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         RETURNING ${COLUMNS}`,
      ).bind(p.sku, p.name, p.category, p.description, p.price, p.stock, p.image, isActive),
      auditInsert(env, admin, 'product.create', 'product:', { ...p, is_active: isActive }),
    ]);
    const created = insert.results[0];
    console.log(`Admin ${admin.email} created product ${created.id} (${created.sku})`);
    return json(created, 201);
  } catch (error) {
    return writeFailed(error, 'Creating product');
  }
}

export async function updateProduct(request, env, { params, admin }) {
  const id = parseId(params.id);
  if (!id) return notFound();

  const body = await readJsonObject(request);
  if (body.response) return body.response;

  const checked = validateProduct(body.data);
  if (checked.fields) return fieldErrors(checked.fields);
  const p = checked.value;

  const before = await getProduct(env, id);
  if (!before) return notFound();

  // is_active: keep the current value unless the request sets it.
  // Hiding or restoring a product is a delete-level action, not an edit.
  const after = { ...p, is_active: p.is_active ?? before.is_active };
  if (after.is_active !== before.is_active && !can(admin, 'products.delete')) {
    return json({ ok: false, error: "Your role can't hide or restore products." }, 403);
  }

  if (await skuTaken(env, p.sku, id)) return fieldErrors({ sku: 'This SKU is already used by another product.' });

  const changes = diff(before, after, AUDITED_FIELDS);
  if (Object.keys(changes).length === 0) return json(before); // nothing to save

  try {
    const [update] = await env.DB.batch([
      env.DB.prepare(
        `UPDATE products
         SET sku = ?, name = ?, category = ?, description = ?, price = ?, stock = ?, image = ?,
             is_active = ?, updated_at = datetime('now')
         WHERE id = ?
         RETURNING ${COLUMNS}`,
      ).bind(p.sku, p.name, p.category, p.description, p.price, p.stock, p.image, after.is_active, id),
      auditChange(env, admin, 'product.update', `product:${id}`, { sku: p.sku, changes }),
    ]);
    const updated = update.results[0];
    if (!updated) return notFound();
    console.log(`Admin ${admin.email} updated product ${id}`);
    return json(updated);
  } catch (error) {
    return writeFailed(error, 'Updating product');
  }
}

export async function deleteProduct(request, env, { params, admin }) {
  const id = parseId(params.id);
  if (!id) return notFound();

  const before = await getProduct(env, id);
  if (!before) return notFound();
  if (before.is_active === 0) return json({ ok: true, id, is_active: 0 }); // already hidden

  // Soft delete: the row stays (orders, history) but the public site hides it
  await env.DB.batch([
    env.DB.prepare(`UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ?`).bind(id),
    auditChange(env, admin, 'product.delete', `product:${id}`, { sku: before.sku, name: before.name }),
  ]);
  console.log(`Admin ${admin.email} deactivated product ${id}`);
  return json({ ok: true, id, is_active: 0 });
}

/* ---------- Validation ---------- */

// Returns { value } with clean fields, or { fields: { name: 'message', ... } }
function validateProduct(data) {
  const fields = {};
  const text = (v) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

  const name = text(data.name);
  if (!name) fields.name = 'Name is required.';
  else if (name.length > 120) fields.name = 'Name must be 120 characters or fewer.';

  const sku = text(data.sku);
  if (!sku) fields.sku = 'SKU is required.';
  else if (sku.length > 40 || !SKU_PATTERN.test(sku)) {
    fields.sku = 'SKU must be up to 40 letters, digits, - or _, e.g. PT-DRL-18V.';
  }

  const category = text(data.category);
  if (!category) fields.category = 'Category is required.';
  else if (category.length > 60) fields.category = 'Category must be 60 characters or fewer.';

  const description = text(data.description);
  if (description.length > 1000) fields.description = 'Description must be 1000 characters or fewer.';

  const price = toNumber(data.price);
  if (price === null) fields.price = 'Price is required and must be a number.';
  else if (price < 0) fields.price = 'Price must be 0 or more.';
  else if (price > MAX_PRICE) fields.price = `Price must be ${MAX_PRICE} or less.`;

  const stock = toNumber(data.stock);
  if (stock === null || !Number.isInteger(stock)) fields.stock = 'Stock is required and must be a whole number.';
  else if (stock < 0) fields.stock = 'Stock must be 0 or more.';
  else if (stock > MAX_STOCK) fields.stock = `Stock must be ${MAX_STOCK} or less.`;

  const image = text(data.image);
  if (image && (image.length > 200 || !IMAGE_PATH_PATTERN.test(image) || image.includes('..'))) {
    fields.image = 'Image must be an uploaded image path like /img/products/<file>.';
  }

  // Optional: true/false or 1/0. Missing means "default" (active on create, unchanged on update).
  let isActive = null;
  if (data.is_active !== undefined && data.is_active !== null) {
    if (data.is_active === true || data.is_active === 1) isActive = 1;
    else if (data.is_active === false || data.is_active === 0) isActive = 0;
    else fields.is_active = 'is_active must be true or false.';
  }

  if (Object.keys(fields).length > 0) return { fields };
  return {
    value: {
      name,
      sku,
      category,
      description: description || null,
      price: Math.round(price * 100) / 100, // cents
      stock,
      image: image || null,
      is_active: isActive,
    },
  };
}

// A JSON number, or a numeric string like "12.50" (from a form). Anything else -> null.
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  return null;
}

async function getProduct(env, id) {
  return env.DB.prepare(`SELECT ${COLUMNS} FROM products WHERE id = ?`).bind(id).first();
}

async function skuTaken(env, sku, exceptId = 0) {
  const row = await env.DB.prepare('SELECT id FROM products WHERE sku = ? AND id != ?').bind(sku, exceptId).first();
  return row !== null;
}

/* ---------- Responses ---------- */

function notFound() {
  return json({ ok: false, error: 'Product not found.' }, 404);
}

function writeFailed(error, action) {
  // Two admins saving the same SKU at the same moment: the UNIQUE constraint catches it
  if (String(error?.message || error).includes('UNIQUE constraint failed: products.sku')) {
    return fieldErrors({ sku: 'This SKU is already used by another product.' });
  }
  console.error(`${action} failed:`, error);
  return json({ ok: false, error: 'Could not save the product. Please try again.' }, 500);
}
