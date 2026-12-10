const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
  {
    catalogId: { type: Number, required: true, unique: true, index: true },
    slug: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    category: { type: String, required: true },
    sub: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    oldPrice: { type: Number, min: 0 },
    badge: { type: String },
    image: { type: String, required: true },
    images: [{ type: String }],
    imageColors: { type: Object, default: {} },
    colors: [{ type: String }],
    sizes: [{ type: String }],
    description: { type: String, default: '' },
    stock: { type: Number, default: 10, min: 0 },
    rating: { type: Number, default: 0, min: 0, max: 5 },
    reviews: { type: Number, default: 0, min: 0 },
    date: { type: Number, default: 0 },
    popular: { type: Number, default: 0 },
    sales: { type: Number, default: 0, min: 0 },
    limited: { type: Boolean, default: false },
    videoUrl: { type: String, default: '' },
    gpsrManufacturer: { type: String, default: '' },
    gpsrSafetyNotes: { type: String, default: '' },
  },
  { timestamps: true }
);

productSchema.set('toJSON', {
  transform: (_document, returned) => {
    returned.id = returned.catalogId;
    return returned;
  },
});

// Catalogue/admin listings sort by these fields. The documents also hold
// multi-megabyte base64 images, so without an index MongoDB has to sort the
// full documents in memory and fails once the 32 MB limit is reached.
productSchema.index({ sales: -1, popular: -1, createdAt: -1 });
productSchema.index({ popular: -1, rating: -1 });

module.exports = mongoose.model('Product', productSchema);
