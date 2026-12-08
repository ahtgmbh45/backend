const express = require('express');
const Coupon = require('../models/Coupon');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

const WELCOME_CODE = 'WELCOME10';
const WELCOME_PERCENT = 10;

function computeDiscount(coupon, subtotal) {
  const base = Math.max(0, Number(subtotal) || 0);
  if (coupon.percent > 0) return Math.round(base * (coupon.percent / 100) * 100) / 100;
  if (coupon.amount > 0) return Math.round(Math.min(base, coupon.amount) * 100) / 100;
  return 0;
}

function isUsable(coupon, subtotal) {
  if (!coupon || !coupon.active) return false;
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) return false;
  if (coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) return false;
  if (coupon.minOrder > 0 && Number(subtotal) < coupon.minOrder) return false;
  return true;
}

async function findCoupon(code) {
  const normalized = String(code || '').trim().toUpperCase();
  if (!normalized) return null;
  const stored = await Coupon.findOne({ code: normalized });
  if (stored) return stored.toObject();
  // The welcome offer must work before the catalogue has been seeded.
  if (normalized === WELCOME_CODE) {
    return {
      code: WELCOME_CODE,
      percent: WELCOME_PERCENT,
      amount: 0,
      minOrder: 0,
      usageLimit: 0,
      usedCount: 0,
      active: true,
      description: 'Welcome offer for new customers',
    };
  }
  return null;
}

async function resolveCoupon(code, subtotal) {
  const coupon = await findCoupon(code);
  if (!coupon) return { ok: false, reason: 'unknown' };
  if (!isUsable(coupon, subtotal)) {
    const reason = coupon.minOrder > 0 && Number(subtotal) < coupon.minOrder
      ? 'min-order'
      : coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()
        ? 'expired'
        : 'inactive';
    return { ok: false, reason, coupon };
  }
  return { ok: true, coupon, discount: computeDiscount(coupon, subtotal) };
}

// Public: validate a coupon before checkout.
router.post('/validate', async (req, res) => {
  try {
    const subtotal = Number(req.body?.subtotal || 0);
    const result = await resolveCoupon(req.body?.code, subtotal);
    if (!result.ok) {
      const message = result.reason === 'min-order'
        ? `This code is valid from a subtotal of €${Number(result.coupon.minOrder).toFixed(2)}.`
        : result.reason === 'expired'
          ? 'This code has expired.'
          : 'This code is not valid.';
      return res.status(400).json({ valid: false, message });
    }
    res.json({
      valid: true,
      code: result.coupon.code,
      percent: result.coupon.percent || 0,
      amount: result.coupon.amount || 0,
      discount: result.discount,
      message: `${result.coupon.code} applied.`,
    });
  } catch (err) {
    res.status(400).json({ valid: false, message: err.message });
  }
});

router.get('/', authRequired, adminOnly, async (_req, res) => {
  try {
    const coupons = await Coupon.find().sort({ createdAt: -1 });
    res.json(coupons);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  try {
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9-]{3,32}$/.test(code)) return res.status(400).json({ message: 'Use a code of 3–32 letters, numbers or dashes.' });
    const coupon = await Coupon.create({
      code,
      percent: Number(req.body.percent || 0),
      amount: Number(req.body.amount || 0),
      minOrder: Number(req.body.minOrder || 0),
      usageLimit: Number(req.body.usageLimit || 0),
      expiresAt: req.body.expiresAt ? new Date(req.body.expiresAt) : undefined,
      active: req.body.active !== false,
      description: String(req.body.description || '').slice(0, 160),
    });
    res.status(201).json(coupon);
  } catch (err) {
    const message = err.code === 11000 ? 'This coupon code already exists.' : err.message;
    res.status(400).json({ message });
  }
});

router.patch('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const coupon = await Coupon.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!coupon) return res.status(404).json({ message: 'Coupon not found' });
    res.json(coupon);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const coupon = await Coupon.findByIdAndDelete(req.params.id);
    if (!coupon) return res.status(404).json({ message: 'Coupon not found' });
    res.json({ deleted: true });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = router;
module.exports.resolveCoupon = resolveCoupon;
module.exports.WELCOME_CODE = WELCOME_CODE;
