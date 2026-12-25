import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../store/AuthContext';
import { useVouchers } from '../store/VoucherContext';
import { useMessaging } from '../store/MessagingContext';
import api from '../services/api';
import { useNotification } from '../store/NotificationContext';
import './VoucherPopup.css';

interface Promotion {
  id: number;
  name: string;
  code: string;
  discount: number;
  endDate: string | null;
  usageLimit: number | null;
  usedCount: number;
  description: string | null;
  imageUrl: string | null;
  minOrderAmount: number | null;
  isActive?: boolean;
  isClaimed?: boolean;
  isUsed?: boolean;
}

interface VoucherPopupProps {
  isOpen: boolean;
  onClose: () => void;
}

const VoucherPopup: React.FC<VoucherPopupProps> = ({ isOpen, onClose }) => {
  const { user, openAuth, isAuthenticated } = useAuth();
  const { voucherTab, highlightPromotionId } = useVouchers();
  const { voucherVersion, notifyVoucherChanged } = useMessaging();
  const { showNotification } = useNotification();

  const [activeTab, setActiveTab] = useState<'available' | 'mine'>('available');
  const [promotions, setPromotions] = useState<Promotion[]>([]);
  const [myVouchers, setMyVouchers] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const busyLockRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    if (isOpen) {
      setActiveTab(voucherTab === 'mine' && isAuthenticated ? 'mine' : 'available');
    }
  }, [isOpen, voucherTab, isAuthenticated]);

  // Đóng bằng phím ESC + quản lý khóa cuộn
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const fetchAvailable = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/promotions/available', {
        withCredentials: isAuthenticated,
      });
      const list: Promotion[] = Array.isArray(res.data) ? res.data : [];
      setPromotions(
        isAuthenticated
          ? list
          : list.map((p) => ({ ...p, isClaimed: false, isUsed: false }))
      );
    } catch (error) {
      console.error('Error fetching vouchers:', error);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  const fetchMyVouchers = useCallback(async () => {
    if (!isAuthenticated) {
      setMyVouchers([]);
      return;
    }
    setLoading(true);
    try {
      const res = await api.get('/promotions/my-vouchers');
      setMyVouchers(res.data || []);
    } catch (error) {
      console.error('Error fetching my vouchers:', error);
    } finally {
      setLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) {
      setMyVouchers([]);
      setPromotions((prev) => prev.map((p) => ({ ...p, isClaimed: false, isUsed: false })));
    }
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isOpen) return;
    if (activeTab === 'available') {
      fetchAvailable();
    } else if (isAuthenticated) {
      fetchMyVouchers();
    }
  }, [isOpen, activeTab, isAuthenticated, user?.id, voucherVersion, fetchAvailable, fetchMyVouchers]);

  const handleClaim = async (id: number) => {
    if (!user) {
      onClose();
      openAuth('login');
      return;
    }
    if (busyLockRef.current.has(id)) return;
    busyLockRef.current.add(id);
    setBusyId(id);
    try {
      await api.post(`/promotions/save/${id}`);
      await Promise.all([fetchAvailable(), fetchMyVouchers()]);
      notifyVoucherChanged();
      showNotification('Đã lưu ưu đãi vào mục Ưu đãi của tôi!', 'success');
    } catch (error: any) {
      showNotification(error.response?.data?.message || 'Có lỗi xảy ra khi lưu mã', 'error');
    } finally {
      busyLockRef.current.delete(id);
      setBusyId(null);
    }
  };

  const handleUnsave = async (promotionId: number) => {
    if (!user) return;
    if (busyLockRef.current.has(promotionId)) return;
    busyLockRef.current.add(promotionId);
    setBusyId(promotionId);
    try {
      await api.delete(`/promotions/save/${promotionId}`);
      await Promise.all([fetchAvailable(), fetchMyVouchers()]);
      notifyVoucherChanged();
      showNotification('Đã bỏ lưu mã ưu đãi.', 'info');
    } catch (error: any) {
      showNotification(error.response?.data?.message || 'Không thể bỏ lưu mã ưu đãi', 'error');
    } finally {
      busyLockRef.current.delete(promotionId);
      setBusyId(null);
    }
  };

  const formatDate = (dateString: string | null) => {
    if (!dateString) return 'Vô hạn';
    return new Date(dateString).toLocaleDateString('vi-VN');
  };

  if (!isOpen) return null;

  const bgImage = 'https://images.unsplash.com/photo-1515562141207-7a88fb7ce338?w=1600&q=80';

  return (
    <div className="voucher-hub-overlay" onClick={onClose}>
      <div className="voucher-hub-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <button type="button" className="voucher-hub-close" onClick={onClose} aria-label="Đóng">
          &times;
        </button>

        <div className="voucher-hub-banner" style={{ backgroundImage: `url(${bgImage})` }}>
          <div className="voucher-hub-banner-content">
            <h2>Hệ Thống Ưu Đãi</h2>
            <p>Trải nghiệm trang sức tinh hoa cùng Velmora</p>
          </div>
        </div>

        <div className="voucher-hub-tabs">
          <button
            type="button"
            className={`voucher-tab ${activeTab === 'available' ? 'active' : ''}`}
            onClick={() => setActiveTab('available')}
          >
            Nhận Ưu Đãi
          </button>
          <button
            type="button"
            className={`voucher-tab ${activeTab === 'mine' ? 'active' : ''}`}
            onClick={() => {
              if (!isAuthenticated) {
                onClose();
                openAuth('login');
              } else {
                setActiveTab('mine');
              }
            }}
          >
            Ưu Đãi Của Tôi
          </button>
        </div>

        <div className="voucher-hub-list-container">
          {loading ? (
            <div className="voucher-hub-loading">Đang tải...</div>
          ) : activeTab === 'available' ? (
            promotions.length === 0 ? (
              <div className="voucher-hub-empty">Hiện không có ưu đãi nào khả dụng</div>
            ) : (
              <div className="voucher-hub-list">
                {promotions.map((promo) => {
                  const isExpired = Boolean(promo.endDate && new Date(promo.endDate) < new Date());
                  const isOut = Boolean(promo.usageLimit && promo.usedCount >= promo.usageLimit);
                  const isHighlighted = highlightPromotionId === promo.id;
                  const isBusy = busyId === promo.id;

                  return (
                    <div
                      key={promo.id}
                      className={`voucher-card ${isExpired || isOut ? 'disabled' : ''}`}
                      style={isHighlighted ? { border: '2px solid #c9a96e', background: '#fdfaf4' } : undefined}
                    >
                      <div className="voucher-card-left">
                        <div className="voucher-discount">
                          <span className="voucher-num">{promo.discount}</span>
                          <span className="voucher-percent">%</span>
                        </div>
                        <div className="voucher-tag">SAVE</div>
                      </div>

                      <div className="voucher-card-right">
                        <h4 className="voucher-card-title">{promo.name}</h4>
                        <div className="voucher-card-info">
                          <p className="voucher-expiry">Mã: <strong>{promo.code}</strong> · HSD: {formatDate(promo.endDate)}</p>
                          {promo.minOrderAmount ? (
                            <p className="voucher-min">Đơn từ: {promo.minOrderAmount.toLocaleString('vi-VN')}₫</p>
                          ) : null}
                        </div>

                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                          {isAuthenticated && promo.isClaimed ? (
                            <>
                              <span
                                style={{
                                  fontSize: '12px',
                                  fontWeight: 600,
                                  color: promo.isUsed ? '#888' : '#1e8449',
                                }}
                              >
                                {promo.isUsed ? 'Đã sử dụng' : '✓ Đã lưu'}
                              </span>
                              {!promo.isUsed && (
                                <button
                                  type="button"
                                  className="voucher-claim-btn"
                                  style={{ background: '#fff', color: '#c0392b', border: '1px solid #e6b0aa' }}
                                  disabled={isBusy}
                                  onClick={() => handleUnsave(promo.id)}
                                >
                                  {isBusy ? 'Đang xử lý...' : 'Bỏ lưu'}
                                </button>
                              )}
                            </>
                          ) : (
                            <button
                              type="button"
                              className="voucher-claim-btn"
                              disabled={isExpired || isOut || isBusy}
                              onClick={() => handleClaim(promo.id)}
                            >
                              {isBusy
                                ? 'Đang lưu...'
                                : isExpired
                                ? 'Hết hạn'
                                : isOut
                                ? 'Hết lượt'
                                : 'Lưu Ngay'}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : myVouchers.length === 0 ? (
            <div className="voucher-hub-empty">Bạn chưa lưu mã nào</div>
          ) : (
            <div className="voucher-hub-list">
              {myVouchers.map((uv) => {
                const promo = uv.promotion;
                const isExpired = Boolean(uv.isExpired ?? (promo.endDate && new Date(promo.endDate) < new Date()));
                const isDisabled = Boolean(uv.isDisabled ?? promo.isActive === false);
                const isUsed = Boolean(uv.isUsed);
                const isHighlighted = highlightPromotionId === promo.id;
                const isBusy = busyId === promo.id;

                return (
                  <div
                    key={uv.id}
                    className={`voucher-card ${isUsed || isExpired || isDisabled ? 'disabled' : ''}`}
                    style={isHighlighted ? { border: '2px solid #c9a96e', background: '#fdfaf4' } : undefined}
                  >
                    <div className="voucher-card-left" style={{ background: isUsed || isDisabled ? '#999' : '#1a1a1a' }}>
                      <div className="voucher-discount">
                        <span className="voucher-num">{promo.discount}</span>
                        <span className="voucher-percent">%</span>
                      </div>
                      <div className="voucher-tag">{isUsed ? 'ĐÃ DÙNG' : isDisabled ? 'VÔ HIỆU' : 'CỦA TÔI'}</div>
                    </div>

                    <div className="voucher-card-right">
                      <h4 className="voucher-card-title">{promo.name}</h4>
                      <div className="voucher-card-info">
                        <p className="voucher-expiry">HSD: {formatDate(promo.endDate)}</p>
                        <p className="voucher-code-display">
                          Mã: <strong>{promo.code}</strong>
                        </p>
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div className={`voucher-status-tag ${isUsed ? 'used' : isExpired || isDisabled ? 'expired' : 'valid'}`}>
                          {isUsed
                            ? 'Đã sử dụng'
                            : isDisabled
                            ? 'Đã vô hiệu hóa'
                            : isExpired
                            ? 'Đã hết hạn'
                            : 'Sẵn sàng dùng'}
                        </div>

                        {!isUsed && (
                          <button
                            type="button"
                            className="voucher-claim-btn"
                            style={{ background: '#fff', color: '#c0392b', border: '1px solid #e6b0aa', padding: '5px 10px', fontSize: '12px' }}
                            disabled={isBusy}
                            onClick={() => handleUnsave(promo.id)}
                          >
                            {isBusy ? 'Đang xử lý...' : 'Bỏ lưu'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="voucher-hub-footer">
          <p>Trạng thái ưu đãi được đồng bộ trực tiếp với mục Thông báo và Giỏ hàng khi thanh toán</p>
        </div>
      </div>
    </div>
  );
};

export default VoucherPopup;
