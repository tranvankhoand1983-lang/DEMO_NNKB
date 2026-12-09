const Material = require('../models/Material');
const Product = require('../models/Product');

// Khớp 100% C# MaterialsController.cs: trả về { id: slug, label: name, numericId, slug, name }
exports.getMaterials = async (req, res) => {
  try {
    const materials = await Material.find().sort({ id: 1 });
    res.json(materials.map(m => ({
      id: m.slug,
      numericId: m.id,
      label: m.name,
      slug: m.slug,
      name: m.name
    })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.getMaterialById = async (req, res) => {
  try {
    const material = await Material.findOne({ id: Number(req.params.id) });
    if (!material) return res.status(404).json({ message: 'Không tìm thấy chất liệu' });
    res.json(material);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.createMaterial = async (req, res) => {
  try {
    const { name, slug } = req.body;
    if (!name || !slug) return res.status(400).json({ message: 'Vui lòng nhập tên và slug chất liệu' });

    const dup = await Material.findOne({ $or: [{ name }, { slug }] });
    if (dup) return res.status(400).json({ message: 'Tên hoặc slug chất liệu đã tồn tại' });

    const maxMat = await Material.findOne().sort({ id: -1 });
    const newId = maxMat ? maxMat.id + 1 : 1;
    const mat = await Material.create({ id: newId, name: name.trim(), slug: slug.trim().toLowerCase() });
    res.status(201).json(mat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.updateMaterial = async (req, res) => {
  try {
    const numericId = Number(req.params.id);
    const { name, slug } = req.body;
    const dup = await Material.findOne({ $or: [{ name }, { slug }], id: { $ne: numericId } });
    if (dup) return res.status(400).json({ message: 'Tên hoặc slug chất liệu đã tồn tại' });

    const mat = await Material.findOneAndUpdate(
      { id: numericId },
      { name: name?.trim(), slug: slug?.trim().toLowerCase() },
      { new: true }
    );
    if (!mat) return res.status(404).json({ message: 'Không tìm thấy chất liệu' });
    res.json(mat);
  } catch (err) {
    res.status(400).json({ message: err.message });
  }
};

exports.deleteMaterial = async (req, res) => {
  try {
    const numericId = Number(req.params.id);
    const mat = await Material.findOne({ id: numericId });
    if (!mat) return res.status(404).json({ message: 'Không tìm thấy chất liệu' });

    const inUse = await Product.exists({ $or: [{ materialId: numericId }, { material: mat.slug }] });
    if (inUse) return res.status(400).json({ message: 'Không thể xóa chất liệu đang có sản phẩm sử dụng' });

    await Material.deleteOne({ id: numericId });
    res.json({ message: 'Xóa chất liệu thành công' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
