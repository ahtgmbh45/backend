const Order = require('../models/Order');
const Product = require('../models/Product');
const { sendOrderEmails } = require('./orderEmail');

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
      await order.save({ session });
      paidOrder = order.toObject();
    });
  } finally {
    await session.endSession();
  }

  let emails = { alreadySent: Boolean(paidOrder.emailSentAt) };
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
