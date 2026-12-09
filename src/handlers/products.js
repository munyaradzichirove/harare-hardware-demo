/* GET /api/products: the public product list (active products only) */

import { json } from '../lib/http.js';

// Same fields, in the same order, as data/products.json, so the site can use either.
// Soft-deleted products (is_active = 0) are hidden from the public.
const PRODUCTS_SQL =
  'SELECT id, sku, name, category, description, price, stock, image FROM products WHERE is_active = 1 ORDER BY id';

export async function listProducts(request, env) {
  try {
    const { results } = await env.DB.prepare(PRODUCTS_SQL).all();
    // A plain array, like products.json; browsers and Cloudflare may cache it for 60 seconds
    return json(results, 200, { 'Cache-Control': 'public, max-age=60' });
  } catch (error) {
    console.error('Loading products from D1 failed:', error);
    // no-store (the json() default), so an error is never cached; the site falls back to products.json
    return json({ ok: false, error: 'Could not load products.' }, 500);
  }
}
