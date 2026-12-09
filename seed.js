require('dotenv').config();
const bcrypt = require('bcryptjs');
const connectDB = require('./config/db');
const User = require('./models/User');
const Product = require('./models/Product');
const Category = require('./models/Category');
const Coupon = require('./models/Coupon');
const catalog = require('./data/catalog.json');

async function seed() {
  await connectDB();

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const adminEmail = process.env.ADMIN_EMAIL.toLowerCase();
    const existingAdmin = await User.findOne({ email: adminEmail });
    if (!existingAdmin) {
      await User.create({
        name: 'Veloura Admin',
        email: adminEmail,
        password: await bcrypt.hash(process.env.ADMIN_PASSWORD, 10),
        role: 'admin',
      });
      console.log(`Admin created: ${adminEmail}`);
    }
  } else {
    console.warn('Admin account skipped: set ADMIN_EMAIL and ADMIN_PASSWORD before seeding.');
  }

  const syncCatalog = process.env.SEED_CATALOG_MODE === 'sync';
  await Coupon.updateOne(
    { code: 'WELCOME10' },
    {
      $setOnInsert: {
        code: 'WELCOME10',
        percent: 10,
        minOrder: 0,
        usageLimit: 0,
        active: true,
        description: 'Welcome offer for new customers',
      },
    },
    { upsert: true }
  );
  console.log('Welcome coupon ready: WELCOME10');
  // Products are not seeded; add them via the Admin Dashboard.

  for (const category of catalog.categories) {
    const data = { ...category, navigation: catalog.categoryTree[category.slug] || {} };
    const { navigation, ...rest } = data;
    await Category.updateOne(
      { slug: data.slug },
      syncCatalog ? { $set: data } : { $set: { navigation }, $setOnInsert: rest },
      { upsert: true }
    );
  }
  console.log(`Seeded 0 products and ${catalog.categories.length} categories`);
  process.exit(0);
}

seed().catch((err) => {
  console.error(err);
  process.exit(1);
});
