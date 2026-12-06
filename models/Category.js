const mongoose = require('mongoose');

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, required: true, unique: true },
    subs: [{ type: String }],
    hasColors: { type: Boolean, default: true },
    hasSizes: { type: Boolean, default: true },
    navigation: { type: mongoose.Schema.Types.Mixed, default: {} },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Category', categorySchema);
