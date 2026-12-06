const express = require('express');
const Product = require('../models/Product');
const Category = require('../models/Category');

const router = express.Router();

function serializeProduct(product) {
  const data = product.toObject ? product.toObject() : product;
  return { ...data, id: data.catalogId ?? data.id };
}

router.get('/', async (_req, res) => {
  try {
    const [products, categories] = await Promise.all([
      Product.find().sort({ popular: -1, createdAt: -1 }).lean(),
      Category.find().sort({ createdAt: 1 }).lean(),
    ]);
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({
      products: products.map(serializeProduct),
      categories,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ message: 'Unable to load catalogue.' });
  }
});

module.exports = router;
