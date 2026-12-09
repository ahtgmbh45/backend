const SiteSetting = require('../models/SiteSetting');

const DEFAULT_SUPPORT_EMAIL = 'care@velouraluxea.com';
const DEFAULT_NOTIFICATION_EMAIL = 'ahtgmbh45@gmail.com';

function toAddressList(value) {
  return [
    ...new Set(
      String(value || '')
        .split(/[,;]/)
        .map((item) => String(item).trim().toLowerCase())
        .filter(Boolean)
    ),
  ];
}

async function loadSettings() {
  try {
    const settings = await SiteSetting.findOne({ singleton: 'default' }).lean();
    return settings || { notificationEmail: '', supportEmail: '' };
  } catch (error) {
    console.error('Site settings lookup failed:', error.message);
    return { notificationEmail: '', supportEmail: '' };
  }
}

// Where new-order notifications are delivered. The dashboard value wins so the
// owner can move alerts without a redeploy; the environment is the fallback.
async function notificationRecipients() {
  const settings = await loadSettings();
  const configured = toAddressList(
    settings.notificationEmail || process.env.ADMIN_ORDER_EMAIL || DEFAULT_NOTIFICATION_EMAIL
  );
  return configured.length ? configured : [DEFAULT_NOTIFICATION_EMAIL];
}

// The address customers are told to contact, used in email footers and links.
async function supportEmailAddress() {
  const settings = await loadSettings();
  return settings.supportEmail || process.env.SUPPORT_EMAIL || DEFAULT_SUPPORT_EMAIL;
}

module.exports = {
  loadSettings,
  notificationRecipients,
  supportEmailAddress,
  DEFAULT_SUPPORT_EMAIL,
  DEFAULT_NOTIFICATION_EMAIL,
};
