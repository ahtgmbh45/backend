const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    customerName: { type: String, required: true },
    customerEmail: { type: String, required: true },
    deliveryType: { type: String, enum: ['ship', 'pickup'], default: 'ship' },
    address: { type: String, default: '' },
    items: [
      {
        catalogId: Number,
        slug: String,
        name: String,
        price: Number,
        qty: Number,
        size: String,
        color: String,
      },
    ],
    addOns: [
      {
        label: String,
        price: Number,
      },
    ],
    total: { type: Number, required: true },
    subtotal: { type: Number, default: 0 },
    shipping: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    couponCode: { type: String, default: '' },
    couponDiscount: { type: Number, default: 0 },
    couponPercent: { type: Number, default: 0 },
    pointsEarned: { type: Number, default: 0 },
    loyaltyCredited: { type: Boolean, default: false },
    salesCounted: { type: Boolean, default: false },
    giftMessage: { type: String, default: '' },
    giftWrap: { type: String, default: '' },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded'],
      default: 'pending',
    },
    paymentProvider: { type: String, default: '' },
    paymentReference: { type: String, default: '' },
    emailSentAt: { type: Date },
    inventoryState: {
      type: String,
      enum: ['none', 'reserved', 'committed', 'released'],
      default: 'none',
    },
    reservationExpiresAt: { type: Date },
    status: {
      type: String,
      enum: ['Pending', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Returned', 'Cancelled'],
      default: 'Pending',
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('Order', orderSchema);
