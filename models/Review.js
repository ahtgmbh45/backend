const mongoose = require('mongoose');

const reviewSchema = new mongoose.Schema(
  {
    productSlug: { type: String, required: true, index: true },
    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, trim: true, lowercase: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    text: { type: String, required: true, trim: true },
    isSample: { type: Boolean, default: false },
    verifiedPurchase: { type: Boolean, default: false },
    reviewDate: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Review', reviewSchema);
