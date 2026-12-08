-- Seed data: the 12 products from data/products.json
INSERT INTO products (id, sku, name, category, description, price, stock, image) VALUES
  (1, 'PT-DRL-18V', '18V Cordless Drill Driver', 'Power Tools', 'Compact two-speed drill with two 2.0Ah batteries, charger and carry case.', 129, 14, 'images/power-tools.svg'),
  (2, 'PT-AGR-115', '115mm Angle Grinder 850W', 'Power Tools', 'Reliable grinder for cutting and grinding steel, tile and masonry.', 65, 3, 'images/power-tools.svg'),
  (3, 'PT-CSW-185', '185mm Circular Saw 1400W', 'Power Tools', 'Powerful saw with adjustable bevel and depth for clean timber cuts.', 98.5, 0, 'images/power-tools.svg'),
  (4, 'HT-HAM-16', '16oz Claw Hammer', 'Hand Tools', 'Forged steel head with a shock-absorbing fibreglass handle.', 12.5, 40, 'images/hand-tools.svg'),
  (5, 'HT-SCR-12', '12-Piece Screwdriver Set', 'Hand Tools', 'Slotted and Phillips screwdrivers with magnetic tips and soft grips.', 18, 25, 'images/hand-tools.svg'),
  (6, 'HT-TAP-8M', '8m Measuring Tape', 'Hand Tools', 'Rubber-cased tape with a locking blade and metric markings.', 7.5, 60, 'images/hand-tools.svg'),
  (7, 'PL-PVC-110', '110mm PVC Drain Pipe (6m)', 'Plumbing', 'Class 34 PVC pipe for sewer and stormwater drainage.', 24, 30, 'images/plumbing.svg'),
  (8, 'PL-TAP-15', '15mm Brass Garden Tap', 'Plumbing', 'Durable brass tap with a hose connector for outdoor use.', 9.75, 2, 'images/plumbing.svg'),
  (9, 'PL-GEY-150', '150L Electric Geyser', 'Plumbing', 'Horizontal hot water cylinder with thermostat and safety valve.', 285, 6, 'images/plumbing.svg'),
  (10, 'PA-PVA-20', 'Interior PVA Paint, White (20L)', 'Paint', 'Matt finish wall paint with good coverage for interior plaster.', 45, 18, 'images/paint.svg'),
  (11, 'PA-ROO-5', 'Roof Paint, Charcoal (5L)', 'Paint', 'Weather-resistant acrylic coating for metal and tile roofs.', 32, 9, 'images/paint.svg'),
  (12, 'PA-ROL-KIT', 'Paint Roller and Tray Kit', 'Paint', '230mm roller, extension-ready handle, tray and two brushes.', 11, 22, 'images/paint.svg');
