const Product = require('../models/Product');
const Category = require('../models/Category');
const Material = require('../models/Material');
const { notifyNewProduct } = require('../utils/marketingNotificationService');

const resolveCategory = async (dto) => {
  if (dto.categoryId) {
    const cat = await Category.findOne({ id: Number(dto.categoryId) });
    if (cat) return cat;
  }
  if (dto.category) {
    const rx = { $regex: `^${String(dto.category).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' };
    return Category.findOne({ $or: [{ slug: rx }, { name: rx }] });
  }
  return null;
};

const resolveMaterial = async (dto) => {
  if (dto.materialId) {
    const mat = await Material.findOne({ id: Number(dto.materialId) });
    if (mat) return mat;
  }
  if (dto.material) {
    const rx = { $regex: `^${String(dto.material).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' };
    return Material.findOne({ $or: [{ slug: rx }, { name: rx }] });
  }
  return null;
};

const getNextVariantId = async () => {
  const prods = await Product.find({}, { 'variants.id': 1 });
  let maxId = 0;
  for (const p of prods) {
    for (const v of (p.variants || [])) {
      if (v.id && Number(v.id) > maxId) maxId = Number(v.id);
    }
  }
  return maxId + 1;
};

// GET /api/products
exports.getProducts = async (req, res) => {
  try {
    const { search, category, material, minPrice, maxPrice, sort } = req.query;
    const andConditions = [];

    if (search && typeof search === 'string' && search.trim()) {
      const rx = { $regex: search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      andConditions.push({
        $or: [{ name: rx }, { sku: rx }, { description: rx }, { categoryName: rx }]
      });
    }
    if (category && typeof category === 'string') {
      andConditions.push({ $or: [{ category }, { categoryName: category }] });
    }
    if (material && typeof material === 'string') {
      andConditions.push({ $or: [{ material }, { materialName: material }] });
    }
    if (minPrice || maxPrice) {
      const priceCond = {};
      if (minPrice) priceCond.$gte = Number(minPrice);
      if (maxPrice) priceCond.$lte = Number(maxPrice);
      andConditions.push({ price: priceCond });
    }

    const query = andConditions.length ? { $and: andConditions } : {};

    let sortOption = { id: 1 };
    if (sort === 'price-asc') sortOption = { price: 1 };
    else if (sort === 'price-desc') sortOption = { price: -1 };
    else if (sort === 'newest') sortOption = { createdAt: -1 };
    else if (sort === 'popular') sortOption = { rating: -1, reviews: -1 };

    const products = await Product.find(query).sort(sortOption);
    res.json(products);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/products/:id
exports.getProductById = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const product = await Product.findOne({ id });
    if (!product) return res.status(404).json({ message: 'Không tìm thấy sản phẩm' });
    res.json(product);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Lọc trắng các trường hợp lệ khi tạo/cập nhật sản phẩm (chống Mass Assignment — không cho ghi đè rating/reviews/reviewCount/_id)
const pickProductFields = (dto = {}) => {
  const allowed = [
    'sku',
    'name',
    'price',
    'originalPrice',
    'category',
    'categoryId',
    'categoryName',
    'material',
    'materialId',
    'materialName',
    'description',
    'originStory',
    'stockQuantity',
    'isNew',
    'isSale',
    'availableSizes',
    'images',
    'detailedImages'
  ];
  const out = {};
  for (const key of allowed) {
    if (dto[key] !== undefined) out[key] = dto[key];
  }
  return out;
};

const pickVariantFields = (v = {}) => ({
  sku: v.sku,
  size: v.size,
  price: v.price !== undefined ? Number(v.price) : undefined,
  originalPrice: v.originalPrice !== undefined && v.originalPrice !== null ? Number(v.originalPrice) : undefined
});

// POST /api/products (Admin)
exports.createProduct = async (req, res) => {
  try {
    const dto = req.body || {};
    const cleanDto = pickProductFields(dto);
    if (cleanDto.sku) {
      const dup = await Product.findOne({
        sku: { $regex: `^${String(cleanDto.sku).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' }
      });
      if (dup) return res.status(400).json({ message: `Mã SKU '${cleanDto.sku}' đã tồn tại trong hệ thống.` });
    }

    const [maxProd, cat, mat, startVarId] = await Promise.all([
      Product.findOne().sort({ id: -1 }),
      resolveCategory(cleanDto),
      resolveMaterial(cleanDto),
      getNextVariantId()
    ]);

    const newId = maxProd ? maxProd.id + 1 : 1;
    let nextVarId = startVarId;
    const variants = (Array.isArray(dto.variants) ? dto.variants : []).map(v => ({
      ...pickVariantFields(v),
      id: v.id && Number(v.id) > 0 ? Number(v.id) : nextVarId++,
      productId: newId,
      stockQuantity: Number(v.stockQuantity) || 0,
      isSale: Boolean(v.isSale),
      inStock: (Number(v.stockQuantity) || 0) > 0,
      createdAt: new Date()
    }));

    const images = Array.isArray(cleanDto.images)
      ? cleanDto.images
      : (cleanDto.detailedImages ? cleanDto.detailedImages.map(i => i.url) : []);
    const totalStock = variants.length
      ? variants.reduce((s, v) => s + (v.stockQuantity || 0), 0)
      : (Number(cleanDto.stockQuantity) || 0);

    const product = await Product.create({
      ...cleanDto,
      id: newId,
      category: cat ? cat.slug : (cleanDto.category || ''),
      categoryId: cat ? cat.id : (cleanDto.categoryId || null),
      categoryName: cat ? cat.name : (cleanDto.categoryName || ''),
      material: mat ? mat.slug : (cleanDto.material || ''),
      materialId: mat ? mat.id : (cleanDto.materialId || null),
      materialName: mat ? mat.name : (cleanDto.materialName || ''),
      images,
      variants,
      availableSizes: [...new Set(variants.map(v => v.size).filter(Boolean))],
      stockQuantity: totalStock,
      inStock: totalStock > 0
    });

    // Tự động gửi thông báo sản phẩm mới cho khách hàng (chỉ khi sản phẩm công khai & có hàng)
    await notifyNewProduct(product).catch((e) => console.error('[CreateProduct Notify Error]:', e.message));

    res.status(201).json(product);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PUT /api/products/:id (Admin)
exports.updateProduct = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const dto = req.body || {};
    const cleanDto = pickProductFields(dto);
    const existing = await Product.findOne({ id });
    if (!existing) return res.status(404).json({ message: 'Không tìm thấy sản phẩm' });

    if (cleanDto.sku) {
      const dup = await Product.findOne({
        sku: { $regex: `^${String(cleanDto.sku).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
        id: { $ne: id }
      });
      if (dup) return res.status(400).json({ message: `Mã SKU '${cleanDto.sku}' đã bị trùng với một sản phẩm khác.` });
    }

    const [cat, mat, startVarId] = await Promise.all([
      resolveCategory(cleanDto),
      resolveMaterial(cleanDto),
      getNextVariantId()
    ]);

    let nextVarId = startVarId;
    const existingVars = Array.isArray(existing.variants) ? existing.variants : [];
    const usedIds = new Set();
    const resolveExistingVariantId = (v) => {
      if (v.id && Number(v.id) > 0 && !usedIds.has(Number(v.id))) {
        usedIds.add(Number(v.id));
        return Number(v.id);
      }
      const skuKey = String(v.sku || '').trim().toLowerCase();
      const sizeKey = String(v.size || '').trim().toLowerCase();
      const matched = existingVars.find((ev) => {
        if (!ev.id || usedIds.has(Number(ev.id))) return false;
        if (skuKey && String(ev.sku || '').trim().toLowerCase() === skuKey) return true;
        if (sizeKey && String(ev.size || '').trim().toLowerCase() === sizeKey) return true;
        return false;
      });
      if (matched) {
        usedIds.add(Number(matched.id));
        return Number(matched.id);
      }
      return nextVarId++;
    };

    const variants = Array.isArray(dto.variants)
      ? dto.variants.map(v => ({
          ...pickVariantFields(v),
          id: resolveExistingVariantId(v),
          productId: id,
          stockQuantity: Number(v.stockQuantity) || 0,
          isSale: Boolean(v.isSale),
          inStock: (Number(v.stockQuantity) || 0) > 0
        }))
      : existing.variants;

    const totalStock = variants.length
      ? variants.reduce((s, v) => s + (v.stockQuantity || 0), 0)
      : (cleanDto.stockQuantity !== undefined ? Number(cleanDto.stockQuantity) : existing.stockQuantity);

    const updateData = {
      ...cleanDto,
      id,
      variants,
      availableSizes: [...new Set(variants.map(v => v.size).filter(Boolean))],
      stockQuantity: totalStock,
      inStock: totalStock > 0
    };
    if (cat) {
      updateData.category = cat.slug;
      updateData.categoryId = cat.id;
      updateData.categoryName = cat.name;
    }
    if (mat) {
      updateData.material = mat.slug;
      updateData.materialId = mat.id;
      updateData.materialName = mat.name;
    }

    const product = await Product.findOneAndUpdate({ id }, updateData, { new: true });
    res.json(product);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/products/:id (Admin)
exports.deleteProduct = async (req, res) => {
  try {
    const id = Number(req.params.id);
    const product = await Product.findOneAndDelete({ id });
    if (!product) return res.status(404).json({ message: 'Không tìm thấy sản phẩm' });
    res.json({ message: 'Xoá sản phẩm thành công' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
