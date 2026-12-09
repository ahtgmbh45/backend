const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true },
    role: { type: String, enum: ['user', 'manager', 'admin'], default: 'user' },
    // Admin panel sections this staff account is allowed to open.
    permissions: { type: [String], default: [] },
  },
  { timestamps: true }
);

// Loyalty and retention fields used by the VIP club, referral programme and
// welcome offer. Points are credited when an order is created/paid.
userSchema.add({
  points: { type: Number, default: 0, min: 0 },
  tier: { type: String, enum: ['Silver', 'Gold', 'Black'], default: 'Silver' },
  referralCode: { type: String, default: '', index: true },
  referredBy: { type: String, default: '' },
  marketingConsent: { type: Boolean, default: false },
  birthday: { type: String, default: '' },
});

module.exports = mongoose.model('User', userSchema);
