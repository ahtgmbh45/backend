const nodemailer = require('nodemailer');
const Product = require('../models/Product');
const { notificationRecipients, supportEmailAddress } = require('./siteSettings');

const SITE_URL = process.env.SITE_URL || 'https://velouraluxea.com';
const SUPPORT_PHONE = (process.env.SUPPORT_PHONE || '').trim();
const API_PUBLIC_URL = (process.env.API_PUBLIC_URL || process.env.PUBLIC_API_URL || 'https://backend-mvnq.onrender.com').replace(/\/$/, '');
const RESEND_TEST_FROM = 'Veloura Luxea <onboarding@resend.dev>';
// Populate the prices and serif headings with the brand typeface. Clients that
// support custom fonts render Playfair Display; the rest fall back to a serif.
const SERIF_FONT = "'Playfair Display',Georgia,'Times New Roman',serif";

function smtpIsConfigured() {
  return Boolean(process.env.SMTP_USER && process.env.SMTP_APP_PASSWORD);
}

function emailIsConfigured() {
  return Boolean(process.env.RESEND_API_KEY || smtpIsConfigured());
}

function looksLikeEmailAddress(value = '') {
  return /<[^<>\s]+@[^<>\s]+\.[^<>\s]+>/.test(value) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function toAddressList(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,;]/);
  return [...new Set(list.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
}

function adminRecipients() {
  return notificationRecipients();
}

function resendFromAddress() {
  const configured = String(process.env.RESEND_FROM || '').trim();
  if (looksLikeEmailAddress(configured)) return configured;
  return RESEND_TEST_FROM;
}

function smtpFromAddress() {
  const configured = String(process.env.ORDER_EMAIL_FROM || '').trim();
  if (looksLikeEmailAddress(configured)) return configured;
  if (process.env.SMTP_USER) return `Veloura Luxea <${process.env.SMTP_USER}>`;
  return RESEND_TEST_FROM;
}

async function sendViaResend({ to, replyTo, subject, text, html }) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: resendFromAddress(),
      to: [to],
      ...(replyTo ? { reply_to: replyTo } : {}),
      subject,
      text,
      html,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || JSON.stringify(data) || `Resend HTTP ${res.status}`);
  return data;
}

function smtpAttempts() {
  const preferred = {
    port: Number(process.env.SMTP_PORT || 465),
    secure: (process.env.SMTP_SECURE || 'true') === 'true',
  };
  const fallback = { port: 587, secure: false };
  if (preferred.port === fallback.port && preferred.secure === fallback.secure) return [preferred];
  return [preferred, fallback];
}

async function sendViaSmtp({ to, replyTo, subject, text, html }) {
  let lastError;
  for (const attempt of smtpAttempts()) {
    try {
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: attempt.port,
        secure: attempt.secure,
        connectionTimeout: 8000,
        socketTimeout: 8000,
        auth: {
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_APP_PASSWORD,
        },
      });
      return await transporter.sendMail({
        from: smtpFromAddress(),
        to,
        replyTo,
        subject,
        text,
        html,
      });
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error('SMTP send failed.');
}

async function deliverEmail(payload) {
  const errors = [];

  // Try Resend first â€” it is the primary, verified provider and responds fast.
  if (process.env.RESEND_API_KEY) {
    try {
      const result = await sendViaResend(payload);
      console.log(`Order email sent via Resend to ${payload.to}`);
      return result;
    } catch (error) {
      errors.push(`Resend: ${error.message}`);
      console.error(`Resend failed for ${payload.to}:`, error.message);
    }
  }

  // Fall back to SMTP with a short connection timeout so a slow/unreachable
  // SMTP host cannot delay delivery by several minutes.
  if (smtpIsConfigured()) {
    try {
      const result = await sendViaSmtp(payload);
      console.log(`Order email sent via SMTP to ${payload.to}`);
      return result;
    } catch (error) {
      errors.push(`SMTP: ${error.message}`);
      console.error(`SMTP failed for ${payload.to}:`, error.message);
    }
  }

  throw new Error(errors.join(' | ') || 'No email provider is configured.');
}

async function sendOneEmail(payload) {
  const recipients = toAddressList(payload.to);
  if (!recipients.length) throw new Error('No email recipient.');

  const results = await Promise.allSettled(
    recipients.map((to) => deliverEmail({ ...payload, to }))
  );
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  if (fulfilled.length) return fulfilled[0].value;

  const reason = results
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason.message)
    .join(' | ');
  throw new Error(reason || 'Email send failed.');
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&#39;',
    '"': '&quot;',
  }[character]));
}

function orderNumber(order) {
  return String(order._id || '').slice(-8).toUpperCase() || 'NEW';
}

function money(value) {
  const amount = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
  return `${amount} \u20ac`;
}

function resolveImage(src, catalogId) {
  const value = String(src || '');
  if (!value) return '';
  if (/^data:/i.test(value)) {
    // Admin-uploaded images are stored as base64 data URLs. Inlining them breaks
    // email rendering and bloats the message, so link to the public image route.
    return catalogId ? `${API_PUBLIC_URL}/api/products/${catalogId}/image` : '';
  }
  if (/^https?:\/\//i.test(value)) return value;
  const path = value.startsWith('/') ? value : `/${value}`;
  return `${SITE_URL}${path}`;
}

async function enrichItems(items) {
  const list = Array.isArray(items) ? items : [];
  const catalogIds = list.map((i) => i.catalogId).filter(Boolean);
  const imageMap = new Map();
  if (catalogIds.length) {
    const products = await Product.find({ catalogId: { $in: catalogIds } }).select('catalogId image').lean();
    for (const p of products) {
      imageMap.set(p.catalogId, p.image || '');
    }
  }
  return list.map((item) => ({
    ...item,
    image: resolveImage(imageMap.get(item.catalogId) || '', item.catalogId),
    lineTotal: Number(item.price || 0) * Number(item.qty || 0),
  }));
}

function goldDivider() {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td style="height:1px;background:linear-gradient(to right,transparent,#B69A65 50%,transparent)"></td></tr></table>`;
}

function emailShell({ badge, title, subtitle, content, supportEmail }) {
  const contactEmail = escapeHtml(supportEmail || '');
  return `<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8"/>
      <meta name="viewport" content="width=device-width,initial-scale=1"/>
      <title>${escapeHtml(title)}</title>
    </head>
    <body style="margin:0;padding:0;background:#191919;color:#191919;font-family:Arial,Helvetica,sans-serif">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(180deg,#191919 0%,#2a2620 100%);padding:32px 16px">
        <tr>
          <td align="center">
            <table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,0.4)">
              <!-- Header -->
              <tr>
                <td style="background:#191919;padding:36px 40px 28px;text-align:center">
                  <p style="margin:0;color:#B69A65;font-size:13px;letter-spacing:5px;font-weight:600;text-transform:uppercase">Veloura Luxea</p>
                  <p style="margin:8px 0 0;color:#8a8278;font-size:11px;letter-spacing:2px;text-transform:uppercase">The Art of Everyday Elegance</p>
                </td>
              </tr>
              <!-- Gold accent line -->
              <tr>
                <td style="height:3px;background:linear-gradient(90deg,#8a6f3d,#B69A65,#B69A65,#B69A65,#8a6f3d)"></td>
              </tr>
              <!-- Body -->
              <tr>
                <td style="padding:40px">
                  ${badge ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 24px"><tr><td style="background:#B69A65;color:#ffffff;font-size:11px;font-weight:700;letter-spacing:2px;padding:8px 18px;border-radius:4px;text-transform:uppercase">${badge}</td></tr></table>` : ''}
                  <h1 style="margin:0;font-family:${SERIF_FONT};font-size:30px;font-weight:400;color:#191919;line-height:1.25;letter-spacing:-0.3px">${title}</h1>
                  ${subtitle ? `<p style="margin:10px 0 0;color:#5a534a;font-size:15px;line-height:1.6">${subtitle}</p>` : ''}
                  ${goldDivider()}
                  ${content}
                </td>
              </tr>
              <!-- Footer -->
              <tr>
                <td style="background:#191919;padding:28px 40px;text-align:center">
                  <p style="margin:0 0 8px;color:#B69A65;font-size:11px;letter-spacing:3px;font-weight:600;text-transform:uppercase">Veloura Luxea</p>
                  <p style="margin:0;color:#6b6358;font-size:12px;line-height:1.7">
                    ${contactEmail}${SUPPORT_PHONE ? ` &middot; ${escapeHtml(SUPPORT_PHONE)}` : ''}<br/>
                    &copy; ${new Date().getFullYear()} Veloura Luxea. All rights reserved.
                  </p>
                </td>
              </tr>
            </table>
          </td>
        </tr>
      </table>
    </body>
  </html>`;
}

function sectionHeading(text) {
  return `<p style="margin:0 0 14px;color:#191919;font-size:12px;font-weight:700;letter-spacing:2px;text-transform:uppercase">${text}</p>`;
}

function infoCard(rows) {
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f3ec;border-radius:10px;border:1px solid #ece4d5;overflow:hidden;margin:0 0 28px">
      ${rows.map((row) => `
        <tr>
          <td style="padding:14px 20px;border-bottom:1px solid #ece4d5;width:130px;font-size:12px;color:#8a7d68;font-weight:700;letter-spacing:1px;text-transform:uppercase;vertical-align:top">${row.label}</td>
          <td style="padding:14px 20px;border-bottom:1px solid #ece4d5;font-size:14px;color:#191919;line-height:1.5;vertical-align:top">${row.value}</td>
        </tr>`).join('')}
    </table>`;
}

function orderItemsTable(items) {
  const rows = items.map((item) => `
    <tr>
      <td style="padding:16px;border-bottom:1px solid #eee;width:72px">
        ${item.image ? `<img src="${escapeHtml(item.image)}" alt="${escapeHtml(item.name)}" width="56" height="56" style="display:block;width:56px;height:56px;object-fit:cover;border-radius:6px;background:#f0ebe2"/>` : `<div style="width:56px;height:56px;background:#f0ebe2;border-radius:6px"></div>`}
      </td>
      <td style="padding:16px 12px 16px 0;border-bottom:1px solid #eee;font-size:14px;color:#191919;line-height:1.4">
        <strong style="color:#191919">${escapeHtml(item.name)}</strong>
        ${item.size ? `<br/><span style="color:#8a8278;font-size:12px">Size: ${escapeHtml(item.size)}</span>` : ''}
        ${item.color ? `<br/><span style="color:#8a8278;font-size:12px">Colour: ${escapeHtml(item.color)}</span>` : ''}
        <br/><span style="color:#8a8278;font-size:12px;font-family:${SERIF_FONT}">${money(item.price)} each</span>
      </td>
      <td style="padding:16px 12px;border-bottom:1px solid #eee;text-align:center;font-size:14px;color:#5a534a;width:60px">&times; ${Number(item.qty || 0)}</td>
      <td style="padding:16px 0 16px 12px;border-bottom:1px solid #eee;text-align:right;font-size:14px;color:#191919;font-weight:700;width:100px;font-family:${SERIF_FONT}">${money(item.lineTotal)}</td>
    </tr>`).join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:0;width:100%;margin:0 0 0">
      <thead>
        <tr>
          <th style="background:#191919;color:#B69A65;padding:12px 16px;text-align:left;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase" colspan="2">Item</th>
          <th style="background:#191919;color:#B69A65;padding:12px 16px;text-align:center;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;width:60px">Qty</th>
          <th style="background:#191919;color:#B69A65;padding:12px 16px;text-align:right;font-size:11px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;width:100px">Total</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

function totalBreakdown(items, order, deliveryLabel) {
  const subtotal = Number(order.subtotal) || items.reduce((sum, i) => sum + i.lineTotal, 0);
  const shipping = Number(order.shipping) || 0;
  const discount = Number(order.discount) || 0;
  const isPickup = deliveryLabel === 'Collection';
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f7f3ec;border-radius:0 0 10px 10px;overflow:hidden;margin:0 0 28px">
      <tr>
        <td style="padding:14px 20px;color:#5a534a;font-size:13px">Subtotal</td>
        <td style="padding:14px 20px;text-align:right;color:#191919;font-size:13px;font-weight:600;font-family:${SERIF_FONT}">${money(subtotal)}</td>
      </tr>
      ${discount > 0 ? `<tr>
        <td style="padding:14px 20px;color:#5a534a;font-size:13px">Discount${order.couponCode ? ` (${escapeHtml(order.couponCode)})` : ''}</td>
        <td style="padding:14px 20px;text-align:right;color:#191919;font-size:13px;font-weight:600;font-family:${SERIF_FONT}">âˆ’${money(discount)}</td>
      </tr>` : ''}
      <tr>
        <td style="padding:14px 20px;color:#5a534a;font-size:13px">${isPickup ? 'Collection' : 'Shipping'}</td>
        <td style="padding:14px 20px;text-align:right;color:#191919;font-size:13px;font-weight:600;font-family:${SERIF_FONT}">${isPickup ? 'Free' : (shipping > 0 ? money(shipping) : 'Free')}</td>
      </tr>
      <tr style="background:#191919">
        <td style="padding:18px 20px;color:#B69A65;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase">Order Total</td>
        <td style="padding:18px 20px;text-align:right;color:#ffffff;font-size:24px;font-weight:700;font-family:${SERIF_FONT}">${money(order.total)}</td>
      </tr>
    </table>`;
}

function ctaButton(label, href) {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 28px">
      <tr>
        <td style="background:#B69A65;border-radius:6px">
          <a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 32px;color:#ffffff;font-size:13px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;text-decoration:none;border-radius:6px">${label}</a>
        </td>
      </tr>
    </table>`;
}

async function sendOrderEmails(order) {
  if (!emailIsConfigured()) {
    console.warn('Order email skipped: set RESEND_API_KEY or SMTP_USER/SMTP_APP_PASSWORD.');
    return { customer: false, admin: false, reason: 'not_configured' };
  }

  const reference = orderNumber(order);
  const total = money(order.total);
  const enrichedItems = await enrichItems(order.items);
  const itemsText = enrichedItems.map((item) => `- ${item.name}${item.size ? ` (${item.size})` : ''}${item.color ? ` [${item.color}]` : ''} Ã— ${item.qty}: ${money(item.lineTotal)}`).join('\n');
  const isPickup = order.deliveryType === 'pickup';
  const deliveryLabel = isPickup ? 'Collection' : 'Shipping';
  const supportEmail = await supportEmailAddress();

  const customerHtml = emailShell({
    badge: 'Order Confirmed',
    supportEmail,
    title: `Thank you, ${escapeHtml(order.customerName)}`,
    subtitle: `We have received your order <strong style="color:#191919">#${reference}</strong>. We will email you again once your order has been processed and shipped.`,
    content: `
      ${infoCard([
        { label: 'Order #', value: `<strong style="color:#191919">${reference}</strong>` },
        { label: 'Delivery', value: deliveryLabel },
        ...(isPickup ? [] : [{ label: 'Shipping To', value: escapeHtml(order.address || 'Not provided') }]),
      ])}
      ${sectionHeading('Your Order')}
      ${orderItemsTable(enrichedItems)}
      ${totalBreakdown(enrichedItems, order, deliveryLabel)}
      ${ctaButton('View My Order', `${SITE_URL}/de/checkout/success?order=${reference}`)}
      <p style="margin:0;color:#6b6358;font-size:13px;line-height:1.6">
        If you have any questions about your order, reply to this email or contact our concierge team at
        <a href="mailto:${escapeHtml(supportEmail)}" style="color:#B69A65;text-decoration:none;border-bottom:1px solid #B69A65">${escapeHtml(supportEmail)}</a>.
      </p>`,
  });

  const adminHtml = emailShell({
    badge: 'New Order Alert',
    supportEmail,
    title: `Order #${reference}`,
    subtitle: `<strong style="color:#191919">${escapeHtml(order.customerName)}</strong> has placed a new order.`,
    content: `
      ${infoCard([
        { label: 'Customer', value: escapeHtml(order.customerName) },
        { label: 'Email', value: `<a href="mailto:${escapeHtml(order.customerEmail)}" style="color:#B69A65;text-decoration:none;border-bottom:1px solid #B69A65">${escapeHtml(order.customerEmail)}</a>` },
        { label: 'Delivery', value: deliveryLabel },
        ...(isPickup ? [] : [{ label: 'Address', value: escapeHtml(order.address || 'Not provided') }]),
      ])}
      ${sectionHeading('Order Items')}
      ${orderItemsTable(enrichedItems)}
      ${totalBreakdown(enrichedItems, order, deliveryLabel)}
      ${ctaButton('Open Admin Dashboard', `${SITE_URL}/de/admin/orders`)}
      <p style="margin:0;color:#6b6358;font-size:13px;line-height:1.6">
        Process this order in the admin dashboard. Reply to the customer directly from your email client if needed.
      </p>`,
  });

  const [customerResult, adminResult] = await Promise.allSettled([
    sendOneEmail({
      to: order.customerEmail,
      subject: `We received your Veloura Luxea order #${reference}`,
      text: `Hi ${order.customerName},\n\nWe have received your order #${reference}.\n\n${itemsText}\n\nOrder total: ${total}\n\nDelivery: ${deliveryLabel}\n\nThank you for choosing Veloura Luxea.`,
      html: customerHtml,
    }),
    sendOneEmail({
      to: await adminRecipients(),
      replyTo: order.customerEmail,
      subject: `New order #${reference} Â· ${total}`,
      text: `New order #${reference}\nCustomer: ${order.customerName}\nEmail: ${order.customerEmail}\nDelivery: ${deliveryLabel}\nAddress: ${order.address || 'Not provided'}\n\n${itemsText}\n\nOrder total: ${total}`,
      html: adminHtml,
    }),
  ]);

  if (customerResult.status === 'rejected') {
    console.error('Customer order email failed:', customerResult.reason.message);
  }
  if (adminResult.status === 'rejected') {
    console.error('Admin order email failed:', adminResult.reason.message);
  }

  return {
    customer: customerResult.status === 'fulfilled',
    admin: adminResult.status === 'fulfilled',
  };
}

const ORDER_STATUS_COPY = {
  Pending: {
    badge: 'Order Pending',
    title: 'Your order is pending',
    subtitle: 'We have received order <strong style="color:#191919">#REF</strong>. It is currently waiting for confirmation.',
  },
  Confirmed: {
    badge: 'Order Confirmed',
    title: 'Your order is confirmed',
    subtitle: 'Good news â€” order <strong style="color:#191919">#REF</strong> has been confirmed and is now being prepared.',
  },
  Processing: {
    badge: 'Order Processing',
    title: 'Your order is being processed',
    subtitle: 'Order <strong style="color:#191919">#REF</strong> is being prepared by our team with the utmost care.',
  },
  Packed: {
    badge: 'Order Packed',
    title: 'Your order is packed',
    subtitle: 'Order <strong style="color:#191919">#REF</strong> has been carefully packed and is ready for dispatch.',
  },
  Shipped: {
    badge: 'Order Shipped',
    title: 'Your order is on its way',
    subtitle: 'Order <strong style="color:#191919">#REF</strong> has been shipped and is on its way to you.',
  },
  Delivered: {
    badge: 'Order Delivered',
    title: 'Your order has been delivered',
    subtitle: 'Order <strong style="color:#191919">#REF</strong> has been delivered. We hope you love your selection.',
  },
  Returned: {
    badge: 'Return Registered',
    title: 'Your return has been registered',
    subtitle: 'We have registered a return for order <strong style="color:#191919">#REF</strong>. Our concierge team will contact you if anything else is needed.',
  },
  Cancelled: {
    badge: 'Order Cancelled',
    title: 'Your order has been cancelled',
    subtitle: 'Order <strong style="color:#191919">#REF</strong> has been cancelled. If this was not expected, please contact our concierge team.',
  },
};

async function sendOrderStatusEmail(order, status) {
  if (!emailIsConfigured()) {
    console.warn('Order status email skipped: set RESEND_API_KEY or SMTP_USER/SMTP_APP_PASSWORD.');
    return { sent: false, reason: 'not_configured' };
  }

  const reference = orderNumber(order);
  const copy = ORDER_STATUS_COPY[status] || {
    badge: `Order ${status}`,
    title: `Your order status is now ${status}`,
    subtitle: `The status of order <strong style="color:#191919">#${reference}</strong> has been updated.`,
  };
  const total = money(order.total);
  const enrichedItems = await enrichItems(order.items);
  const itemsText = enrichedItems
    .map((item) => `- ${item.name}${item.size ? ` (${item.size})` : ''}${item.color ? ` [${item.color}]` : ''} Ã— ${item.qty}: ${money(item.lineTotal)}`)
    .join('\n');
  const isPickup = order.deliveryType === 'pickup';
  const deliveryLabel = isPickup ? 'Collection' : 'Shipping';
  const supportEmail = await supportEmailAddress();

  const html = emailShell({
    badge: copy.badge,
    supportEmail,
    title: copy.title,
    subtitle: copy.subtitle.replace('#REF', reference),
    content: `
      ${infoCard([
        { label: 'Order #', value: `<strong style="color:#191919">${reference}</strong>` },
        { label: 'Status', value: `<strong style="color:#191919">${escapeHtml(status)}</strong>` },
        { label: 'Delivery', value: deliveryLabel },
        ...(isPickup ? [] : [{ label: 'Shipping To', value: escapeHtml(order.address || 'Not provided') }]),
      ])}
      ${sectionHeading('Order Summary')}
      ${orderItemsTable(enrichedItems)}
      ${totalBreakdown(enrichedItems, order, deliveryLabel)}
      ${ctaButton('View My Order', `${SITE_URL}/de/checkout/success?order=${reference}`)}
      <p style="margin:0;color:#6b6358;font-size:13px;line-height:1.6">
        Questions about this update? Reply to this email or contact our concierge team at
        <a href="mailto:${escapeHtml(supportEmail)}" style="color:#B69A65;text-decoration:none;border-bottom:1px solid #B69A65">${escapeHtml(supportEmail)}</a>.
      </p>`,
  });

  await sendOneEmail({
    to: order.customerEmail,
    subject: `Order #${reference} update: ${status} â€” Veloura Luxea`,
    text: `Hi ${order.customerName},\n\n${copy.title} (#${reference}).\n\nStatus: ${status}\n\n${itemsText}\n\nOrder total: ${total}\n\nDelivery: ${deliveryLabel}\n\nThank you for choosing Veloura Luxea.`,
    html,
  });

  return { sent: true, status };
}

async function sendRestockEmail({ alert, product }) {
  if (!emailIsConfigured()) {
    console.warn('Restock email skipped: set RESEND_API_KEY or SMTP_USER/SMTP_APP_PASSWORD.');
    return { sent: false, reason: 'not_configured' };
  }
  const name = product?.name || alert.productName || 'your selected piece';
  const href = `${SITE_URL}/de/product/${alert.productSlug || product?.slug || ''}`;
  const html = emailShell({
    badge: 'Back in Stock',
    supportEmail: await supportEmailAddress(),
    title: 'A piece you wanted is back.',
    subtitle: `<strong style="color:#191919">${escapeHtml(name)}</strong> is available again. Availability is limited, so it may sell out quickly.`,
    content: `
      ${infoCard([
        { label: 'Piece', value: escapeHtml(name) },
        ...(alert.size ? [{ label: 'Size', value: escapeHtml(alert.size) }] : []),
        ...(alert.color ? [{ label: 'Colour', value: escapeHtml(alert.color) }] : []),
        ...(product?.price ? [{ label: 'Price', value: money(product.price) }] : []),
      ])}
      ${ctaButton('View the Piece', href)}
      <p style="margin:0;color:#6b6358;font-size:13px;line-height:1.6">
        You asked us to let you know when this piece returned. If you no longer wish to receive these alerts,
        reply to this email and our concierge team will remove your request.
      </p>`,
  });
  await sendOneEmail({
    to: alert.email,
    subject: `${name} is back in stock — Veloura Luxea`,
    text: `Good news — ${name} is back in stock.\n\nView it here: ${href}\n\nAvailability is limited.`,
    html,
  });
  return { sent: true };
}

module.exports = { sendOrderEmails, sendOrderStatusEmail, sendRestockEmail };
