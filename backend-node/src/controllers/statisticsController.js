const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');

const getPeriodRange = (period = 'month') => {
  const endDate = new Date();
  const days = period === 'week' ? 7 : period === 'quarter' ? 90 : period === 'year' ? 365 : 30;
  const startDate = new Date(endDate.getTime() - days * 24 * 3600 * 1000);
  return { startDate, endDate };
};

const isRevenueOrder = (o) => {
  const st = (o.orderStatus || o.status || '').toLowerCase();
  const ps = (o.paymentStatus || '').toLowerCase();
  return st !== 'hủy' && st !== 'cancelled' && (st === 'hoàn tất' || st === 'completed' || ps === 'paid');
};

const calcTrend = (currentVal, previousVal) => {
  const cur = Number(currentVal) || 0;
  const prev = Number(previousVal) || 0;
  if (prev === 0) {
    if (cur === 0) return { value: '0%', up: true };
    return { value: '+100%', up: true };
  }
  const pct = ((cur - prev) / prev) * 100;
  const rounded = Math.abs(Math.round(pct * 10) / 10);
  return {
    value: `${rounded}%`,
    up: pct >= 0
  };
};

// GET /api/statistics/dashboard (Số liệu & % tăng trưởng tính thực tế từ MongoDB)
exports.getDashboardStats = async (req, res) => {
  try {
    const now = Date.now();
    const d30 = new Date(now - 30 * 24 * 3600 * 1000);
    const d60 = new Date(now - 60 * 24 * 3600 * 1000);

    const [
      totalOrders,
      totalProducts,
      totalCustomers,
      allOrders,
      prodsCurr,
      prodsPrev,
      usersCurr,
      usersPrev
    ] = await Promise.all([
      Order.countDocuments(),
      Product.countDocuments(),
      User.countDocuments(),
      Order.find().sort({ createdAt: -1 }),
      Product.countDocuments({ createdAt: { $gte: d30 } }),
      Product.countDocuments({ createdAt: { $gte: d60, $lt: d30 } }),
      User.countDocuments({ createdAt: { $gte: d30 } }),
      User.countDocuments({ createdAt: { $gte: d60, $lt: d30 } })
    ]);

    const totalRevenue = allOrders
      .filter(isRevenueOrder)
      .reduce((sum, o) => sum + (Number(o.totalAmount) || 0), 0);

    const ordersCurr = allOrders.filter(o => o.createdAt && new Date(o.createdAt) >= d30);
    const ordersPrev = allOrders.filter(o => o.createdAt && new Date(o.createdAt) >= d60 && new Date(o.createdAt) < d30);

    const revCurr = ordersCurr.filter(isRevenueOrder).reduce((s, o) => s + (Number(o.totalAmount) || 0), 0);
    const revPrev = ordersPrev.filter(isRevenueOrder).reduce((s, o) => s + (Number(o.totalAmount) || 0), 0);

    const recentOrders = allOrders.slice(0, 10).map(o => ({
      id: o.id,
      customerName: (`${o.firstName || ''} ${o.lastName || ''}`).trim() || o.recipientName || 'Khách hàng',
      totalPrice: Number(o.totalAmount) || 0,
      status: o.orderStatus || o.status || 'Chờ xác nhận',
      createdAt: o.createdAt
    }));

    res.json({
      totalRevenue,
      totalOrders,
      totalCustomers,
      totalProducts,
      trends: {
        revenue: calcTrend(revCurr, revPrev),
        orders: calcTrend(ordersCurr.length, ordersPrev.length),
        products: calcTrend(prodsCurr, prodsPrev),
        customers: calcTrend(usersCurr, usersPrev)
      },
      recentOrders
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/statistics/revenue?period=month
exports.getRevenueStats = async (req, res) => {
  try {
    const period = (req.query.period || 'month').toLowerCase();
    const { startDate, endDate } = getPeriodRange(period);
    const orders = await Order.find({ createdAt: { $gte: startDate, $lte: endDate } });
    const paid = orders.filter(isRevenueOrder);

    const byDate = new Map();
    for (const o of paid) {
      const d = new Date(o.createdAt);
      const key = period === 'year'
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
        : d.toISOString().slice(0, 10);
      const cur = byDate.get(key) || { date: key, revenue: 0, orders: 0 };
      cur.revenue += Number(o.totalAmount) || 0;
      cur.orders += 1;
      byDate.set(key, cur);
    }

    const data = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    res.json({
      period,
      startDate,
      endDate,
      totalRevenue: data.reduce((s, x) => s + x.revenue, 0),
      totalOrders: data.reduce((s, x) => s + x.orders, 0),
      data
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/statistics/orders?period=month
exports.getOrderStats = async (req, res) => {
  try {
    const period = (req.query.period || 'month').toLowerCase();
    const { startDate, endDate } = getPeriodRange(period);
    const orders = await Order.find({ createdAt: { $gte: startDate, $lte: endDate } });

    const byStatus = new Map();
    for (const o of orders) {
      const status = o.orderStatus || o.status || 'Chờ xác nhận';
      const cur = byStatus.get(status) || { status, count: 0, revenue: 0 };
      cur.count += 1;
      cur.revenue += Number(o.totalAmount) || 0;
      byStatus.set(status, cur);
    }

    res.json({ period, startDate, endDate, data: [...byStatus.values()] });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/statistics/products
exports.getProductStats = async (req, res) => {
  try {
    const [orders, products] = await Promise.all([Order.find(), Product.find()]);
    const prodMap = new Map(products.map(p => [Number(p.id), p]));
    const soldMap = new Map();

    for (const o of orders) {
      for (const item of (o.items || [])) {
        const pid = Number(item.productId);
        if (!pid) continue;
        const cur = soldMap.get(pid) || { productId: pid, totalSold: 0, revenue: 0 };
        cur.totalSold += Number(item.quantity) || 0;
        cur.revenue += (Number(item.priceAtPurchase) || 0) * (Number(item.quantity) || 0);
        soldMap.set(pid, cur);
      }
    }

    const topProducts = [...soldMap.values()]
      .sort((a, b) => b.totalSold - a.totalSold)
      .slice(0, 10)
      .map(x => ({
        ...x,
        productName: prodMap.get(x.productId)?.name || 'Sản phẩm'
      }));

    const lowStockProducts = products
      .filter(p => (p.stockQuantity || 0) <= 10)
      .sort((a, b) => (a.stockQuantity || 0) - (b.stockQuantity || 0))
      .slice(0, 10)
      .map(p => ({
        productId: p.id,
        productName: p.name,
        stockQuantity: p.stockQuantity || 0,
        inStock: (p.stockQuantity || 0) > 0
      }));

    res.json({ topProducts, lowStockProducts });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/statistics/customers?period=month
exports.getCustomerStats = async (req, res) => {
  try {
    const period = (req.query.period || 'month').toLowerCase();
    const { startDate, endDate } = getPeriodRange(period);
    const [newCustomers, totalCustomers, orders, users] = await Promise.all([
      User.countDocuments({ createdAt: { $gte: startDate, $lte: endDate } }),
      User.countDocuments(),
      Order.find({ createdAt: { $gte: startDate, $lte: endDate } }),
      User.find().select('-password')
    ]);

    const userMap = new Map(users.map(u => [u.id, u]));
    const spendMap = new Map();
    for (const o of orders) {
      if (!o.userId) continue;
      const cur = spendMap.get(o.userId) || { userId: o.userId, totalOrders: 0, totalSpent: 0 };
      cur.totalOrders += 1;
      cur.totalSpent += Number(o.totalAmount) || 0;
      spendMap.set(o.userId, cur);
    }

    const topCustomers = [...spendMap.values()]
      .sort((a, b) => b.totalSpent - a.totalSpent)
      .slice(0, 10)
      .map(c => ({
        ...c,
        customerName: userMap.get(c.userId)?.fullName || 'Khách hàng',
        email: userMap.get(c.userId)?.email || ''
      }));

    res.json({ period, startDate, endDate, newCustomers, totalCustomers, topCustomers });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
