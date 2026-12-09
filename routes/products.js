const express = require('express');
const Product = require('../models/Product');
const { authRequired, adminOnly } = require('../middleware/auth');
const { notifyStockAlerts } = require('./stockAlerts');

const router = express.Router();

const SITE_URL = process.env.SITE_URL || 'https://velouraluxea.com';

function serializeProduct(product) {
  const data = product.toObject ? product.toObject() : product;
  return { ...data, id: data.catalogId ?? data.id };
}

function parseDataUrlImage(value) {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(String(value || ''));
  return match ? { contentType: match[1], base64: match[2] } : null;
}

router.get('/', async (req, res) => {
  try {
    const filter = {};
    if (req.query.category) filter.category = req.query.category;
    if (req.query.inStock === 'true') filter.stock = { $gt: 0 };
    const products = await Product.find(filter).sort({ sales: -1, popular: -1, createdAt: -1 });
    res.json(products.map(serializeProduct));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/slug/:slug', async (req, res) => {
  try {
    const product = await Product.findOne({ slug: req.params.slug });
    if (!product) return res.status(404).json({ message: 'Product not found' });
    res.json(serializeProduct(product));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Public endpoint for a product image. Admin uploads are stored as base64 data
// URLs, which cannot be embedded in HTML emails; this exposes the same bytes
// under a normal HTTP URL that email clients and the storefront can load.
router.get('/:catalogId/image', async (req, res) => {
  try {
    const catalogId = Number(req.params.catalogId);
    if (!Number.isFinite(catalogId)) return res.status(400).end();
    const product = await Product.findOne({ catalogId }).select('image').lean();
    const image = String(product?.image || '');
    if (!image) return res.status(404).end();

    const inline = parseDataUrlImage(image);
    if (inline) {
      res.set('Content-Type', inline.contentType);
      res.set('Cache-Control', 'public, max-age=86400');
      return res.send(Buffer.from(inline.base64, 'base64'));
    }
    if (/^https?:\/\//i.test(image)) return res.redirect(image);
    const path = image.startsWith('/') ? image : `/${image}`;
    return res.redirect(`${SITE_URL}${path}`);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  try {
    const lastProduct = await Product.findOne().sort({ catalogId: -1 }).select('catalogId').lean();
    const product = await Product.create({
      ...req.body,
      catalogId: Number(req.body.catalogId) || (lastProduct?.catalogId || 0) + 1,
      slug: String(req.body.slug || req.body.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      images: Array.isArray(req.body.images) && req.body.images.length ? req.body.images : [req.body.image],
      sizes: Array.isArray(req.body.sizes) && req.body.sizes.length ? req.body.sizes : ['One size'],
      colors: Array.isArray(req.body.colors) ? req.body.colors : [],
    });
    res.status(201).json(product);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const previous = await Product.findById(req.params.id).select('stock catalogId').lean();
    const product = await Product.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!product) return res.status(404).json({ message: 'Product not found' });
    if (previous && Number(previous.stock) <= 0 && Number(product.stock) > 0) {
      setImmediate(() => {
        notifyStockAlerts(product.catalogId).catch((error) => console.error('Restock notify failed:', error.message));
      });
    }
    res.json(product);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) return res.status(404).json({ message: 'Product not found' });
    res.json({ message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
