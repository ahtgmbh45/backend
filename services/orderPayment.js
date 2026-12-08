const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');
const { sendOrderEmails } = require('./orderEmail');

function tierForPoints(points) {
  if (points >= 2500) return 'Black';
  if (points >= 1000) return 'Gold';
  return 'Silver';
}

async function creditLoyalty(order) {
  if (!order?.pointsEarned || !order?.customerEmail) return;
  try {
    const user = await User.findOne({ email: order.customerEmail });
    if (!user) return;
    user.points = (user.points || 0) + order.pointsEarned;
    user.tier = tierForPoints(user.points);
    await user.save();
  } catch (error) {
    console.error('Loyalty credit failed:', error.message);
  }
}

async function finalizePaidOrder({ orderId, provider, reference = '' }) {
  const session = await Order.startSession();
  let paidOrder;
  let alreadyPaid = false;

  try {
    await session.withTransaction(async () => {
      const order = await Order.findById(orderId).session(session);
      if (!order) throw Object.assign(new Error('Order not found'), { statusCode: 404 });

      if (order.paymentStatus === 'paid') {
        alreadyPaid = true;
        paidOrder = order.toObject();
        return;
      }

      if (order.inventoryState === 'released') {
        throw Object.assign(new Error('This order reservation expired before payment was confirmed.'), { statusCode: 409 });
      }

      if (order.inventoryState !== 'reserved') {
        for (const item of order.items) {
          const product = await Product.findOneAndUpdate(
            { catalogId: item.catalogId, stock: { $gte: item.qty } },
            { $inc: { stock: -item.qty } },
            { new: true, session }
          );
          if (!product) throw Object.assign(new Error(`${item.name} no longer has enough stock.`), { statusCode: 409 });
        }
      }

      order.paymentStatus = 'paid';
      order.paymentProvider = String(provider || 'manual').slice(0, 40);
      order.paymentReference = String(reference).slice(0, 120);
      order.status = 'Processing';
      order.inventoryState = 'committed';
      order.reservationExpiresAt = undefined;
      if (!order.salesCounted) {
        for (const item of order.items) {
          await Product.updateOne({ catalogId: item.catalogId }, { $inc: { sales: item.qty } }).session(session);
        }
        order.salesCounted = true;
      }
      await order.save({ session });
      paidOrder = order.toObject();
    });
  } finally {
    await session.endSession();
  }

  let emails = { alreadySent: Boolean(paidOrder.emailSentAt) };
  if (!paidOrder.loyaltyCredited) {
    const claimed = await Order.findOneAndUpdate(
      { _id: paidOrder._id, loyaltyCredited: { $ne: true } },
      { $set: { loyaltyCredited: true } },
      { new: true }
    );
    if (claimed) {
      await creditLoyalty(paidOrder);
      paidOrder.loyaltyCredited = true;
    }
  }
  if (!paidOrder.emailSentAt) {
    emails = await sendOrderEmails(paidOrder);
    if (emails.customer || emails.admin) {
      const emailSentAt = new Date();
      await Order.findByIdAndUpdate(paidOrder._id, { emailSentAt });
      paidOrder.emailSentAt = emailSentAt;
    }
  }

  return { order: paidOrder, emails, alreadyPaid };
}

module.exports = { finalizePaidOrder };
