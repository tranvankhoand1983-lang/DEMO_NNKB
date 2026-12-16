const Banner = require('../models/Banner');

exports.getBanners = async (req, res) => {
  try {
    const banners = await Banner.find().sort({ id: -1 });
    res.json(banners);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/banners/active — C# trả về MẢNG các banner đang kích hoạt
exports.getActiveBanner = async (req, res) => {
  try {
    const banners = await Banner.find({ isActive: true }).sort({ id: -1 });
    res.json(banners);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const pickBannerFields = (body = {}) => {
  const out = {};
  for (const k of ['imageUrl', 'subtitle', 'title', 'description', 'isActive']) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  return out;
};

exports.createBanner = async (req, res) => {
  try {
    const maxB = await Banner.findOne().sort({ id: -1 });
    const newId = maxB ? maxB.id + 1 : 1;
    const banner = await Banner.create({ ...pickBannerFields(req.body), id: newId });
    res.status(201).json(banner);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.updateBanner = async (req, res) => {
  try {
    const banner = await Banner.findOneAndUpdate(
      { id: Number(req.params.id) },
      pickBannerFields(req.body),
      { new: true }
    );
    if (!banner) return res.status(404).json({ message: 'Không tìm thấy banner' });
    res.json(banner);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.deleteBanner = async (req, res) => {
  try {
    const banner = await Banner.findOneAndDelete({ id: Number(req.params.id) });
    if (!banner) return res.status(404).json({ message: 'Không tìm thấy banner' });
    res.status(204).send();
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
