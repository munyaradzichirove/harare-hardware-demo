/* =========================================================
   Harare Hardware demo: Cloudflare Worker
   - POST /api/contact  -> validate the enquiry and email it
   - everything else    -> serve the static site (env.ASSETS)

   Settings come from wrangler.jsonc:
     env.FROM_ADDRESS, env.TO_ADDRESS, env.SHOP_NAME  (vars)
     env.CONTACT_EMAIL                                (send_email binding)
     env.ASSETS                                       (static files)
   ========================================================= */

// Cloudflare's built-in email API (no npm package needed)
import { EmailMessage } from 'cloudflare:email';

// The only enquiry types the form is allowed to send
const ENQUIRY_TYPES = ['General enquiry', 'Quote request', 'Product question', 'Delivery', 'Support'];

// Reject request bodies bigger than this (bytes); a real enquiry is far smaller
const MAX_BODY_BYTES = 20_000;

/* ---------- Entry point ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Our one API route
    if (url.pathname === '/api/contact') {
      if (request.method !== 'POST') {
        return json({ ok: false, error: 'Method not allowed. Use POST.' }, 405, { Allow: 'POST' });
      }
      return handleContact(request, env);
    }

    // Anything else: hand the request to the static site, unchanged
    return env.ASSETS.fetch(request);
  },
};

/* ---------- POST /api/contact ---------- */

async function handleContact(request, env) {
  // 1) Read and parse the JSON body
  let data;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return json({ ok: false, error: 'Your enquiry is too long. Please shorten it and try again.' }, 400);
    }
    data = JSON.parse(text);
  } catch {
    return json({ ok: false, error: 'We could not read your enquiry. Please try again.' }, 400);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return json({ ok: false, error: 'We could not read your enquiry. Please try again.' }, 400);
  }

  // 2) Validate on the server (never trust the browser's checks alone)
  const result = validate(data);
  if (result.error) {
    return json({ ok: false, error: result.error }, 400);
  }
  const enquiry = result.value;

  // 3) Build the raw email and send it through Email Routing
  try {
    const raw = buildEmail(enquiry, env);
    const message = new EmailMessage(env.FROM_ADDRESS, env.TO_ADDRESS, raw);
    await env.CONTACT_EMAIL.send(message);
  } catch (error) {
    // Shows up in the Worker's logs (observability is enabled in wrangler.jsonc)
    console.error('Sending enquiry email failed:', error);
    return json({
      ok: false,
      error: `Could not send your enquiry, please try again or email ${env.FROM_ADDRESS}`,
    }, 500);
  }

  return json({ ok: true });
}

/* ---------- Validation ---------- */

// Turns any value into a trimmed string ('' if missing)
function str(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

// Removes carriage returns and line feeds. Values that go into email
// headers must be one line, or an attacker could add their own headers
// (e.g. a hidden "Bcc:") - this is called "header injection".
function oneLine(value) {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

// Returns { value } with clean fields, or { error } with a friendly message
function validate(data) {
  const name = oneLine(str(data.name));
  const email = oneLine(str(data.email));
  const phone = oneLine(str(data.phone));
  const type = oneLine(str(data.type));
  const product = oneLine(str(data.product));
  const message = str(data.message);
  const page = oneLine(str(data.page)).slice(0, 500);
  const submittedAt = oneLine(str(data.submittedAt)).slice(0, 50);

  if (!name) return { error: 'Please enter your full name.' };
  if (name.length > 100) return { error: 'Your name must be 100 characters or fewer.' };

  if (!email) return { error: 'Please enter your email address.' };
  if (email.length > 254 || !/^[^\s@<>",]+@[^\s@<>",]+\.[^\s@<>",]{2,}$/.test(email)) {
    return { error: 'Please enter a valid email address, e.g. name@example.com.' };
  }

  if (!ENQUIRY_TYPES.includes(type)) return { error: 'Please choose a valid enquiry type.' };

  if (message.length < 10) return { error: 'Please enter a message of at least 10 characters.' };
  if (message.length > 2000) return { error: 'Your message must be 2000 characters or fewer.' };

  if (phone.length > 30) return { error: 'Your phone number must be 30 characters or fewer.' };
  if (product.length > 150) return { error: 'The product name must be 150 characters or fewer.' };

  // Quantity is optional: missing, null or '' means "not given"
  let quantity = null;
  if (data.quantity !== undefined && data.quantity !== null && data.quantity !== '') {
    quantity = Number(data.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) {
      return { error: 'Quantity must be a whole number between 1 and 100000.' };
    }
  }

  return { value: { name, email, phone, type, product, quantity, message, page, submittedAt } };
}

/* ---------- Building the email ---------- */

// Builds a complete raw email (headers + blank line + body), as Email Routing expects
function buildEmail(enquiry, env) {
  const fromDomain = env.FROM_ADDRESS.split('@')[1];

  // Each header is one "Name: value" line; email lines end with CRLF (\r\n)
  const headers = [
    `From: ${formatAddress(`${env.SHOP_NAME} Website`, env.FROM_ADDRESS)}`,
    `To: ${env.TO_ADDRESS}`,
    `Reply-To: ${formatAddress(enquiry.name, enquiry.email)}`, // "Reply" goes to the visitor
    `Subject: ${encodeHeader(`New ${enquiry.type} from ${enquiry.name}`)}`,
    `Date: ${rfc2822Date(new Date())}`,
    `Message-ID: <${crypto.randomUUID()}@${fromDomain}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    // Base64 keeps non-English characters and very long lines safe in transit
    'Content-Transfer-Encoding: base64',
  ];

  // The readable part: every field on its own labelled line
  const body = [
    `New enquiry from the ${env.SHOP_NAME} website`,
    '',
    `Name:          ${enquiry.name}`,
    `Email:         ${enquiry.email}`,
    `Phone:         ${enquiry.phone || '-'}`,
    `Enquiry type:  ${enquiry.type}`,
    `Product:       ${enquiry.product || '-'}`,
    `Quantity:      ${enquiry.quantity ?? '-'}`,
    '',
    'Message:',
    enquiry.message,
    '',
    '---',
    `Page:          ${enquiry.page || '-'}`,
    `Submitted at:  ${enquiry.submittedAt || '-'}`,
    `Received at:   ${new Date().toISOString()}`,
    '',
    'Reply to this email to answer the customer directly.',
  ].join('\r\n');

  return `${headers.join('\r\n')}\r\n\r\n${wrap76(base64Utf8(body))}\r\n`;
}

// "Display Name" <address>, safely quoted or encoded
function formatAddress(displayName, address) {
  const clean = oneLine(displayName);
  if (/^[\x20-\x7e]*$/.test(clean)) {
    // Plain ASCII: put it in quotes and escape any quotes/backslashes inside
    return `"${clean.replace(/(["\\])/g, '\\$1')}" <${address}>`;
  }
  return `${encodeHeader(clean)} <${address}>`;
}

// Header values must be ASCII. Non-ASCII text (e.g. "Tafadzwa Ndlovú") is
// sent as "encoded words": =?UTF-8?B?<base64>?=, split into short chunks.
function encodeHeader(text) {
  const clean = oneLine(text);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  const chars = Array.from(clean); // split by character, not by byte
  const words = [];
  for (let i = 0; i < chars.length; i += 12) {
    words.push(`=?UTF-8?B?${base64Utf8(chars.slice(i, i + 12).join(''))}?=`);
  }
  return words.join('\r\n '); // a CRLF followed by a space continues the header
}

// UTF-8 text -> base64
function base64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

// Email lines should be short; base64 is wrapped at 76 characters
function wrap76(text) {
  return text.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

// RFC 2822 date, e.g. "Mon, 07 Dec 2026 10:00:00 +0000"
function rfc2822Date(date) {
  return date.toUTCString().replace('GMT', '+0000');
}

/* ---------- Helpers ---------- */

// Sends a JSON response with the right headers
function json(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}
