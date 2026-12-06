const Order = require('../models/Order');
const Product = require('../models/Product');

async function releaseReservedOrder(orderId, { markFailed = false } = {}) {
  const session = await Order.startSession();
  try {
    let released = false;
    await session.withTransaction(async () => {
      const order = await Order.findOne({ _id: orderId, inventoryState: 'reserved' }).session(session);
      if (!order) return;

      for (const item of order.items) {
        await Product.updateOne({ catalogId: item.catalogId }, { $inc: { stock: item.qty } }, { session });
      }
      order.inventoryState = 'released';
      order.reservationExpiresAt = undefined;
      if (markFailed) order.paymentStatus = 'failed';
      if (order.status === 'Pending') order.status = 'Cancelled';
      await order.save({ session });
      released = true;
    });
    return released;
  } finally {
    await session.endSession();
  }
}

async function releaseExpiredReservations() {
  const expiredOrders = await Order.find({
    inventoryState: 'reserved',
    paymentStatus: 'pending',
    reservationExpiresAt: { $lte: new Date() },
  }).select('_id').lean();
  await Promise.all(expiredOrders.map((order) => releaseReservedOrder(order._id)));
  return expiredOrders.length;
}

module.exports = { releaseReservedOrder, releaseExpiredReservations };
