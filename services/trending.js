const Product = require('../models/Product');

/**
 * Trending = pieces that actually sold recently, falling back to editorial
 * popularity when the shop is new. Returns catalogue ids so the storefront can
 * keep its static product payload intact.
 *
 * Product documents can contain multi-megabyte inline base64 images, so the
 * sort is run on a projection that only keeps the small ranking fields. Sorting
 * the full documents exceeds MongoDB's 32 MB in-memory sort limit (Atlas M0
 * does not allow external sorting).
 */
async function trendingProductIds(limit = 8) {
  const sold = await Product.aggregate([
    { $match: { sales: { $gt: 0 } } },
    { $project: { catalogId: 1, sales: 1, popular: 1 } },
    { $sort: { sales: -1, popular: -1 } },
    { $limit: limit },
  ]);
  if (sold.length >= 3) return sold.map((product) => product.catalogId);

  const fallback = await Product.aggregate([
    { $project: { catalogId: 1, popular: 1, rating: 1 } },
    { $sort: { popular: -1, rating: -1 } },
    { $limit: limit },
  ]);
  return fallback.map((product) => product.catalogId);
}

module.exports = { trendingProductIds };
