const express = require('express');
const Category = require('../models/Category');
const { authRequired, adminOnly } = require('../middleware/auth');

const router = express.Router();

router.get('/', async (_req, res) => {
  try {
    const cats = await Category.find().sort({ createdAt: 1 });
    res.json(cats);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/', authRequired, adminOnly, async (req, res) => {
  try {
    const { name, subs, hasColors, hasSizes } = req.body;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const cat = await Category.create({
      name,
      slug,
      subs: Array.isArray(subs) ? subs : String(subs || '').split(',').map((s) => s.trim()).filter(Boolean),
      hasColors: Boolean(hasColors),
      hasSizes: Boolean(hasSizes),
    });
    res.status(201).json(cat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.put('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    const { name, subs, hasColors, hasSizes } = req.body;
    const cat = await Category.findByIdAndUpdate(
      req.params.id,
      {
        name,
        slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        subs: Array.isArray(subs) ? subs : String(subs || '').split(',').map((s) => s.trim()).filter(Boolean),
        hasColors: Boolean(hasColors),
        hasSizes: Boolean(hasSizes),
      },
      { new: true }
    );
    if (!cat) return res.status(404).json({ message: 'Category not found' });
    res.json(cat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
});

router.delete('/:id', authRequired, adminOnly, async (req, res) => {
  try {
    await Category.findByIdAndDelete(req.params.id);
    res.json({ message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;
