const Cart = require('../models/Cart');
const Product = require('../models/Product');

const resolveCartVariant = (ci, variants) => {
  if (!Array.isArray(variants) || variants.length === 0) return null;
  if (ci.variantId) {
    const exact = variants.find(v => Number(v.id) === Number(ci.variantId));
    if (exact) return exact;
  }
  if (ci.size) {
    const sizeKey = String(ci.size).trim().toLowerCase();
    const bySize = variants.find(v => String(v.size || '').trim().toLowerCase() === sizeKey);
    if (bySize) return bySize;
  }
  return variants.find(v => (Number(v.stockQuantity) || 0) > 0) || variants[0] || null;
};

const formatCartItem = (ci, product) => {
  const variants = product ? (product.variants || []) : [];
  const variant = resolveCartVariant(ci, variants);
  const images = product ? (product.images || []) : (ci.product?.images || []);
  const stockQuantity = product ? (product.stockQuantity || 0) : 0;
  const inStock = stockQuantity > 0 || variants.some(v => (v.stockQuantity || 0) > 0);

  return {
    id: ci.id,
    quantity: ci.quantity,
    size: variant?.size || ci.size || undefined,
    variantId: variant?.id || undefined,
    product: product ? {
      id: product.id,
      sku: product.sku,
      name: product.name,
      price: product.price,
      originalPrice: product.originalPrice,
      category: product.category || '',
      material: product.material || '',
      images,
      description: product.description || '',
      isNew: Boolean(product.isNew),
      isSale: Boolean(product.isSale),
      inStock,
      stockQuantity,
      rating: product.rating || 5,
      reviews: product.reviews || product.reviewCount || 0,
      availableSizes: variants.map(v => v.size).filter(Boolean),
      variants: variants.map(v => ({
        id: v.id,
        productId: v.productId || product.id,
        sku: v.sku,
        size: v.size,
        price: v.price,
        originalPrice: v.originalPrice,
        stockQuantity: v.stockQuantity,
        isSale: Boolean(v.isSale)
      }))
    } : ci.product,
    variant: variant ? {
      id: variant.id,
      productId: variant.productId || product.id,
      sku: variant.sku,
      size: variant.size,
      price: variant.price,
      originalPrice: variant.originalPrice,
      stockQuantity: variant.stockQuantity,
      isSale: Boolean(variant.isSale)
    } : null,
    priceAtPurchase: variant?.price ?? product?.price ?? ci.product?.price ?? 0
  };
};

// GET /api/carts
exports.getCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const cart = await Cart.findOne({ userId });
    if (!cart || !cart.items || cart.items.length === 0) {
      return res.json([]);
    }

    const productIds = [...new Set(cart.items.map(i => Number(i.productId)))];
    const products = await Product.find({ id: { $in: productIds } });
    const prodMap = new Map(products.map(p => [Number(p.id), p]));

    // Tự động đồng bộ lại variantId cũ đã bị thay đổi khi Admin cập nhật biến thể sản phẩm
    let cartHealed = false;
    for (const ci of cart.items) {
      const p = prodMap.get(Number(ci.productId));
      if (!p) continue;
      const resolved = resolveCartVariant(ci, p.variants || []);
      if (resolved && Number(ci.variantId) !== Number(resolved.id)) {
        ci.variantId = Number(resolved.id);
        if (!ci.size && resolved.size) ci.size = resolved.size;
        cartHealed = true;
      }
    }
    if (cartHealed) {
      await cart.save();
    }

    const result = cart.items
      .filter(ci => prodMap.has(Number(ci.productId)))
      .map(ci => formatCartItem(ci, prodMap.get(Number(ci.productId))));

    res.json(result);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Tính tồn kho khả dụng (chỉ KIỂM TRA, tuyệt đối KHÔNG trừ kho ở bước giỏ hàng)
const getAvailableStockForItem = (product, variantId, size) => {
  if (!product) return 0;
  const variants = Array.isArray(product.variants) ? product.variants : [];
  if (variants.length > 0) {
    let matched = null;
    if (variantId !== undefined && variantId !== null && Number(variantId) > 0) {
      matched = variants.find((v) => Number(v.id) === Number(variantId));
    }
    if (!matched && size) {
      matched = variants.find((v) => String(v.size || '').trim() === String(size).trim());
    }
    if (matched) return Math.max(0, Number(matched.stockQuantity) || 0);
    return Math.max(0, variants.reduce((s, v) => s + (Number(v.stockQuantity) || 0), 0));
  }
  return Math.max(0, Number(product.stockQuantity) || 0);
};

// POST /api/carts/items
exports.addToCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { productId, variantId, quantity, size } = req.body;
    const qty = Math.max(1, Math.floor(Number(quantity) || 1));

    const product = await Product.findOne({ id: Number(productId) });
    if (!product) return res.status(404).json({ message: 'Sản phẩm không tồn tại' });

    let cart = await Cart.findOne({ userId });
    if (!cart) {
      const maxC = await Cart.findOne().sort({ id: -1 });
      const newId = maxC ? maxC.id + 1 : 1;
      cart = await Cart.create({ id: newId, userId, items: [] });
    }

    const normVariantId = variantId !== undefined && variantId !== null ? Number(variantId) : null;
    const existingItem = cart.items.find(i =>
      Number(i.productId) === Number(productId) &&
      (normVariantId !== null ? Number(i.variantId) === normVariantId : (i.size || '') === (size || ''))
    );

    const availableStock = getAvailableStockForItem(product, normVariantId, size);
    const nextQty = (existingItem ? Number(existingItem.quantity) || 0 : 0) + qty;
    if (availableStock <= 0) {
      return res.status(400).json({ message: `Sản phẩm ${product.name} hiện đã hết hàng.` });
    }
    if (nextQty > availableStock) {
      return res.status(400).json({
        message: `Sản phẩm ${product.name} chỉ còn ${availableStock} sản phẩm trong kho (giỏ của bạn hiện có ${existingItem ? existingItem.quantity : 0}).`
      });
    }

    if (existingItem) {
      existingItem.quantity = nextQty;
    } else {
      const maxItemId = cart.items.reduce((max, i) => Math.max(max, i.id || 0), 0);
      cart.items.push({
        id: maxItemId + 1,
        cartId: cart.id,
        productId: Number(productId),
        variantId: normVariantId,
        quantity: qty,
        size: size || null,
        product: {
          id: product.id,
          name: product.name,
          price: product.price,
          images: product.images
        }
      });
    }

    await cart.save();
    res.status(200).json({ message: 'Đã thêm vào giỏ hàng' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PUT /api/carts/items
exports.updateQuantity = async (req, res) => {
  try {
    const userId = req.user.id;
    const { cartItemId, id, productId, variantId, size, quantity } = req.body;

    const cart = await Cart.findOne({ userId });
    if (!cart) return res.status(404).json({ message: 'Giỏ hàng không tồn tại' });

    let idx = -1;
    if (cartItemId || id) {
      const targetId = Number(cartItemId || id);
      idx = cart.items.findIndex(i => Number(i.id) === targetId);
    }
    if (idx === -1 && productId !== undefined) {
      const normVar = variantId !== undefined && variantId !== null ? Number(variantId) : null;
      idx = cart.items.findIndex(i =>
        Number(i.productId) === Number(productId) &&
        (normVar !== null ? Number(i.variantId) === normVar : (!size || i.size === size))
      );
    }

    if (idx === -1) return res.status(404).json({ message: 'Món hàng không tồn tại trong giỏ' });

    if (Number(quantity) <= 0) {
      cart.items.splice(idx, 1);
    } else {
      const targetItem = cart.items[idx];
      const desiredQty = Math.floor(Number(quantity));
      const product = await Product.findOne({ id: Number(targetItem.productId) });
      if (product) {
        const availableStock = getAvailableStockForItem(product, targetItem.variantId, targetItem.size);
        if (availableStock <= 0) {
          return res.status(400).json({ message: `Sản phẩm ${product.name} hiện đã hết hàng.` });
        }
        if (desiredQty > availableStock) {
          return res.status(400).json({
            message: `Sản phẩm ${product.name} chỉ còn ${availableStock} sản phẩm trong kho.`
          });
        }
      }
      targetItem.quantity = desiredQty;
    }

    await cart.save();
    res.json({ message: 'Cập nhật số lượng thành công' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/carts/items
exports.removeFromCart = async (req, res) => {
  try {
    const userId = req.user.id;
    const { cartItemId, id, productId, variantId, size } = req.body || {};

    const cart = await Cart.findOne({ userId });
    if (!cart) return res.status(404).json({ message: 'Giỏ hàng không tồn tại' });

    const beforeLen = cart.items.length;
    if (cartItemId || id) {
      const targetId = Number(cartItemId || id);
      cart.items = cart.items.filter(i => Number(i.id) !== targetId);
    }
    if (cart.items.length === beforeLen && productId !== undefined) {
      const normVar = variantId !== undefined && variantId !== null ? Number(variantId) : null;
      cart.items = cart.items.filter(i => !(
        Number(i.productId) === Number(productId) &&
        (normVar !== null ? Number(i.variantId) === normVar : (!size || i.size === size))
      ));
    }

    await cart.save();
    res.json({ message: 'Đã xóa khỏi giỏ hàng' });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// DELETE /api/carts
exports.clearCart = async (req, res) => {
  try {
    const userId = req.user.id;
    await Cart.findOneAndUpdate({ userId }, { items: [] });
    res.json({ message: 'Đã làm trống giỏ hàng' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
