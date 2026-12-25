import React, { useState, useEffect, useCallback } from 'react';
import { useLocation } from 'react-router-dom';
import api from '../../services/api';
import ContractDetailModal, { ContractRecord, CONTRACT_STATUS_META } from '../../Components/contract/ContractDetailModal';
import './AdminLayout.css';

interface ContractTemplate {
  id: string;
  code: string;
  version: number;
  title: string;
  sellerInfo: {
    companyName: string;
    address: string;
    phone: string;
    email: string;
    representative: string;
    taxCode: string;
  };
  preamble: string;
  clauses: { code: string; title: string; body: string }[];
  warrantyPolicySummary: string;
  isActive: boolean;
  createdByEmail?: string;
  createdAt: string;
}

const formatVnd = (n: number) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;

const ContractManagement: React.FC = () => {
  const location = useLocation();
  const [tab, setTab] = useState<'contracts' | 'templates'>('contracts');

  const [contracts, setContracts] = useState<ContractRecord[]>([]);
  const [stats, setStats] = useState({ total: 0, pendingCustomer: 0, pendingAdmin: 0, signed: 0, rejected: 0, cancelled: 0, expired: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selected, setSelected] = useState<ContractRecord | null>(null);
  const [manualOrderId, setManualOrderId] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Templates state
  const [templates, setTemplates] = useState<ContractTemplate[]>([]);
  const [tplTitle, setTplTitle] = useState('');
  const [tplPreamble, setTplPreamble] = useState('');
  const [tplWarranty, setTplWarranty] = useState('');
  const [tplSeller, setTplSeller] = useState({
    companyName: '',
    address: '',
    phone: '',
    email: '',
    representative: '',
    taxCode: '',
  });
  const [tplClauses, setTplClauses] = useState<{ code: string; title: string; body: string }[]>([]);
  const [savingTpl, setSavingTpl] = useState(false);

  const fetchContracts = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await api.get(`/contracts?${params.toString()}`);
      const list: ContractRecord[] = res.data?.contracts || [];
      setContracts(list);
      if (res.data?.stats) setStats(res.data.stats);

      const urlParams = new URLSearchParams(location.search);
      const code = urlParams.get('code');
      if (code) {
        const found = list.find((c) => c.contractCode === code || c.id === code);
        if (found) setSelected(found);
      }
    } catch (err) {
      console.error('Error loading admin contracts:', err);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, location.search]);

  const fetchTemplates = useCallback(async () => {
    try {
      const res = await api.get('/contracts/templates');
      const list: ContractTemplate[] = Array.isArray(res.data) ? res.data : [];
      setTemplates(list);
      const active = list.find((t) => t.isActive) || list[0];
      if (active) {
        setTplTitle(active.title);
        setTplPreamble(active.preamble || '');
        setTplWarranty(active.warrantyPolicySummary || '');
        setTplSeller({
          companyName: active.sellerInfo?.companyName || '',
          address: active.sellerInfo?.address || '',
          phone: active.sellerInfo?.phone || '',
          email: active.sellerInfo?.email || '',
          representative: active.sellerInfo?.representative || '',
          taxCode: active.sellerInfo?.taxCode || '',
        });
        setTplClauses(active.clauses || []);
      }
    } catch (err) {
      console.error('Error loading templates:', err);
    }
  }, []);

  useEffect(() => {
    fetchContracts();
  }, [fetchContracts]);

  useEffect(() => {
    if (tab === 'templates') fetchTemplates();
  }, [tab, fetchTemplates]);

  const handleCreateFromOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const oid = manualOrderId.trim();
    if (!oid) return;
    setNotice(null);
    try {
      const res = await api.post(`/contracts/from-order/${encodeURIComponent(oid)}`);
      setNotice({ type: 'success', text: res.data?.message || 'Đã tạo hợp đồng thành công.' });
      setManualOrderId('');
      fetchContracts();
      if (res.data?.contract) setSelected(res.data.contract);
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.response?.data?.message || 'Không thể tạo hợp đồng từ đơn hàng này.' });
    }
  };

  const handleSaveTemplateVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingTpl) return;
    setSavingTpl(true);
    setNotice(null);
    try {
      const res = await api.post('/contracts/templates', {
        code: 'VELMORA_SALES_DEFAULT',
        title: tplTitle,
        preamble: tplPreamble,
        warrantyPolicySummary: tplWarranty,
        sellerInfo: tplSeller,
        clauses: tplClauses,
      });
      setNotice({ type: 'success', text: res.data?.message || 'Đã lưu phiên bản mẫu mới.' });
      fetchTemplates();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.response?.data?.message || 'Không thể lưu phiên bản mẫu hợp đồng.' });
    } finally {
      setSavingTpl(false);
    }
  };

  const handleToggleTemplate = async (id: string) => {
    setNotice(null);
    try {
      const res = await api.patch(`/contracts/templates/${id}/toggle`);
      setNotice({ type: 'success', text: res.data?.message || 'Đã cập nhật mẫu đang áp dụng.' });
      fetchTemplates();
    } catch (err: any) {
      setNotice({ type: 'error', text: err?.response?.data?.message || 'Không thể thay đổi trạng thái mẫu.' });
    }
  };

  return (
    <div className="admin-page">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: '14px',
          marginBottom: '20px',
          paddingBottom: '14px',
          borderBottom: '1px solid #e8e2d8',
        }}
      >
        <div style={{ minWidth: '280px', flex: '1 1 360px' }}>
          <h2 className="admin-title" style={{ margin: 0 }}>Hợp Đồng Mua Bán Điện Tử (E-Contract)</h2>
          <p style={{ fontSize: '13px', color: '#666', margin: '6px 0 0' }}>
            Tự động tạo sau khi đơn hàng thanh toán thành công • Ký 2 phía (OTP Khách + 2FA/Re-auth Admin) • Niêm phong SHA-256 & HMAC
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
          <button
            type="button"
            className={tab === 'contracts' ? 'btn-primary' : 'btn-outline'}
            style={{ padding: '9px 16px', fontSize: '13px', whiteSpace: 'nowrap' }}
            onClick={() => setTab('contracts')}
          >
            Danh sách Hợp đồng ({stats.total})
          </button>
          <button
            type="button"
            className={tab === 'templates' ? 'btn-primary' : 'btn-outline'}
            style={{ padding: '9px 16px', fontSize: '13px', whiteSpace: 'nowrap' }}
            onClick={() => setTab('templates')}
          >
            Mẫu Điều Khoản
          </button>
        </div>
      </div>

      {notice && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: '8px',
            marginBottom: '16px',
            fontSize: '13px',
            background: notice.type === 'error' ? '#fef2f2' : '#ecfdf5',
            color: notice.type === 'error' ? '#991b1b' : '#065f46',
            border: `1px solid ${notice.type === 'error' ? '#fecaca' : '#a7f3d0'}`,
          }}
        >
          {notice.text}
        </div>
      )}

      {tab === 'contracts' ? (
        <>
          {/* KPI Summary */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px', marginBottom: '18px' }}>
            {[
              { label: 'Tổng hợp đồng', value: stats.total, color: '#1c1b19' },
              { label: 'Chờ khách ký OTP', value: stats.pendingCustomer, color: '#92400e' },
              { label: 'Chờ Admin ký', value: stats.pendingAdmin, color: '#1e40af' },
              { label: 'Đã hoàn tất (Signed)', value: stats.signed, color: '#166534' },
              { label: 'Từ chối / Hủy / Hết hạn', value: stats.rejected + stats.cancelled + stats.expired, color: '#991b1b' },
            ].map((k) => (
              <div key={k.label} className="admin-card" style={{ padding: '14px 16px' }}>
                <div style={{ fontSize: '12px', color: '#666' }}>{k.label}</div>
                <div style={{ fontSize: '24px', fontWeight: 700, color: k.color, marginTop: '4px' }}>{k.value}</div>
              </div>
            ))}
          </div>

          {/* Filter & Manual create for historical paid orders */}
          <div className="admin-card" style={{ padding: '16px', marginBottom: '16px', display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                className="form-control"
                style={{ width: '250px' }}
                placeholder="Tìm mã HĐ, mã đơn, tên/email khách..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select className="form-control" style={{ width: '200px' }} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">Tất cả trạng thái</option>
                <option value="PendingCustomer">Chờ khách xác nhận</option>
                <option value="PendingAdmin">Chờ VELMORA ký</option>
                <option value="Signed">Đã hoàn tất (Signed)</option>
                <option value="Rejected">Khách từ chối</option>
                <option value="Cancelled">Đã hủy</option>
                <option value="Expired">Hết hạn</option>
              </select>
            </div>

            <form onSubmit={handleCreateFromOrder} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <input
                type="text"
                className="form-control"
                style={{ width: '190px' }}
                placeholder="Mã đơn đã Paid (ORD-...)"
                value={manualOrderId}
                onChange={(e) => setManualOrderId(e.target.value)}
              />
              <button type="submit" className="btn-outline" style={{ padding: '8px 12px', fontSize: '12.5px', whiteSpace: 'nowrap' }}>
                + Lập HĐ từ đơn đã Paid
              </button>
            </form>
          </div>

          {/* Contracts Table */}
          <div className="admin-card" style={{ overflowX: 'auto' }}>
            {loading ? (
              <div className="admin-loading">Đang tải danh sách hợp đồng...</div>
            ) : contracts.length === 0 ? (
              <div style={{ padding: '40px', textAlign: 'center', color: '#666' }}>
                {stats.total > 0
                  ? 'Không tìm thấy hợp đồng nào phù hợp với từ khóa hoặc bộ lọc trạng thái hiện tại.'
                  : 'Chưa có hợp đồng điện tử nào. Hợp đồng sẽ tự động tạo ngay khi đơn hàng của khách hoàn tất thanh toán.'}
              </div>
            ) : (
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Mã Hợp Đồng</th>
                    <th>Mã Đơn Hàng</th>
                    <th>Khách Hàng</th>
                    <th>Giá Trị</th>
                    <th>Phiên Bản</th>
                    <th>Trạng Thái</th>
                    <th>Ngày Lập</th>
                    <th>Thao Tác</th>
                  </tr>
                </thead>
                <tbody>
                  {contracts.map((c) => {
                    const st = CONTRACT_STATUS_META[c.status] || { label: c.status, bg: '#eee', color: '#333' };
                    return (
                      <tr key={c.id}>
                        <td><strong>{c.contractCode}</strong></td>
                        <td>{c.orderId}</td>
                        <td>
                          <div>{c.customerName}</div>
                          <div style={{ fontSize: '11.5px', color: '#777' }}>{c.customerEmail}</div>
                        </td>
                        <td><strong>{formatVnd(c.snapshot?.order?.totalAmount || 0)}</strong></td>
                        <td>v{c.currentVersion} (Mẫu v{c.templateVersion})</td>
                        <td>
                          <span style={{ padding: '4px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: st.bg, color: st.color, whiteSpace: 'nowrap' }}>
                            {st.label}
                          </span>
                        </td>
                        <td>{new Date(c.createdAt).toLocaleDateString('vi-VN')}</td>
                        <td>
                          <button type="button" className="btn-icon" onClick={() => setSelected(c)}>
                            {c.status === 'PendingAdmin' ? 'Ký ngay' : 'Chi tiết'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </>
      ) : (
        /* TEMPLATES TAB */
        <div style={{ display: 'grid', gap: '18px' }}>
          <div className="admin-card" style={{ padding: '18px' }}>
            <h3 style={{ margin: '0 0 12px', fontSize: '16px' }}>Danh sách phiên bản mẫu hợp đồng (Bất biến)</h3>
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Mã Mẫu</th>
                  <th>Phiên Bản</th>
                  <th>Tiêu Đề</th>
                  <th>Số Điều Khoản</th>
                  <th>Trạng Thái</th>
                  <th>Thao Tác</th>
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => (
                  <tr key={t.id}>
                    <td><code>{t.code}</code></td>
                    <td><strong>v{t.version}</strong></td>
                    <td>{t.title}</td>
                    <td>{(t.clauses || []).length} điều</td>
                    <td>
                      <span className={`status ${t.isActive ? 'active' : 'inactive'}`}>
                        {t.isActive ? 'Đang áp dụng' : 'Ngừng dùng'}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-outline"
                        style={{ padding: '5px 12px', fontSize: '12px' }}
                        onClick={() => handleToggleTemplate(t.id)}
                      >
                        {t.isActive ? 'Tạm ngừng' : 'Kích hoạt'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="admin-card" style={{ padding: '20px' }}>
            <h3 style={{ margin: '0 0 6px', fontSize: '16px' }}>Tạo phiên bản mẫu điều khoản mới (v{(templates[0]?.version || 0) + 1})</h3>
            <p style={{ fontSize: '12.5px', color: '#666', marginBottom: '14px' }}>
              Mọi cập nhật đều tạo ra một phiên bản mới độc lập — các hợp đồng đã lập trước đó vẫn giữ nguyên nội dung phiên bản cũ.
            </p>
            <form onSubmit={handleSaveTemplateVersion} style={{ display: 'grid', gap: '12px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Tên công ty Bên Bán</label>
                  <input className="form-control" placeholder="Tên công ty Bên Bán" value={tplSeller.companyName} onChange={(e) => setTplSeller({ ...tplSeller, companyName: e.target.value })} required />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Người đại diện</label>
                  <input className="form-control" placeholder="Người đại diện" value={tplSeller.representative} onChange={(e) => setTplSeller({ ...tplSeller, representative: e.target.value })} required />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Số điện thoại cửa hàng</label>
                  <input className="form-control" placeholder="Số điện thoại cửa hàng" value={tplSeller.phone} onChange={(e) => setTplSeller({ ...tplSeller, phone: e.target.value })} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Email cửa hàng</label>
                  <input className="form-control" placeholder="Email cửa hàng" value={tplSeller.email} onChange={(e) => setTplSeller({ ...tplSeller, email: e.target.value })} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Địa chỉ trụ sở</label>
                  <input className="form-control" placeholder="Địa chỉ trụ sở" value={tplSeller.address} onChange={(e) => setTplSeller({ ...tplSeller, address: e.target.value })} />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Mã số thuế</label>
                  <input className="form-control" placeholder="Mã số thuế" value={tplSeller.taxCode} onChange={(e) => setTplSeller({ ...tplSeller, taxCode: e.target.value })} />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Tiêu đề mẫu hợp đồng *</label>
                <input className="form-control" placeholder="Tiêu đề mẫu hợp đồng *" value={tplTitle} onChange={(e) => setTplTitle(e.target.value)} required />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Lời mở đầu / Căn cứ pháp lý</label>
                <textarea className="form-control" rows={2} placeholder="Lời mở đầu / Căn cứ pháp lý" value={tplPreamble} onChange={(e) => setTplPreamble(e.target.value)} />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 600, marginBottom: '4px', color: '#555' }}>Tóm tắt chính sách bảo hành</label>
                <textarea className="form-control" rows={2} placeholder="Tóm tắt chính sách bảo hành" value={tplWarranty} onChange={(e) => setTplWarranty(e.target.value)} />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <strong style={{ fontSize: '13.5px' }}>Các điều khoản ({tplClauses.length})</strong>
                  <button
                    type="button"
                    className="btn-outline"
                    style={{ padding: '5px 12px', fontSize: '12px' }}
                    onClick={() =>
                      setTplClauses([
                        ...tplClauses,
                        { code: `DIEU_${tplClauses.length + 1}`, title: `Điều ${tplClauses.length + 1}. `, body: '' },
                      ])
                    }
                  >
                    + Thêm điều khoản
                  </button>
                </div>
                {tplClauses.map((cl, idx) => (
                  <div key={idx} style={{ border: '1px solid #ece3d5', borderRadius: '6px', padding: '10px', marginBottom: '8px', display: 'grid', gap: '6px' }}>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <input
                        className="form-control"
                        value={cl.title}
                        onChange={(e) => {
                          const next = [...tplClauses];
                          next[idx] = { ...next[idx], title: e.target.value };
                          setTplClauses(next);
                        }}
                        placeholder="Tiêu đề điều khoản"
                        required
                      />
                      {tplClauses.length > 1 && (
                        <button
                          type="button"
                          className="btn-icon delete"
                          onClick={() => setTplClauses(tplClauses.filter((_, i) => i !== idx))}
                        >
                          Xóa
                        </button>
                      )}
                    </div>
                    <textarea
                      className="form-control"
                      rows={2}
                      value={cl.body}
                      onChange={(e) => {
                        const next = [...tplClauses];
                        next[idx] = { ...next[idx], body: e.target.value };
                        setTplClauses(next);
                      }}
                      placeholder="Nội dung điều khoản..."
                      required
                    />
                  </div>
                ))}
              </div>

              <div>
                <button type="submit" className="btn-primary" disabled={savingTpl} style={{ padding: '10px 20px' }}>
                  {savingTpl ? 'Đang lưu...' : `Lưu thành phiên bản mới v${(templates[0]?.version || 0) + 1}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {selected && (
        <ContractDetailModal
          contract={selected}
          mode="admin"
          onClose={() => setSelected(null)}
          onUpdated={(updated) => {
            setSelected(updated);
            setContracts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
            fetchContracts();
          }}
        />
      )}
    </div>
  );
};

export default ContractManagement;
