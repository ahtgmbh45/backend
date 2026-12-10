require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const connectDB = require('./config/db');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const orderRoutes = require('./routes/orders');
const categoryRoutes = require('./routes/categories');
const reviewRoutes = require('./routes/reviews');
const catalogRoutes = require('./routes/catalog');
const stockAlertRoutes = require('./routes/stockAlerts');
const couponRoutes = require('./routes/coupons');
const settingsRoutes = require('./routes/settings');
const { notificationRecipients, supportEmailAddress } = require('./services/siteSettings');
const { router: paymentRoutes, stripeWebhook } = require('./routes/payments');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET is required. Add it to the server environment before starting the API.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const allowedOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const isLocalOrigin = (origin) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin) || isLocalOrigin(origin)) {
      return callback(null, true);
    }
    if (process.env.NODE_ENV !== 'production' && allowedOrigins.length === 0) return callback(null, true);
    return callback(new Error('This origin is not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
}));
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.post('/api/payments/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhook);
app.use(express.json({ limit: '25mb' }));

app.use((err, _req, res, next) => {
  if (err.message === 'This origin is not allowed by CORS') {
    return res.status(403).json({ message: 'Origin is not allowed.' });
  }
  return next(err);
});

app.get('/api/health', async (_req, res) => {
  res.json({
    ok: true,
    service: 'Veloura Luxea API',
    email: {
      smtp: Boolean(process.env.SMTP_USER && process.env.SMTP_APP_PASSWORD),
      resend: Boolean(process.env.RESEND_API_KEY),
      admin: await notificationRecipients(),
      support: await supportEmailAddress(),
    },
  });
});
app.use('/api/catalog', catalogRoutes);
const sensitiveApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many requests. Please try again later.' },
});
app.use('/api/auth', sensitiveApiLimiter, authRoutes);
app.use('/api/orders', sensitiveApiLimiter, orderRoutes);
app.use('/api/payments', sensitiveApiLimiter, paymentRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/stock-alerts', sensitiveApiLimiter, stockAlertRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/settings', sensitiveApiLimiter, settingsRoutes);

// Friendly errors for oversized payloads. Product photos used to be uploaded
// as-is, so a single phone photo could exceed the request limit and the admin
// saw a raw HTML error page.
app.use((err, _req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      message: 'The uploaded images are too large. Please use fewer or smaller images.',
    });
  }
  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ message: 'The request body could not be read.' });
  }
  console.error('Unhandled API error:', err);
  if (res.headersSent) return next(err);
  return res.status(500).json({ message: 'Something went wrong. Please try again.' });
});

const PORT = process.env.PORT || 5000;
connectDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
  })
  .catch((err) => {
    console.error('Failed to connect to MongoDB:', err.message);
    process.exit(1);
  });
