const express = require('express');
const StockAlert = require('../models/StockAlert');

const router = express.Router();

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Subscribe an email address for a back-in-stock notification.
router.post('/', async (req, res) => {
  try {
    const { productId, productSlug, productName, email, size, color } = req.body || {};
    if (!EMAIL.test(String(email || ''))) {
      return res.status(400).json({ message: 'Please provide a valid email address.' });
    }
    if (!Number.isFinite(Number(productId))) {
      return res.status(400).json({ message: 'A valid product is required.' });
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

module.exports = router;
