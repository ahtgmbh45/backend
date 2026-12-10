const express = require('express');
const Product = require('../models/Product');
const { authRequired, adminOnly } = require('../middleware/auth');
const { notifyStockAlerts } = require('./stockAlerts');
const {
  apiOrigin,
  serializeProduct: serializeLightProduct,
  sortCatalogue,
  stripInlineImagesPipeline,
} = require('../services/productPayload');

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

function listSummary(product) {
  return { _id: product._id, id: product.catalogId, catalogId: product.catalogId, slug: product.slug };
}

function sendProductWriteError(res, err) {
  const message = String(err?.message || '');
  if (/too large|BSONObj size|exceeds maximum|max.*size/i.test(message)) {
    return res.status(413).json({
      message: 'The images are too large for one product. Please use fewer or smaller images.',
    });
  }
  return res.status(400).json({ message: message || 'The product could not be saved.' });
}

router.get('/', async (req, res) => {
  try {
    const filter = {};
    if (req.query.category) filter.category = req.query.category;
    if (req.query.inStock === 'true') filter.stock = { $gt: 0 };
    // Return lightweight records (image URLs instead of inline base64) so the
    // admin dashboard does not download tens of megabytes on every load.
    const products = await Product.aggregate([
      { $match: filter },
      ...stripInlineImagesPipeline,
    ]);
    const origin = apiOrigin(req);
    res.json(sortCatalogue(products).map((product) => serializeLightProduct(product, origin)));
  } catch (err) {
    console.error('Unable to load products:', err);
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

// Full record (including the original inline image data) for the admin edit
// modal. The list endpoint intentionally omits the bytes.
router.get('/:id/full', authRequired, adminOnly, async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ message: 'Product not found' });
    res.json(serializeProduct(product));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Streams one stored image (base64 data URL, remote URL or site path) under a
// normal HTTP URL. Admin uploads live in the database as base64, which cannot
// be embedded in HTML emails and bloats the catalogue payload, so both the
// storefront and emails load the bytes from here instead.
function sendStoredImage(res, source) {
  const value = String(source || '');
  if (!value) return res.status(404).end();
  const inline = parseDataUrlImage(value);
  if (inline) {
    res.set('Content-Type', inline.contentType);
    res.set('Cache-Control', 'public, max-age=86400, immutable');
    return res.send(Buffer.from(inline.base64, 'base64'));
  }
  if (/^https?:\/\//i.test(value)) return res.redirect(value);
  const path = value.startsWith('/') ? value : `/${value}`;
  return res.redirect(`${SITE_URL}${path}`);
}

// Public endpoint for a product image (primary image).
router.get('/:catalogId/image', async (req, res) => {
  try {
    const catalogId = Number(req.params.catalogId);
    if (!Number.isFinite(catalogId)) return res.status(400).end();
    const product = await Product.findOne({ catalogId }).select('image').lean();
    return sendStoredImage(res, product?.image);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// Public endpoint for a gallery image by its position in the images array.
router.get('/:catalogId/image/:index', async (req, res) => {
  try {
    const catalogId = Number(req.params.catalogId);
    const index = Number(req.params.index);
    if (!Number.isFinite(catalogId) || !Number.isInteger(index) || index < 0) return res.status(400).end();
    const product = await Product.findOne({ catalogId }).select('images').lean();
    return sendStoredImage(res, product?.images?.[index]);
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
    res.status(201).json(listSummary(product));
  } catch (err) {
    return sendProductWriteError(res, err);
  }
});

// The admin list returns public image URLs instead of the stored base64 data.
// When an edited product is saved without replacing its images, those URLs come
// back in the payload; translate them to the original stored values so saving
// never overwrites the image bytes with a self-referencing URL.
function restoreStoredImageRefs(value, previous) {
  const match = /\/api\/products\/(\d+)\/image(?:\/(\d+))?$/.exec(String(value || ''));
  if (!match || !previous) return value;
  if (match[2] === undefined) return previous.image || value;
  const stored = previous.images && previous.images[Number(match[2])];
  return stored || value;
}

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const previous = await Product.findById(req.params.id).select('image images imageColors stock catalogId').lean();
    const body = { ...req.body };
    if (typeof body.image === 'string') body.image = restoreStoredImageRefs(body.image, previous);
    if (Array.isArray(body.images)) {
      body.images = body.images.map((image) => restoreStoredImageRefs(image, previous));
    }
    if (body.imageColors && typeof body.imageColors === 'object') {
      body.imageColors = Object.entries(body.imageColors).reduce((acc, [key, color]) => {
        acc[restoreStoredImageRefs(key, previous)] = color;
        return acc;
      }, {});
    }
    const product = await Product.findByIdAndUpdate(req.params.id, body, { new: true });
    if (!product) return res.status(404).json({ message: 'Product not found' });
    if (previous && Number(previous.stock) <= 0 && Number(product.stock) > 0) {
      setImmediate(() => {
        notifyStockAlerts(product.catalogId).catch((error) => console.error('Restock notify failed:', error.message));
      });
    }
    res.json(listSummary(product));
  } catch (err) {
    return sendProductWriteError(res, err);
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
