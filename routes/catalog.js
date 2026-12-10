const express = require('express');
const Product = require('../models/Product');
const Category = require('../models/Category');
const { trendingProductIds } = require('../services/trending');
const {
  apiOrigin,
  serializeProduct,
  sortCatalogue,
  stripInlineImagesPipeline,
} = require('../services/productPayload');

const router = express.Router();

router.get('/', async (req, res) => {
  try {
    // The pipeline strips multi-megabyte inline images. The sort runs in Node
    // afterwards because Atlas M0 rejects external sorts and sorting the raw
    // documents exceeds the 32 MB in-memory limit.
    const [products, categories, trending] = await Promise.all([
      Product.aggregate(stripInlineImagesPipeline),
      Category.find().sort({ createdAt: 1 }).lean(),
      trendingProductIds(),
    ]);
    const origin = apiOrigin(req);
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({
      products: sortCatalogue(products).map((product) => serializeProduct(product, origin)),
      categories,
      trending,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('Unable to load catalogue:', err);
    res.status(500).json({ message: 'Unable to load catalogue.' });
  }
});

module.exports = router;
