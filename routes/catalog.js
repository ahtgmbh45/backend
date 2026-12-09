const express = require('express');
const Product = require('../models/Product');
const Category = require('../models/Category');
const { trendingProductIds } = require('../services/trending');

const router = express.Router();

// Public origin of this API, used to build absolute image URLs that the
// storefront (a different domain) can load directly.
function apiOrigin(req) {
  const configured = process.env.PUBLIC_API_URL || process.env.RENDER_EXTERNAL_URL;
  if (configured) return configured.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

const INLINE_IMAGE = '^data:image/';

// Admin uploads are stored as multi-megabyte base64 data URLs inside the
// product documents. Shipping those to a visitor would make the catalogue
// response tens of megabytes and very slow, so the aggregation strips the
// bytes in MongoDB itself and returns lightweight markers instead. The real
// bytes are streamed on demand from /api/products/:catalogId/image/:index.
const catalogPipeline = [
  { $sort: { sales: -1, popular: -1, createdAt: -1 } },
  {
    $set: {
      image: {
        $cond: [
          { $regexMatch: { input: { $ifNull: ['$image', ''] }, regex: INLINE_IMAGE } },
          '',
          { $ifNull: ['$image', ''] },
        ],
      },
      images: {
        $map: {
          input: { $ifNull: ['$images', []] },
          as: 'img',
          in: {
            $cond: [
              { $regexMatch: { input: { $ifNull: ['$$img', ''] }, regex: INLINE_IMAGE } },
              '',
              '$$img',
            ],
          },
        },
      },
      imageColorEntries: {
        $map: {
          input: { $objectToArray: { $ifNull: ['$imageColors', {}] } },
          as: 'entry',
          in: {
            $let: {
              vars: { idx: { $indexOfArray: [{ $ifNull: ['$images', []] }, '$$entry.k'] } },
              in: {
                i: { $cond: [{ $eq: ['$$idx', -1] }, -1, '$$idx'] },
                c: '$$entry.v',
                k: {
                  $cond: [
                    {
                      $and: [
                        { $eq: ['$$idx', -1] },
                        { $not: { $regexMatch: { input: { $ifNull: ['$$entry.k', ''] }, regex: INLINE_IMAGE } } },
                      ],
                    },
                    '$$entry.k',
                    '',
                  ],
                },
              },
            },
          },
        },
      },
    },
  },
  { $unset: 'imageColors' },
];

function serializeProduct(data, origin) {
  const catalogId = data.catalogId ?? data.id;
  const image = (index) => (index === undefined
    ? `${origin}/api/products/${catalogId}/image`
    : `${origin}/api/products/${catalogId}/image/${index}`);

  const rawImages = Array.isArray(data.images) ? data.images : [];
  // An empty marker means the stored value was an inline base64 data URL.
  const images = rawImages.map((source, index) => (source === '' ? image(index) : source));

  const imageColors = {};
  for (const entry of data.imageColorEntries || []) {
    const key = entry.i >= 0 ? images[entry.i] : entry.k;
    if (key) imageColors[key] = entry.c;
  }

  const { imageColorEntries, ...rest } = data;
  return { ...rest, id: catalogId, image: data.image === '' ? image() : data.image, images, imageColors };
}

router.get('/', async (req, res) => {
  try {
    const [products, categories, trending] = await Promise.all([
      Product.aggregate(catalogPipeline),
      Category.find().sort({ createdAt: 1 }).lean(),
      trendingProductIds(),
    ]);
    const origin = apiOrigin(req);
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    res.json({
      products: products.map((product) => serializeProduct(product, origin)),
      categories,
      trending,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    res.status(500).json({ message: 'Unable to load catalogue.' });
  }
});

module.exports = router;
