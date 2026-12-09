const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

// Admin panel sections a staff account can be granted access to.
const ACCESS_KEYS = [
  'products',
  'categories',
  'promotions',
  'orders',
  'customers',
  'loyalty',
  'inventory',
  'cms',
  'analytics',
  'staff',
  'settings',
];

const sanitizePermissions = (value) =>
  Array.isArray(value) ? ACCESS_KEYS.filter((key) => value.includes(key)) : [];

// Register (always creates role: 'user')
router.post('/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email and password are required' });
    }
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const referralCode = `${String(name).replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase() || 'VELOURA'}${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const referredBy = String(req.body.referredBy || '').trim().toUpperCase();
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      password: hashedPassword,
      role: 'user',
      referralCode,
      referredBy,
      birthday: String(req.body.birthday || '').slice(0, 10),
      marketingConsent: Boolean(req.body.marketingConsent),
    });

    if (referredBy) {
      await User.updateOne({ referralCode: referredBy, email: { $ne: user.email } }, { $inc: { points: 250 } });
    }

    const token = jwt.sign(
      { id: user._id, email: user.email, role: user.role, name: user.name },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.status(201).json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        points: user.points,
        tier: user.tier,
        referralCode: user.referralCode,
        permissions: user.permissions || [],
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Unified Login (for both user and admin)
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) return res.status(401).json({ message: 'Invalid email or password' });

    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.status(401).json({ message: 'Invalid email or password' });

    const token = jwt.sign(
      { id: user._id, email: user.email, role: user.role, name: user.name },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        points: user.points || 0,
        tier: user.tier || 'Silver',
        referralCode: user.referralCode || '',
        birthday: user.birthday || '',
        permissions: user.permissions || [],
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Change the password of the signed-in account (admin, manager or customer).
// The current password is required so a stolen token alone cannot lock the
// owner out of the panel.
router.put('/password', authRequired, async (req, res) => {
  try {
    const currentPassword = String(req.body.currentPassword || '');
    const newPassword = String(req.body.newPassword || '');

    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: 'Enter your current password and a new password.' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'The new password must be at least 8 characters long.' });
    }
    if (newPassword === currentPassword) {
      return res.status(400).json({ message: 'The new password must be different from the current password.' });
    }

    const user = await User.findById(req.user.id);
    if (!user) return res.status(404).json({ message: 'Account not found.' });

    const match = await bcrypt.compare(currentPassword, user.password);
    if (!match) {
      return res.status(401).json({ message: 'The current password is incorrect.' });
    }

    user.password = await bcrypt.hash(newPassword, 10);
    await user.save();

    res.json({ message: 'Password updated. Use the new password the next time you log in.' });
  } catch (err) {
    res.status(500).json({ message: 'The password could not be updated. Please try again.' });
  }
});

// Current member profile (points, tier, referral code).
router.get('/me', authRequired, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password').lean();
    if (!user) return res.status(404).json({ message: 'Account not found' });
    res.json(user);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

// Admin: list all users
router.get('/users', authRequired, adminOnly, async (_req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 });
    res.json(users);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin: create manager or user
router.post('/create-staff', authRequired, adminOnly, async (req, res) => {
  try {
    const { name, email, password, role, permissions } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Name, email and password are required' });
    }
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const allowedRole = role === 'manager' ? 'manager' : 'user';
    const user = await User.create({
      name,
      email: email.toLowerCase(),
      password: hashedPassword,
      role: allowedRole,
      permissions: sanitizePermissions(permissions),
    });
    res.status(201).json({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      permissions: user.permissions,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin: update a staff account's name, role or panel access
router.put('/staff/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ message: 'User not found' });
    if (target.role === 'admin') {
      return res.status(400).json({ message: 'Admin accounts cannot be modified' });
    }

    const { name, role, permissions } = req.body;
    if (typeof name === 'string' && name.trim()) target.name = name.trim();
    if (role === 'manager' || role === 'user') target.role = role;
    if (permissions !== undefined) target.permissions = sanitizePermissions(permissions);

    await target.save();
    res.json({
      id: target._id,
      name: target.name,
      email: target.email,
      role: target.role,
      permissions: target.permissions,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Public: check a referral code before registration.
router.get('/referral/:code', async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    const user = await User.findOne({ referralCode: code }).select('name referralCode').lean();
    if (!user) return res.status(404).json({ valid: false, message: 'This referral code is not valid.' });
    res.json({ valid: true, referrer: user.name.split(' ')[0] || 'A friend', code: user.referralCode });
  } catch (err) {
    res.status(400).json({ valid: false, message: err.message });
  }
});

module.exports = router;
