const ShopSetting = require('../models/ShopSetting');

exports.getShopSettings = async (req, res) => {
  try {
    const settings = await ShopSetting.findOne();
    res.json(settings || {});
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const pickShopSettingFields = (body = {}) => {
  const out = {};
  for (const k of ['phone', 'email', 'workingHours', 'address', 'facebookUrl', 'instagramUrl']) {
    if (body[k] !== undefined) out[k] = body[k];
  }
  out.updatedAt = new Date();
  return out;
};

exports.updateShopSettings = async (req, res) => {
  try {
    const safeUpdate = pickShopSettingFields(req.body);
    let settings = await ShopSetting.findOne();
    if (settings) {
      settings = await ShopSetting.findOneAndUpdate({}, safeUpdate, { new: true });
    } else {
      settings = await ShopSetting.create({ ...safeUpdate, id: 1 });
    }
    res.json(settings);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};
