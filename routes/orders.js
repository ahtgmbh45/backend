const express = require('express');
const Order = require('../models/Order');
const Product = require('../models/Product');
const { authRequired, adminOnly } = require('../middleware/auth');
const { finalizePaidOrder } = require('../services/orderPayment');
const { releaseExpiredReservations } = require('../services/inventoryReservation');
const { sendOrderEmails } = require('../services/orderEmail');

const router = express.Router();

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
        await product.save({ session });
        orderItems.push({ catalogId: product.catalogId, slug: product.slug, name: product.name, price: product.price, qty, size, color });
      }

      // Example loyalty rule: buy 3+ items and save 10% on the merchandise value.
      // Keep this in sync with frontend/lib/pricing.ts.
      const itemsSubtotal = orderItems.reduce((sum, item) => sum + item.price * item.qty, 0);
      const itemCount = orderItems.reduce((sum, item) => sum + item.qty, 0);
      const addOnsTotal = addOns.reduce((sum, addOn) => sum + addOn.price, 0);
      const discount = itemCount >= 3 ? Math.round(itemsSubtotal * 0.1 * 100) / 100 : 0;
      const total = Math.round((itemsSubtotal + addOnsTotal - discount) * 100) / 100;
      const [order] = await Order.create([{
        customerName,
        customerEmail,
        deliveryType,
        address,
        items: orderItems,
        addOns,
        total,
        discount,
        paymentStatus: 'pending',
        paymentProvider: isCashOnDelivery ? 'cod' : '',
        inventoryState: isCashOnDelivery ? 'committed' : 'reserved',
        reservationExpiresAt: isCashOnDelivery ? undefined : new Date(Date.now() + 35 * 60 * 1000),
      }], { session });
      createdOrder = order;
    });

    const order = createdOrder;
    res.status(201).json(order);
    setImmediate(async () => {
      try {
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
    const order = await Order.findByIdAndUpdate(
      req.params.id,
      { status: req.body.status },
      { new: true }
    );
    if (!order) return res.status(404).json({ message: 'Order not found' });
    res.json(order);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

module.exports = router;
