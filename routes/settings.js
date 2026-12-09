const express = require('express');
const SiteSetting = require('../models/SiteSetting');
const { authRequired, adminOnly } = require('../middleware/auth');
const { notificationRecipients, supportEmailAddress } = require('../services/siteSettings');

const router = express.Router();

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeList(value) {
  const list = Array.isArray(value)
    ? value
    : String(value || '').split(/[,;]/);
  return [...new Set(list.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
}

// Admin: read the owner-editable email settings.
router.get('/', authRequired, adminOnly, async (_req, res) => {
  try {
    const settings = await SiteSetting.findOne({ singleton: 'default' }).lean();
    res.json({
      notificationEmail: settings?.notificationEmail || '',
      supportEmail: settings?.supportEmail || '',
      effectiveNotificationEmail: await notificationRecipients(),
      effectiveSupportEmail: await supportEmailAddress(),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin: update the owner-editable email settings.
router.put('/', authRequired, adminOnly, async (req, res) => {
  try {
    const notificationEmail = normalizeList(req.body.notificationEmail).join(',');
    const supportEmail = normalizeList(req.body.supportEmail).join(',');

    if (notificationEmail && !notificationEmail.split(',').every((mail) => EMAIL_PATTERN.test(mail))) {
      return res.status(400).json({ message: 'Enter valid notification email addresses.' });
    }
    if (supportEmail && !EMAIL_PATTERN.test(supportEmail)) {
      return res.status(400).json({ message: 'Enter a valid support email address.' });
    }

    const settings = await SiteSetting.findOneAndUpdate(
      { singleton: 'default' },
      { $set: { notificationEmail, supportEmail } },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    res.json({
      notificationEmail: settings.notificationEmail,
      supportEmail: settings.supportEmail,
      effectiveNotificationEmail: await notificationRecipients(),
      effectiveSupportEmail: await supportEmailAddress(),
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = router;
