const express = require('express');
const Review = require('../models/Review');
const Order = require('../models/Order');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

// Get reviews + rating stats for a product
router.get('/:slug', async (req, res) => {
  try {
    const reviews = await Review.find({ productSlug: req.params.slug }).sort({ reviewDate: -1, createdAt: -1 });
    const total = reviews.length;
    const avg = total ? Number((reviews.reduce((s, r) => s + r.rating, 0) / total).toFixed(1)) : 0;
    res.json({ reviews, total, average: avg });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Submit genuine customer review
router.post('/:slug', async (req, res) => {
  try {
    const { customerName, customerEmail, rating, text } = req.body;
    if (!customerName || !customerEmail || !rating || !text) {
      return res.status(400).json({ message: 'All fields are required' });
    }
    if (!/^\S+@\S+\.\S+$/.test(customerEmail)) {
      return res.status(400).json({ message: 'Invalid email address' });
    }
    const numRating = Number(rating);
    if (numRating < 1 || numRating > 5) {
      return res.status(400).json({ message: 'Rating must be between 1 and 5' });
    }

    const hasOrder = await Order.exists({ customerEmail: customerEmail.toLowerCase().trim() });
    const review = await Review.create({
      productSlug: req.params.slug,
      customerName: String(customerName).trim().slice(0, 80),
      customerEmail: String(customerEmail).toLowerCase().trim(),
      rating: numRating,
      text: String(text).trim().slice(0, 1000),
      isSample: false,
      verifiedPurchase: Boolean(hasOrder),
    });

    res.status(201).json(review);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Admin: add sample review (max 20 per product)
router.post('/:slug/sample', authRequired, adminOnly, async (req, res) => {
  try {
    const count = await Review.countDocuments({ productSlug: req.params.slug, isSample: true });
    if (count >= 20) {
      return res.status(400).json({ message: 'Maximum 20 sample reviews allowed per product' });
    }
    const { customerName, rating, text, reviewDate } = req.body;
    if (!customerName || !rating || !text) {
      return res.status(400).json({ message: 'Reviewer name, rating and review text are required' });
    }
    const review = await Review.create({
      productSlug: req.params.slug,
      customerName: String(customerName).trim(),
      rating: Math.min(5, Math.max(1, Number(rating))),
      text: String(text).trim(),
      isSample: true,
      verifiedPurchase: false,
      reviewDate: reviewDate ? new Date(reviewDate) : new Date(),
    });
    res.status(201).json(review);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Admin: delete any review
router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    await Review.findByIdAndDelete(req.params.id);
    res.json({ message: 'Review deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
