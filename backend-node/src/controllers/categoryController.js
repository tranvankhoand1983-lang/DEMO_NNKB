const Category = require('../models/Category');
const Product = require('../models/Product');

exports.getCategories = async (req, res) => {
  try {
    const [categories, products] = await Promise.all([
      Category.find().sort({ id: 1 }),
      Product.find({}, { categoryId: 1, category: 1 })
    ]);

    const countById = new Map();
    const countBySlug = new Map();
    for (const p of products) {
      if (p.categoryId) countById.set(Number(p.categoryId), (countById.get(Number(p.categoryId)) || 0) + 1);
      if (p.category) countBySlug.set(p.category.toLowerCase(), (countBySlug.get(p.category.toLowerCase()) || 0) + 1);
    }

    res.json(categories.map(c => ({
      id: c.id,
      slug: c.slug,
      name: c.name,
      imageUrl: c.imageUrl,
      description: c.description,
      productCount: countById.get(Number(c.id)) ?? countBySlug.get((c.slug || '').toLowerCase()) ?? 0,
      createdAt: c.createdAt
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getCategoryById = async (req, res) => {
  try {
    const category = await Category.findOne({ id: Number(req.params.id) });
    if (!category) return res.status(404).json({ message: 'Không tìm thấy danh mục' });
    res.json(category);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.createCategory = async (req, res) => {
  try {
    const { name, slug, imageUrl, description } = req.body;
    const dup = await Category.findOne({ $or: [{ name }, { slug }] });
    if (dup) return res.status(400).send('Category name or slug already exists.');

    const maxCat = await Category.findOne().sort({ id: -1 });
    const newId = maxCat ? maxCat.id + 1 : 1;
    const cat = await Category.create({ id: newId, name, slug, imageUrl, description, createdAt: new Date() });
    res.status(200).json(cat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.updateCategory = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { name, slug, imageUrl, description } = req.body;
    const dup = await Category.findOne({ $or: [{ name }, { slug }], id: { $ne: id } });
    if (dup) return res.status(400).send('Category name or slug already exists.');

    const cat = await Category.findOneAndUpdate({ id }, { name, slug, imageUrl, description }, { new: true });
    if (!cat) return res.status(404).json({ message: 'Không tìm thấy danh mục' });
    res.json(cat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.deleteCategory = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const cat = await Category.findOne({ id });
    if (!cat) return res.status(404).json({ message: 'Không tìm thấy danh mục' });

    const hasProducts = await Product.exists({ $or: [{ categoryId: id }, { category: cat.slug }] });
    if (hasProducts) return res.status(400).send('Cannot delete category containing products.');

    await Category.deleteOne({ id });
    res.json({ message: 'Xoá danh mục thành công' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
