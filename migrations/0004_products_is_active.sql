-- Soft delete for products: admins "delete" by setting is_active = 0.
-- The row stays in the table; the public /api/products only returns is_active = 1.
-- Existing products all become active (DEFAULT 1).
ALTER TABLE products ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1));
