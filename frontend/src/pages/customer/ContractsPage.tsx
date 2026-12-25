import React, { useEffect, useState, useCallback } from 'react';
import { useLocation, Link } from 'react-router-dom';
import api from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import ContractDetailModal, { ContractRecord, CONTRACT_STATUS_META } from '../../Components/contract/ContractDetailModal';

const formatVnd = (n: number) => `${Math.round(Number(n || 0)).toLocaleString('vi-VN')}₫`;

const ContractsPage: React.FC = () => {
  const { isAuthenticated, user, openAuth } = useAuth();
  const location = useLocation();
  const [contracts, setContracts] = useState<ContractRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<string>('all');
  const [selected, setSelected] = useState<ContractRecord | null>(null);

  const fetchMyContracts = useCallback(async () => {
    if (!isAuthenticated) {
      setContracts([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get('/contracts/my-contracts');
      const list: ContractRecord[] = Array.isArray(res.data) ? res.data : [];
      setContracts(list);

      const params = new URLSearchParams(location.search);
      const code = params.get('code');
      const orderId = params.get('orderId');
      if (code) {
        const found = list.find((c) => c.contractCode === code || c.id === code);
        if (found) setSelected(found);
      } else if (orderId) {
        const found = list.find((c) => c.orderId === orderId);
        if (found) setSelected(found);
      }
    } catch (err) {
      console.error('Error loading contracts:', err);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated, location.search]);

  useEffect(() => {
    fetchMyContracts();
  }, [fetchMyContracts, user?.id]);

  if (!isAuthenticated) {
    return (
      <div className="page-content" style={{ minHeight: '60vh', textAlign: 'center', padding: '100px 20px' }}>
        <h2>Vui lòng đăng nhập</h2>
        <p style={{ marginTop: '14px', color: 'var(--color-muted)' }}>
          Bạn cần đăng nhập tài khoản để xem, xác nhận và tải xuống Hợp đồng điện tử của mình.
        </p>
        <button className="btn-primary" style={{ marginTop: '22px' }} onClick={() => openAuth('login')}>
          Đăng Nhập Ngay
        </button>
      </div>
    );
  }

  const filtered = contracts.filter((c) => (filter === 'all' ? true : c.status === filter));

  return (
    <div className="page-content" style={{ padding: '40px 0 80px', minHeight: '65vh' }}>
      <div className="wrapper" style={{ maxWidth: '1040px', margin: '0 auto', padding: '0 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '12px', marginBottom: '24px' }}>
          <div>
            <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: '30px', margin: 0 }}>Hợp Đồng Điện Tử Của Tôi</h1>
            <p style={{ color: 'var(--color-muted)', fontSize: '14px', marginTop: '6px' }}>
              Hợp đồng mua bán trang sức được tự động lập sau khi đơn hàng thanh toán thành công, có xác nhận OTP và niêm phong SHA-256.
            </p>
          </div>
          <Link to="/orders" className="btn-outline" style={{ fontSize: '13px', padding: '8px 16px' }}>
            ← Về Đơn hàng của tôi
          </Link>
        </div>

        {/* Filter pills */}
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '22px' }}>
          {[
            { key: 'all', label: `Tất cả (${contracts.length})` },
            { key: 'PendingCustomer', label: `Chờ tôi xác nhận (${contracts.filter((c) => c.status === 'PendingCustomer').length})` },
            { key: 'PendingAdmin', label: `Chờ VELMORA ký (${contracts.filter((c) => c.status === 'PendingAdmin').length})` },
            { key: 'Signed', label: `Đã hoàn tất (${contracts.filter((c) => c.status === 'Signed').length})` },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setFilter(tab.key)}
              style={{
                padding: '7px 14px',
                borderRadius: '999px',
                border: filter === tab.key ? '1px solid #1c1b19' : '1px solid #e0d8cc',
                background: filter === tab.key ? '#1c1b19' : '#fff',
                color: filter === tab.key ? '#fff' : '#444',
                fontSize: '13px',
                cursor: 'pointer',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div style={{ padding: '48px', textAlign: 'center', color: '#666' }}>Đang tải danh sách hợp đồng...</div>
        ) : filtered.length === 0 ? (
          <div style={{ padding: '56px 24px', textAlign: 'center', background: '#faf7f2', border: '1px solid #ece3d5', borderRadius: '8px' }}>
            <p style={{ color: '#666', marginBottom: '12px' }}>
              Chưa có hợp đồng điện tử nào trong mục này.
            </p>
            <p style={{ fontSize: '13px', color: '#888' }}>
              Hợp đồng sẽ tự động được khởi tạo ngay sau khi đơn hàng của bạn hoàn tất thanh toán.
            </p>
          </div>
        ) : (
          <div style={{ display: 'grid', gap: '16px' }}>
            {filtered.map((c) => {
              const st = CONTRACT_STATUS_META[c.status] || { label: c.status, bg: '#eee', color: '#333' };
              return (
                <div
                  key={c.id}
                  style={{
                    border: '1px solid #e4dacb',
                    borderRadius: '8px',
                    padding: '18px 20px',
                    background: '#fff',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '14px',
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '16px' }}>{c.contractCode}</strong>
                      <span style={{ fontSize: '12px', color: '#777' }}>v{c.currentVersion}</span>
                      <span style={{ padding: '3px 10px', borderRadius: '999px', fontSize: '12px', fontWeight: 600, background: st.bg, color: st.color }}>
                        {st.label}
                      </span>
                    </div>
                    <div style={{ fontSize: '13px', color: '#555', marginTop: '6px' }}>
                      Đơn hàng: <strong>{c.orderId}</strong> • Giá trị: <strong>{formatVnd(c.snapshot?.order?.totalAmount || 0)}</strong> • Ngày lập: {new Date(c.createdAt).toLocaleDateString('vi-VN')}
                    </div>
                    <div style={{ fontSize: '12px', color: '#777', marginTop: '4px' }}>
                      Sản phẩm: {(c.snapshot?.items || []).map((i) => `${i.name} (x${i.quantity})`).join(', ')}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className={c.status === 'PendingCustomer' ? 'btn-primary' : 'btn-outline'}
                      style={{ padding: '8px 16px', fontSize: '13px' }}
                      onClick={() => setSelected(c)}
                    >
                      {c.status === 'PendingCustomer' ? 'Xem & Ký OTP ngay' : 'Xem chi tiết & PDF'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {selected && (
        <ContractDetailModal
          contract={selected}
          mode="customer"
          onClose={() => setSelected(null)}
          onUpdated={(updated) => {
            setSelected(updated);
            setContracts((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
          }}
        />
      )}
    </div>
  );
};

export default ContractsPage;
