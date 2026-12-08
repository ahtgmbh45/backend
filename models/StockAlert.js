const mongoose = require('mongoose');

const stockAlertSchema = new mongoose.Schema(
  {
    productId: { type: Number, required: true },
    productSlug: { type: String, trim: true },
    productName: { type: String, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true },
    size: { type: String, trim: true, default: '' },
    color: { type: String, trim: true, default: '' },
    notified: { type: Boolean, default: false },
    notifiedAt: { type: Date },
  },
  { timestamps: true }
);

stockAlertSchema.index({ productId: 1, email: 1, size: 1, color: 1 }, { unique: true });

module.exports = mongoose.model('StockAlert', stockAlertSchema);
