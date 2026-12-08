const express = require('express');
const Stripe = require('stripe');
const Order = require('../models/Order');
const { finalizePaidOrder } = require('../services/orderPayment');
const { releaseReservedOrder, releaseExpiredReservations } = require('../services/inventoryReservation');

const router = express.Router();

router.get('/config', (_req, res) => {
  res.json({
    stripeEnabled: Boolean(process.env.STRIPE_SECRET_KEY),
    paypalEnabled: Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET),
  });
});

function stripeClient() {
  if (!process.env.STRIPE_SECRET_KEY) {
    throw Object.assign(new Error('Stripe is not configured.'), { statusCode: 503 });
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

function storefrontUrl() {
  const origin = (process.env.CLIENT_ORIGIN || '').split(',')[0].trim();
  if (!/^https:\/\//.test(origin)) {
    throw Object.assign(new Error('CLIENT_ORIGIN must be the public HTTPS storefront URL.'), { statusCode: 500 });
  }
  return origin.replace(/\/$/, '');
}

function paypalBaseUrl() {
  return process.env.PAYPAL_ENVIRONMENT === 'sandbox'
    ? 'https://api-m.sandbox.paypal.com'
    : 'https://api-m.paypal.com';
}

async function paypalAccessToken() {
  if (!process.env.PAYPAL_CLIENT_ID || !process.env.PAYPAL_CLIENT_SECRET) {
    throw Object.assign(new Error('PayPal is not configured.'), { statusCode: 503 });
  }
  const credentials = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString('base64');
  const response = await fetch(`${paypalBaseUrl()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw Object.assign(new Error('PayPal authentication failed.'), { statusCode: 502 });
  return data.access_token;
}

function paypalOrderPayload(order, returnUrl, cancelUrl) {
  return {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: String(order._id),
      custom_id: String(order._id),
      amount: {
        currency_code: 'EUR',
        value: Number(order.total).toFixed(2),
        breakdown: { item_total: { currency_code: 'EUR', value: Number(order.total).toFixed(2) } },
      },
      items: order.items.map((item) => ({
        name: `${item.name}${item.size ? ` · ${item.size}` : ''}${item.color ? ` · ${item.color}` : ''}`.slice(0, 127),
        quantity: String(item.qty),
        unit_amount: { currency_code: 'EUR', value: Number(item.price).toFixed(2) },
      })),
    }],
    application_context: {
      brand_name: 'Veloura Luxea',
      landing_page: 'LOGIN',
      user_action: 'PAY_NOW',
      return_url: returnUrl,
      cancel_url: cancelUrl,
    },
  };
}

router.post('/stripe/checkout', async (req, res) => {
  try {
    await releaseExpiredReservations();
    const order = await Order.findById(req.body.orderId).lean();
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.paymentStatus === 'paid') return res.status(409).json({ message: 'This order is already paid.' });
    if (order.inventoryState !== 'reserved') return res.status(409).json({ message: 'This order can no longer be paid.' });

    const locale = req.body.locale === 'de' ? 'de' : 'en';
    const checkout = await stripeClient().checkout.sessions.create({
      mode: 'payment',
      expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
      customer_email: order.customerEmail,
      billing_address_collection: 'required',
      line_items: order.items.map((item) => ({
        quantity: item.qty,
        price_data: {
          currency: 'eur',
          unit_amount: Math.round(item.price * 100),
          product_data: {
            name: item.name,
            description: [item.size, item.color].filter(Boolean).join(' · ') || undefined,
            metadata: { catalogId: String(item.catalogId), slug: item.slug },
          },
        },
      })),
      metadata: { orderId: String(order._id) },
      success_url: `${storefrontUrl()}/${locale}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${storefrontUrl()}/${locale}/checkout?cancelled=1`,
    });

    await Order.findByIdAndUpdate(order._id, { paymentProvider: 'stripe', paymentReference: checkout.id });
    res.json({ url: checkout.url });
  } catch (err) {
    res.status(err.statusCode || 400).json({ message: err.message || 'Unable to start payment.' });
  }
});

router.get('/stripe/session/:sessionId', async (req, res) => {
  try {
    const checkout = await stripeClient().checkout.sessions.retrieve(req.params.sessionId);
    const orderId = checkout.metadata?.orderId;
    if (!orderId) return res.status(404).json({ message: 'Order details are unavailable.' });

    if (checkout.payment_status === 'paid') {
      const result = await finalizePaidOrder({
        orderId,
        provider: 'stripe',
        reference: checkout.payment_intent || checkout.id,
      });
      return res.json({ status: 'paid', order: result.order });
    }

    return res.json({ status: checkout.payment_status || 'pending' });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ message: 'Unable to verify payment status.' });
  }
});

router.post('/paypal/checkout', async (req, res) => {
  try {
    await releaseExpiredReservations();
    const order = await Order.findById(req.body.orderId).lean();
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.paymentStatus === 'paid') return res.status(409).json({ message: 'This order is already paid.' });
    if (order.inventoryState !== 'reserved') return res.status(409).json({ message: 'This order can no longer be paid.' });

    const locale = req.body.locale === 'de' ? 'de' : 'en';
    const token = await paypalAccessToken();
    const origin = storefrontUrl();
    const response = await fetch(`${paypalBaseUrl()}/v2/checkout/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': `veloura-${order._id}` },
      body: JSON.stringify(paypalOrderPayload(order, `${origin}/${locale}/checkout/paypal-success?order_id=${order._id}`, `${origin}/${locale}/checkout?cancelled=1`)),
    });
    const paypalOrder = await response.json();
    const approvalUrl = paypalOrder.links?.find((link) => link.rel === 'approve')?.href;
    if (!response.ok || !paypalOrder.id || !approvalUrl) throw Object.assign(new Error('PayPal could not start a checkout session.'), { statusCode: 502 });

    await Order.findByIdAndUpdate(order._id, { paymentProvider: 'paypal', paymentReference: paypalOrder.id });
    res.json({ url: approvalUrl });
  } catch (err) {
    res.status(err.statusCode || 400).json({ message: err.message || 'Unable to start PayPal payment.' });
  }
});

router.post('/paypal/capture', async (req, res) => {
  try {
    const order = await Order.findById(req.body.orderId).lean();
    const paypalOrderId = String(req.body.paypalOrderId || '');
    if (!order || order.paymentProvider !== 'paypal' || order.paymentReference !== paypalOrderId) {
      return res.status(404).json({ message: 'Payment order not found.' });
    }
    if (order.paymentStatus === 'paid') return res.json({ status: 'paid', order });
    const token = await paypalAccessToken();
    const response = await fetch(`${paypalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    const capture = await response.json();
    if (!response.ok || capture.status !== 'COMPLETED') throw Object.assign(new Error('PayPal payment was not completed.'), { statusCode: 409 });
    const captureReference = capture.purchase_units?.[0]?.payments?.captures?.[0]?.id || paypalOrderId;
    const result = await finalizePaidOrder({ orderId: order._id, provider: 'paypal', reference: captureReference });
    res.json({ status: 'paid', order: result.order });
  } catch (err) {
    res.status(err.statusCode || 400).json({ message: err.message || 'Unable to confirm PayPal payment.' });
  }
});

async function stripeWebhook(req, res) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).send('Stripe webhook is not configured.');
  let event;
  try {
    event = stripeClient().webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook signature verification failed: ${err.message}`);
  }

  try {
    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId && session.payment_status === 'paid') {
        await finalizePaidOrder({ orderId, provider: 'stripe', reference: session.payment_intent || session.id });
      }
    }
    if (event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId) await releaseReservedOrder(orderId, { markFailed: true });
    }
    if (event.type === 'checkout.session.expired') {
      const session = event.data.object;
      const orderId = session.metadata?.orderId;
      if (orderId) await releaseReservedOrder(orderId, { markFailed: true });
    }
    return res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook processing failed:', err.message);
    return res.status(err.statusCode || 500).json({ message: 'Webhook processing failed.' });
  }
}

module.exports = { router, stripeWebhook };
