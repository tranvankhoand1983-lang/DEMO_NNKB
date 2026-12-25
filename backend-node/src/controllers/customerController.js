const User = require('../models/User');
const Order = require('../models/Order');

const enrichUsers = async (users) => {
  const orders = await Order.find({}, { userId: 1, orderStatus: 1, paymentStatus: 1, totalAmount: 1 });
  const statsByUser = new Map();
  for (const o of orders) {
    if (!o.userId) continue;
    const cur = statsByUser.get(o.userId) || { totalOrders: 0, totalSpent: 0 };
    cur.totalOrders += 1;
    const st = (o.orderStatus || '').toLowerCase();
    const ps = (o.paymentStatus || '').toLowerCase();
    if (st === 'hoàn tất' || ps === 'paid') {
      cur.totalSpent += Number(o.totalAmount) || 0;
    }
    statsByUser.set(o.userId, cur);
  }

  return users.map(u => {
    const st = statsByUser.get(u.id) || { totalOrders: 0, totalSpent: 0 };
    return {
      id: u.id,
      fullName: u.fullName || u.name || '',
      email: u.email,
      phone: u.phone || null,
      role: u.role,
      isActive: u.isActive !== false,
      createdAt: u.createdAt,
      totalOrders: st.totalOrders,
      totalSpent: st.totalSpent
    };
  });
};

// GET /api/customers & GET /api/customers/users
exports.getCustomers = async (req, res) => {
  try {
    const users = await User.find().select('-password').sort({ createdAt: -1 });
    res.json(await enrichUsers(users));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/customers/search?query=...
exports.searchCustomers = async (req, res) => {
  try {
    const q = (req.query.query || '').trim();
    if (!q) return exports.getCustomers(req, res);
    const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    const users = await User.find({
      $or: [{ fullName: rx }, { email: rx }, { phone: rx }]
    }).select('-password').sort({ createdAt: -1 }).limit(50);
    res.json(await enrichUsers(users));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/customers/stats
exports.getCustomerStats = async (req, res) => {
  try {
    const totalCustomers = await User.countDocuments();
    const adminUsers = await User.countDocuments({ role: 'admin' });
    const activeCustomers = await User.countDocuments({ isActive: { $ne: false } });
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const newCustomersThisMonth = await User.countDocuments({ createdAt: { $gte: since } });
    res.json({
      totalCustomers,
      activeCustomers,
      inactiveCustomers: totalCustomers - activeCustomers,
      adminUsers,
      customerUsers: totalCustomers - adminUsers,
      newCustomersThisMonth
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/customers/:id & GET /api/customers/users/:id
exports.getCustomerById = async (req, res) => {
  try {
    const u = await User.findOne({ id: req.params.id }).select('-password');
    if (!u) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });
    res.json({
      id: u.id,
      fullName: u.fullName || u.name || '',
      email: u.email,
      phone: u.phone || null,
      role: u.role,
      isActive: u.isActive !== false,
      createdAt: u.createdAt
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PUT /api/customers/:id
exports.updateCustomer = async (req, res) => {
  try {
    const { fullName, email, phone, role, isActive } = req.body;
    const user = await User.findOne({ id: req.params.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });

    if (email && email.toLowerCase() !== user.email.toLowerCase()) {
      const dup = await User.findOne({
        email: { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
        id: { $ne: req.params.id }
      });
      if (dup) return res.status(400).json({ message: 'Email đã tồn tại' });
      user.email = email;
    }

    if (fullName) { user.fullName = fullName; user.name = fullName; }
    if (phone !== undefined) {
      const cleanPhone = typeof phone === 'string' ? phone.trim() : (phone === null ? '' : String(phone).trim());
      if (cleanPhone && !/^\d{10}$/.test(cleanPhone)) {
        return res.status(400).json({ message: 'Số điện thoại phải gồm đúng 10 chữ số (VD: 0912345678).' });
      }
      user.phone = cleanPhone || null;
    }

    const isSelf = req.user && String(req.user.id) === String(user.id);
    let shouldRevokeSessions = false;

    if (role !== undefined && role !== null && String(role).trim()) {
      const normalizedRole = String(role).trim().toLowerCase();
      if (!['customer', 'staff', 'admin'].includes(normalizedRole)) {
        return res.status(400).json({ message: 'Vai trò không hợp lệ (chỉ chấp nhận customer, staff, admin).' });
      }
      if (isSelf && normalizedRole !== String(user.role || '').toLowerCase()) {
        return res.status(400).json({ message: 'Không thể tự thay đổi vai trò của tài khoản quản trị đang đăng nhập.' });
      }
      if (normalizedRole !== String(user.role || '').toLowerCase()) {
        user.role = normalizedRole;
        shouldRevokeSessions = true;
      }
    }

    if (typeof isActive === 'boolean') {
      if (isSelf && isActive === false) {
        return res.status(400).json({ message: 'Không thể tự khóa tài khoản quản trị đang đăng nhập.' });
      }
      if (isActive === false && user.isActive !== false) {
        shouldRevokeSessions = true;
      }
      user.isActive = isActive;
    }

    if (shouldRevokeSessions) {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
    }

    await user.save();
    res.json({
      id: user.id,
      fullName: user.fullName,
      email: user.email,
      phone: user.phone,
      role: user.role,
      isActive: user.isActive,
      createdAt: user.createdAt
    });
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

// PATCH /api/customers/:id/toggle-status
exports.toggleStatus = async (req, res) => {
  try {
    if (req.user && String(req.user.id) === String(req.params.id)) {
      return res.status(400).json({ message: 'Không thể tự khóa tài khoản quản trị đang đăng nhập.' });
    }
    const user = await User.findOne({ id: req.params.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });
    user.isActive = !user.isActive;
    if (!user.isActive) {
      user.tokenVersion = (user.tokenVersion || 0) + 1;
    }
    await user.save();
    res.json({ isActive: user.isActive });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// DELETE /api/customers/:id
exports.deleteCustomer = async (req, res) => {
  try {
    if (req.user && String(req.user.id) === String(req.params.id)) {
      return res.status(400).json({ message: 'Không thể tự xóa tài khoản quản trị đang đăng nhập.' });
    }
    const user = await User.findOne({ id: req.params.id });
    if (!user) return res.status(404).json({ message: 'Không tìm thấy khách hàng' });

    const hasOrders = await Order.exists({ userId: req.params.id });
    if (hasOrders) {
      return res.status(400).json({ message: 'Không thể xóa khách hàng đã có đơn hàng' });
    }

    await User.deleteOne({ id: req.params.id });
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
