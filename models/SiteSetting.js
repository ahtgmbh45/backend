const mongoose = require('mongoose');

// A single document holds the store settings the owner can change from the
// Admin Dashboard. Values left empty fall back to the environment defaults.
const siteSettingSchema = new mongoose.Schema(
  {
    singleton: { type: String, default: 'default', unique: true, trim: true },
    notificationEmail: { type: String, default: '', trim: true, lowercase: true },
    supportEmail: { type: String, default: '', trim: true, lowercase: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('SiteSetting', siteSettingSchema);
