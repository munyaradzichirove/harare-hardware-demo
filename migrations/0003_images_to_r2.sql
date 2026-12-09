-- Product images now live in the private R2 bucket (harare-hardware-images,
-- keys products/<file>) and are served by the Worker at /img/products/<file>.
-- e.g. 'images/paint.svg' -> '/img/products/paint.svg'
-- Only rows still on the old images/ path change, so re-running is harmless.
-- The images/ folder stays as a fallback (data/products.json still uses it).
UPDATE products
SET image      = '/img/products/' || substr(image, length('images/') + 1),
    updated_at = datetime('now')
WHERE image LIKE 'images/%';
