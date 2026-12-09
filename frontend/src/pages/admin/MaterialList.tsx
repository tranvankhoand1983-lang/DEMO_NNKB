import React, { useState, useEffect } from 'react';
import api from '../../services/api';
import './AdminLayout.css';

interface Material {
  id: string;
  numericId: number;
  slug: string;
  name: string;
  label: string;
}

const generateSlug = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/[^0-9a-z-\s]/g, '')
    .trim()
    .replace(/\s+/g, '-');

const MaterialList: React.FC = () => {
  const [materials, setMaterials] = useState<Material[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingMaterial, setEditingMaterial] = useState<Material | null>(null);
  const [formData, setFormData] = useState({ name: '', slug: '' });

  const fetchMaterials = async () => {
    try {
      setIsLoading(true);
      const res = await api.get('/materials');
      setMaterials(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchMaterials();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingMaterial) {
        await api.put(`/materials/${editingMaterial.numericId}`, formData);
      } else {
        await api.post('/materials', formData);
      }
      setIsModalOpen(false);
      setEditingMaterial(null);
      setFormData({ name: '', slug: '' });
      fetchMaterials();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Có lỗi xảy ra. Tên hoặc slug chất liệu có thể đã tồn tại.');
    }
  };

  const handleDelete = async (numericId: number) => {
    if (!window.confirm('Bạn có chắc muốn xóa chất liệu này?')) return;
    try {
      await api.delete(`/materials/${numericId}`);
      fetchMaterials();
    } catch (err: any) {
      alert(err.response?.data?.message || 'Không thể xóa chất liệu đang có sản phẩm sử dụng.');
    }
  };

  return (
    <div className="admin-page material-mgmt">
      <div className="admin-header">
        <h2 className="admin-title">Quản lý Chất liệu</h2>
        <button
          className="btn-primary"
          onClick={() => {
            setEditingMaterial(null);
            setFormData({ name: '', slug: '' });
            setIsModalOpen(true);
          }}
        >
          Thêm chất liệu
        </button>
      </div>

      <div className="admin-card">
        <table className="admin-table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Tên chất liệu</th>
              <th>Slug</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={4} style={{ textAlign: 'center' }}>Đang tải...</td>
              </tr>
            ) : materials.length === 0 ? (
              <tr>
                <td colSpan={4} style={{ textAlign: 'center' }}>Chưa có chất liệu nào</td>
              </tr>
            ) : (
              materials.map((m) => (
                <tr key={m.slug}>
                  <td>{m.numericId}</td>
                  <td style={{ fontWeight: 600 }}>{m.name || m.label}</td>
                  <td><code>{m.slug}</code></td>
                  <td>
                    <div className="table-actions">
                      <button
                        className="btn-icon"
                        onClick={() => {
                          setEditingMaterial(m);
                          setFormData({ name: m.name || m.label, slug: m.slug });
                          setIsModalOpen(true);
                        }}
                      >
                        Sửa
                      </button>
                      <button
                        className="btn-icon delete"
                        onClick={() => handleDelete(m.numericId)}
                      >
                        Xóa
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {isModalOpen && (
        <div className="admin-modal-overlay">
          <div className="admin-modal" style={{ maxWidth: 480 }}>
            <button className="admin-modal-close" onClick={() => setIsModalOpen(false)}>×</button>
            <h3>{editingMaterial ? 'Sửa' : 'Thêm'} Chất liệu</h3>
            <form onSubmit={handleSubmit} className="admin-form">
              <div className="form-group">
                <label>Tên chất liệu <span className="required-star">*</span></label>
                <input
                  type="text"
                  className="form-control"
                  value={formData.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    setFormData({
                      name,
                      slug: editingMaterial ? formData.slug : generateSlug(name)
                    });
                  }}
                  required
                />
              </div>
              <div className="form-group">
                <label>Slug (định danh) <span className="required-star">*</span></label>
                <input
                  type="text"
                  className="form-control"
                  value={formData.slug}
                  onChange={(e) => setFormData({ ...formData, slug: e.target.value })}
                  required
                />
              </div>
              <div className="admin-modal-actions" style={{ display: 'flex', gap: 12, justifyContent: 'flex-end', marginTop: 16 }}>
                <button type="button" className="btn-outline" onClick={() => setIsModalOpen(false)}>Hủy</button>
                <button type="submit" className="btn-primary">Lưu</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default MaterialList;
