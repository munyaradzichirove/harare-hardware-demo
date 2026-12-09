/* GET/HEAD /img/<key>: product images from the private R2 bucket (env.IMAGES) */

// Only keys like "products/paint.svg": the products/ prefix, then one plain
// file name (letters, digits, . _ -). No sub-folders, no "..", nothing else in the bucket.
export const IMAGE_KEY_PATTERN = /^products\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

// Sent with every image response. The CSP blocks scripts, so an SVG can't run
// code even if opened directly; nosniff stops browsers guessing a different type.
const IMAGE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

export async function getImage(request, env, { url }) {
  let key;
  try {
    key = decodeURIComponent(url.pathname.slice('/img/'.length));
  } catch {
    return imageNotFound(); // badly encoded path, e.g. "%E0"
  }
  if (!IMAGE_KEY_PATTERN.test(key) || key.includes('..')) {
    return imageNotFound();
  }

  let object;
  try {
    // onlyIf: R2 compares If-None-Match with the stored ETag for us. When they
    // match, it returns the object's details but no body: that means "send 304".
    object = await env.IMAGES.get(key, { onlyIf: request.headers });
  } catch (error) {
    console.error(`Reading ${key} from R2 failed:`, error);
    return new Response('Could not load image.', {
      status: 500,
      headers: { 'Cache-Control': 'no-store', ...IMAGE_SECURITY_HEADERS },
    });
  }
  if (object === null) return imageNotFound();

  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType || 'application/octet-stream',
    'Cache-Control': 'public, max-age=86400', // browsers and Cloudflare may keep it for 1 day
    ETag: object.httpEtag, // the ETag in quotes, ready to use as a header
    ...IMAGE_SECURITY_HEADERS,
  });

  // No body means the browser's copy is still current
  if (!('body' in object)) {
    return new Response(null, { status: 304, headers });
  }

  headers.set('Content-Length', String(object.size));
  return new Response(request.method === 'HEAD' ? null : object.body, { status: 200, headers });
}

function imageNotFound() {
  return new Response('Image not found.', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...IMAGE_SECURITY_HEADERS },
  });
}
