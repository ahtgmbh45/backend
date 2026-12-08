const express = require('express');
const StockAlert = require('../models/StockAlert');
const Product = require('../models/Product');
const { sendRestockEmail } = require('../services/orderEmail');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Subscribe an email address for a back-in-stock notification.
router.post('/', async (req, res) => {
  try {
    const { productId, productSlug, productName, email, size, color, consent } = req.body || {};
    if (!EMAIL.test(String(email || ''))) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }
    if (!Number.isFinite(Number(productId))) {
      return res.status(400).json({ message: 'A valid product is required.' });
    }
    if (consent !== true) {
      return res.status(400).json({ message: 'Please confirm that we may email you about this product.' });
    }
    await StockAlert.updateOne(
      { productId: Number(productId), email: String(email).toLowerCase().trim(), size: size || '', color: color || '' },
      {
        $setOnInsert: {
          productId: Number(productId),
          productSlug: productSlug || '',
          productName: productName || '',
          email: String(email).toLowerCase().trim(),
          size: size || '',
          color: color || '',
          notified: false,
        },
      },
      { upsert: true }
    );
    res.status(201).json({ message: 'You will be notified as soon as this piece is back in stock.' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

/**
 * Send pending alerts for a product. Called automatically when stock returns
 * from zero, and exposed to admins for a manual retry.
 */
async function notifyStockAlerts(productId, { force = false } = {}) {
  const product = await Product.findOne({ catalogId: Number(productId) }).lean();
  if (!product || (!force && product.stock <= 0)) return { sent: 0, failed: 0 };
  const alerts = await StockAlert.find({ productId: Number(productId), notified: false });
  let sent = 0;
  let failed = 0;
  for (const alert of alerts) {
    try {
      await sendRestockEmail({ alert, product });
      alert.notified = true;
      alert.notifiedAt = new Date();
      await alert.save();
      sent += 1;
    } catch (error) {
      failed += 1;
      console.error(`Restock email failed for ${alert.email}:`, error.message);
    }
  }
  return { sent, failed };
}

// Admin: retry pending restock emails for a product.
router.post('/notify/:productId', authRequired, adminOnly, async (req, res) => {
  try {
    const result = await notifyStockAlerts(Number(req.params.productId), { force: true });
    res.json(result);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Admin: list pending alerts (useful for support).
router.get('/', authRequired, adminOnly, async (_req, res) => {
  try {
    const alerts = await StockAlert.find().sort({ createdAt: -1 }).limit(200).lean();
    res.json(alerts);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
module.exports.notifyStockAlerts = notifyStockAlerts;