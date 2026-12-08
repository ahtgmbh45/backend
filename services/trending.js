const Product = require('../models/Product');

/**
 * Trending = pieces that actually sold recently, falling back to editorial
 * popularity when the shop is new. Returns catalogue ids so the storefront can
 * keep its static product payload intact.
 */
async function trendingProductIds(limit = 8) {
  const sold = await Product.find({ sales: { $gt: 0 } })
    .sort({ sales: -1, popular: -1 })
    .limit(limit)
    .select('catalogId')
    .lean();
  if (sold.length >= 3) return sold.map((product) => product.catalogId);

  const fallback = await Product.find()
    .sort({ popular: -1, rating: -1 })
    .limit(limit)
    .select('catalogId')
    .lean();
  return fallback.map((product) => product.catalogId);
}

module.exports = { trendingProductIds };
