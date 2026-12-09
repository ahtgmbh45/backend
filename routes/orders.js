const express = require('express');
const Order = require('../models/Order');
const Product = require('../models/Product');
const { authRequired, adminOnly } = require('../middleware/auth');
const { finalizePaidOrder } = require('../services/orderPayment');
const { releaseExpiredReservations } = require('../services/inventoryReservation');
const { sendOrderEmails, sendOrderStatusEmail } = require('../services/orderEmail');
const { resolveCoupon } = require('./coupons');
const User = require('../models/User');
const Coupon = require('../models/Coupon');

const router = express.Router();

const ORDER_STATUSES = ['Pending', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Returned', 'Cancelled'];
const FREE_SHIPPING_THRESHOLD = Number(process.env.FREE_SHIPPING_THRESHOLD || 75);
const STANDARD_SHIPPING_FEE = Number(process.env.STANDARD_SHIPPING_FEE || 4.95);
const POINTS_PER_EURO = 1;

function tierForPoints(points) {
  if (points >= 2500) return 'Black';
  if (points >= 1000) return 'Gold';
  return 'Silver';
}

async function creditLoyalty(customerEmail, points) {
  if (!points || !customerEmail) return;
  try {
    const user = await User.findOne({ email: customerEmail });
    if (!user) return;
    user.points = (user.points || 0) + points;
    user.tier = tierForPoints(user.points);
    await user.save();
  } catch (error) {
    console.error('Loyalty credit failed:', error.message);
  }
}

function normalizeOrderStatus(value) {
  const requested = String(value || '').trim().toLowerCase();
  return ORDER_STATUSES.find((status) => status.toLowerCase() === requested) || '';
}

router.post('/', async (req, res) => {
  const session = await Order.startSession();
  try {
    await releaseExpiredReservations();
    const customerName = String(req.body.customerName || '').trim();
    const customerEmail = String(req.body.customerEmail || '').trim().toLowerCase();
    const deliveryType = req.body.deliveryType === 'pickup' ? 'pickup' : 'ship';
    const isCashOnDelivery = req.body.paymentMethod === 'cod';
    const address = String(req.body.address || '').trim();
    const requestedItems = Array.isArray(req.body.items) ? req.body.items : [];
    const giftMessage = String(req.body.giftMessage || '').slice(0, 300);
    const giftWrap = String(req.body.giftWrap || '').slice(0, 80);
    const addOns = Array.isArray(req.body.addOns)
      ? req.body.addOns
          .map((addOn) => ({ label: String(addOn.label || '').slice(0, 120), price: Number(addOn.price) }))
          .filter((addOn) => addOn.label && Number.isFinite(addOn.price) && addOn.price > 0)
      : [];

    if (!customerName || !/^\S+@\S+\.\S+$/.test(customerEmail) || requestedItems.length === 0) {
      return res.status(400).json({ message: 'A name, email address and at least one item are required.' });
    }
    if (deliveryType === 'ship' && !address) {
      return res.status(400).json({ message: 'A delivery address is required for shipping.' });
    }

    let createdOrder;
    await session.withTransaction(async () => {
      const orderItems = [];
      for (const requestedItem of requestedItems) {
        const catalogId = Number(requestedItem.catalogId ?? requestedItem.id);
        const qty = Math.floor(Number(requestedItem.qty));
        if (!Number.isInteger(catalogId) || qty < 1 || qty > 20) {
          throw Object.assign(new Error('One or more order items are invalid.'), { statusCode: 400 });
        }
        const product = await Product.findOne({ catalogId }).session(session);
        if (!product || product.stock < qty) {
          throw Object.assign(new Error('One or more items are no longer available in the requested quantity.'), { statusCode: 409 });
        }
        const size = String(requestedItem.size || '').trim();
        if (size && product.sizes?.length && !product.sizes.includes(size)) {
          throw Object.assign(new Error(`The selected option for ${product.name} is unavailable.`), { statusCode: 400 });
        }
        const color = String(requestedItem.color || '').trim();
        if (color && product.colors?.length && !product.colors.includes(color)) {
          throw Object.assign(new Error(`The selected colour for ${product.name} is unavailable.`), { statusCode: 400 });
        }
        product.stock -= qty;
        if (isCashOnDelivery) product.sales = (product.sales || 0) + qty;
        await product.save({ session });
        orderItems.push({ catalogId: product.catalogId, slug: product.slug, name: product.name, price: product.price, qty, size, color });
      }

      // Pricing rules must stay in sync with frontend/lib/pricing.ts:
      // 10% volume discount from 3 items, free shipping at €75, otherwise €4.95.
      const itemsSubtotal = orderItems.reduce((sum, item) => sum + item.price * item.qty, 0);
      const itemCount = orderItems.reduce((sum, item) => sum + item.qty, 0);
      const addOnsTotal = addOns.reduce((sum, addOn) => sum + addOn.price, 0);
      const volumeDiscount = itemCount >= 3 ? Math.round(itemsSubtotal * 0.1 * 100) / 100 : 0;

      let couponCode = '';
      let couponDiscount = 0;
      let couponPercent = 0;
      const requestedCoupon = String(req.body.couponCode || '').trim();
      if (requestedCoupon) {
        const couponResult = await resolveCoupon(requestedCoupon, Math.max(0, itemsSubtotal - volumeDiscount));
        if (!couponResult.ok) {
          throw Object.assign(new Error('This coupon is not valid for the current order.'), { statusCode: 400 });
        }
        couponCode = couponResult.coupon.code;
        couponDiscount = couponResult.discount;
        couponPercent = couponResult.coupon.percent || 0;
      }

      const shipping = deliveryType === 'pickup' || itemsSubtotal >= FREE_SHIPPING_THRESHOLD ? 0 : STANDARD_SHIPPING_FEE;
      const discount = Math.round((volumeDiscount + couponDiscount) * 100) / 100;
      const total = Math.round((itemsSubtotal + addOnsTotal - discount + shipping) * 100) / 100;
      const pointsEarned = Math.floor(Math.max(0, total)) * POINTS_PER_EURO;

      const [order] = await Order.create([{
        customerName,
        customerEmail,
        deliveryType,
        address,
        items: orderItems,
        addOns,
        giftMessage,
        giftWrap,
        subtotal: Math.round(itemsSubtotal * 100) / 100,
        shipping,
        discount,
        couponCode,
        couponDiscount,
        couponPercent,
        pointsEarned,
        salesCounted: isCashOnDelivery,
        total,
        paymentStatus: 'pending',
        paymentProvider: isCashOnDelivery ? 'cod' : '',
        inventoryState: isCashOnDelivery ? 'committed' : 'reserved',
        reservationExpiresAt: isCashOnDelivery ? undefined : new Date(Date.now() + 35 * 60 * 1000),
      }], { session });

      if (couponCode) {
        await Coupon.updateOne({ code: couponCode }, { $inc: { usedCount: 1 } }).session(session);
      }
      createdOrder = order;
    });

    const order = createdOrder;
    res.status(201).json(order);
    setImmediate(async () => {
      try {
        if (isCashOnDelivery) await creditLoyalty(order.customerEmail, order.pointsEarned);
        const emails = await sendOrderEmails(order);
        if (emails.customer || emails.admin) {
          await Order.findByIdAndUpdate(order._id, { emailSentAt: new Date() });
        }
      } catch (emailError) {
        console.error('Order email failed:', emailError.message);
      }
    });
  } catch (err) {
    res.status(err.statusCode || 400).json({ message: err.message });
  } finally {
    await session.endSession();
  }
});

// A staff-only fallback for legitimate manual/invoice payments. Card and wallet
// providers must use their verified webhook rather than calling this endpoint.
router.post('/:id/mark-paid', authRequired, adminOnly, async (req, res) => {
  try {
    const result = await finalizePaidOrder({
      orderId: req.params.id,
      provider: req.body.provider || 'manual',
      reference: req.body.reference || '',
    });
    res.json(result);
  } catch (err) {
    res.status(err.statusCode || 400).json({ message: err.message });
  }
});

router.get('/my', authRequired, async (req, res) => {
  try {
    const orders = await Order.find({
      $or: [{ user: req.user.id }, { customerEmail: req.user.email }],
    }).sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/', authRequired, adminOnly, async (_req, res) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.patch('/:id/status', authRequired, adminOnly, async (req, res) => {
  try {
    const status = normalizeOrderStatus(req.body.status);
    if (!status) {
      return res.status(400).json({ message: `Invalid status. Use one of: ${ORDER_STATUSES.join(', ')}.` });
    }

    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    if (order.status === status) {
      return res.json({ order, changed: false, emailSent: false });
    }

    order.status = status;
    await order.save();

    let emailSent = false;
    let emailError = '';
    try {
      const emailResult = await sendOrderStatusEmail(order, status);
      emailSent = Boolean(emailResult?.sent);
    } catch (emailErr) {
      emailError = emailErr.message;
      console.error(`Order status email failed for #${String(order._id).slice(-8)}:`, emailErr.message);
    }

    res.json({ order, changed: true, emailSent, emailError });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    // A reserved order has already subtracted stock but was never committed;
    // return those units so deleting the order does not lose inventory.
    if (order.inventoryState === 'reserved') {
      for (const item of order.items) {
        await Product.updateOne({ catalogId: item.catalogId }, { $inc: { stock: item.qty } });
      }
    }

    await order.deleteOne();
    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = router;
