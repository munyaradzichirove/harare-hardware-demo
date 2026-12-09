/* =========================================================
   POST /api/admin/upload: upload one product image to R2 (env.IMAGES)
   (only reached after requireAdmin() passes; needs images.upload)

   Send multipart/form-data with the image in a field named "file".
   - Only JPEG, PNG and WebP. The type is decided by the file's first bytes
     ("magic bytes"), NOT by its name or the type the browser claims, so a
     renamed SVG or HTML file is rejected. SVG is never accepted: it can carry scripts.
   - At most 2 MB.
   - Saved as products/<random uuid>.<ext> with the matching content-type.
   Returns 201 { key, url } where url is the /img/... path to store on a product.
   ========================================================= */

import { json, mediaType } from '../lib/http.js';
import { auditEvent } from '../lib/audit.js';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
// The whole request may be a little bigger than the image (form field headers)
const MAX_REQUEST_BYTES = MAX_IMAGE_BYTES + 64 * 1024;

export async function uploadImage(request, env, { admin }) {
  if (mediaType(request) !== 'multipart/form-data') {
    return json({ ok: false, error: 'Send the image as multipart/form-data in a field named "file".' }, 415);
  }

  // Check the size BEFORE reading the body, so a huge upload is refused cheaply
  const length = Number(request.headers.get('Content-Length'));
  if (!Number.isFinite(length) || length <= 0) {
    return json({ ok: false, error: 'Content-Length is required.' }, 411);
  }
  if (length > MAX_REQUEST_BYTES) return tooLarge();

  let file;
  try {
    const form = await request.formData();
    file = form.get('file');
  } catch {
    return json({ ok: false, error: 'Could not read the upload.' }, 400);
  }
  if (!file || typeof file === 'string') {
    return json({ ok: false, error: 'Add the image in a field named "file".' }, 400);
  }
  if (file.size > MAX_IMAGE_BYTES) return tooLarge();
  if (file.size === 0) return json({ ok: false, error: 'The file is empty.' }, 400);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = detectImageType(bytes);
  if (!type) {
    return json({ ok: false, error: 'Only JPEG, PNG or WebP images are allowed.' }, 415);
  }

  const key = `products/${crypto.randomUUID()}.${type.ext}`;
  try {
    await env.IMAGES.put(key, bytes, { httpMetadata: { contentType: type.contentType } });
  } catch (error) {
    console.error(`Saving upload ${key} to R2 failed:`, error);
    return json({ ok: false, error: 'Could not save the image. Please try again.' }, 500);
  }

  // Record it. If the audit row can't be written, remove the image again:
  // nothing changes without an audit row.
  try {
    await auditEvent(env, admin, 'image.upload', `image:${key}`, { bytes: bytes.length, type: type.contentType }).run();
  } catch (error) {
    console.error(`Audit for upload ${key} failed, removing it:`, error);
    await env.IMAGES.delete(key).catch(() => {});
    return json({ ok: false, error: 'Could not save the image. Please try again.' }, 500);
  }

  console.log(`Admin ${admin.email} uploaded ${key} (${bytes.length} bytes)`);
  return json({ key, url: `/img/${key}` }, 201);
}

// Looks at the first bytes of the file. Returns { ext, contentType } or null.
function detectImageType(b) {
  const starts = (sig, offset = 0) => sig.every((byte, i) => b[offset + i] === byte);
  const ascii = (text) => [...text].map((c) => c.charCodeAt(0));

  if (b.length >= 3 && starts([0xff, 0xd8, 0xff])) {
    return { ext: 'jpg', contentType: 'image/jpeg' };
  }
  if (b.length >= 8 && starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { ext: 'png', contentType: 'image/png' };
  }
  // WebP: "RIFF" <4-byte size> "WEBP"
  if (b.length >= 12 && starts(ascii('RIFF')) && starts(ascii('WEBP'), 8)) {
    return { ext: 'webp', contentType: 'image/webp' };
  }
  return null;
}

function tooLarge() {
  return json({ ok: false, error: 'The image must be 2 MB or smaller.' }, 413);
}
