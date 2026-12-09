/* Small helpers shared by the handlers */

// Sends a JSON response. Never cached unless the caller says otherwise.
export function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

// The media type of a request, lower-case and without parameters,
// e.g. "application/json; charset=utf-8" -> "application/json"
export function mediaType(request) {
  return (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
}

// Reads a JSON object body. Returns { data } or { response } (an error to send back).
// The body must be sent as Content-Type: application/json and be at most maxBytes.
export async function readJsonObject(request, maxBytes = 20_000) {
  if (mediaType(request) !== 'application/json') {
    return { response: json({ ok: false, error: 'Send the body as JSON (Content-Type: application/json).' }, 415) };
  }
  let data;
  try {
    const text = await request.text();
    if (text.length > maxBytes) {
      return { response: json({ ok: false, error: 'Request body is too large.' }, 413) };
    }
    data = JSON.parse(text);
  } catch {
    return { response: json({ ok: false, error: 'The request body is not valid JSON.' }, 400) };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { response: json({ ok: false, error: 'The request body must be a JSON object.' }, 400) };
  }
  return { data };
}

// "/api/admin/products/7" -> 7; anything that isn't a plain positive number -> null
export function parseId(value) {
  return /^[1-9]\d{0,9}$/.test(value || '') ? Number(value) : null;
}

// 400 with a message per field, e.g. { sku: 'This SKU is already used.' }
export function fieldErrors(fields) {
  return json({ ok: false, error: 'Please fix the highlighted fields.', fields }, 400);
}
