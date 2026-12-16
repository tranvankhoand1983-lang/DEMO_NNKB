import React, { useState, useEffect, useCallback } from 'react';
import api from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { useNotification } from '../../store/NotificationContext';
import { setPostLoginRedirect } from '../../store/MessagingContext';
import './ProductReviewsSection.css';

export interface ReviewStats {
  averageRating: number;
  totalReviews: number;
  counts: { 5: number; 4: number; 3: number; 2: number; 1: number };
}

interface ReviewItem {
  id: number;
  productId: number;
  userId: string;
  userName: string;
  userAvatar?: string | null;
  orderId?: string | null;
  variantSize?: string | null;
  rating: number;
  comment: string;
  images: string[];
  isVerifiedPurchase: boolean;
  createdAt: string;
  updatedAt?: string;
}

interface EligibilityInfo {
  canReview: boolean;
  completedOrderCount: number;
  eligibleOrders: { orderId: string; size: string; purchasedAt: string }[];
  reason: string;
}

const STAR_LABELS: Record<number, string> = {
  1: 'Rất không hài lòng',
  2: 'Không hài lòng',
  3: 'Bình thường',
  4: 'Hài lòng',
  5: 'Rất hài lòng'
};

interface Props {
  productId: number;
  onStatsChange?: (stats: ReviewStats) => void;
}

const ProductReviewsSection: React.FC<Props> = ({ productId, onStatsChange }) => {
  const { user, isAuthenticated, openAuth } = useAuth();
  const { showNotification } = useNotification();

  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [stats, setStats] = useState<ReviewStats>({
    averageRating: 0,
    totalReviews: 0,
    counts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
  });
  const [selectedStar, setSelectedStar] = useState<number | null>(null);
  const [sortOrder, setSortOrder] = useState<'newest' | 'oldest'>('newest');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);

  const [eligibility, setEligibility] = useState<EligibilityInfo | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [rating, setRating] = useState<number>(5);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [comment, setComment] = useState<string>('');
  const [images, setImages] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  // Edit inline state
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editRating, setEditRating] = useState<number>(5);
  const [editComment, setEditComment] = useState<string>('');

  // Lightbox image preview
  const [lightboxImg, setLightboxImg] = useState<string | null>(null);

  const fetchReviews = useCallback(async () => {
    try {
      setLoading(true);
      const params = new URLSearchParams();
      if (selectedStar) params.set('rating', String(selectedStar));
      params.set('sort', sortOrder);
      params.set('page', String(page));
      params.set('limit', '6');

      const res = await api.get(`/reviews/product/${productId}?${params.toString()}`);
      setReviews(res.data.reviews || []);
      const nextStats: ReviewStats = res.data.stats || {
        averageRating: 0,
        totalReviews: 0,
        counts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
      };
      setStats(nextStats);
      setTotalPages(res.data.pagination?.totalPages || 1);
      onStatsChange?.(nextStats);
    } catch (err) {
      console.error('Lỗi tải đánh giá sản phẩm:', err);
    } finally {
      setLoading(false);
    }
  }, [productId, selectedStar, sortOrder, page, onStatsChange]);

  const fetchEligibility = useCallback(async () => {
    if (!isAuthenticated) {
      setEligibility(null);
      return;
    }
    try {
      const res = await api.get(`/reviews/eligibility/${productId}`);
      setEligibility(res.data);
      if (res.data?.eligibleOrders?.length > 0) {
        setSelectedOrderId(res.data.eligibleOrders[0].orderId);
      } else {
        setSelectedOrderId('');
      }
    } catch {
      setEligibility(null);
    }
  }, [isAuthenticated, productId]);

  useEffect(() => {
    setPage(1);
    setSelectedStar(null);
  }, [productId]);

  useEffect(() => {
    fetchReviews();
  }, [fetchReviews]);

  useEffect(() => {
    fetchEligibility();
  }, [fetchEligibility]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, 5 - images.length);
    const picked = Array.from(files).slice(0, remaining);

    picked.forEach((file) => {
      if (!file.type.startsWith('image/')) {
        showNotification('Chỉ chấp nhận tệp hình ảnh (JPG, PNG, WEBP).', 'warning');
        return;
      }
      if (file.size > 1.5 * 1024 * 1024) {
        showNotification('Mỗi ảnh đánh giá không được vượt quá 1.5MB.', 'warning');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          setImages((prev) => (prev.length < 5 ? [...prev, reader.result as string] : prev));
        }
      };
      reader.readAsDataURL(file);
    });
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const trimmed = comment.trim();
    if (!trimmed) {
      setFormError('Vui lòng nhập nội dung nhận xét về sản phẩm.');
      return;
    }
    if (trimmed.length < 5) {
      setFormError('Nội dung đánh giá cần tối thiểu 5 ký tự.');
      return;
    }
    if (trimmed.length > 1000) {
      setFormError('Nội dung đánh giá không được vượt quá 1000 ký tự.');
      return;
    }

    setSubmitting(true);
    try {
      await api.post('/reviews', {
        productId,
        orderId: selectedOrderId || undefined,
        rating,
        comment: trimmed,
        images
      });
      setComment('');
      setImages([]);
      setRating(5);
      setSelectedStar(null);
      setPage(1);
      showNotification('Cảm ơn bạn đã gửi đánh giá sản phẩm!', 'success');
      await Promise.all([fetchReviews(), fetchEligibility()]);
    } catch (err: any) {
      const msg = err.response?.data?.message || 'Không thể gửi đánh giá. Vui lòng thử lại.';
      setFormError(msg);
      showNotification(msg, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (reviewId: number) => {
    const trimmed = editComment.trim();
    if (trimmed.length < 5 || trimmed.length > 1000) {
      showNotification('Nội dung đánh giá cần từ 5 đến 1000 ký tự.', 'warning');
      return;
    }
    try {
      await api.put(`/reviews/${reviewId}`, { rating: editRating, comment: trimmed });
      setEditingId(null);
      showNotification('Đã cập nhật đánh giá.', 'success');
      await fetchReviews();
    } catch (err: any) {
      showNotification(err.response?.data?.message || 'Không thể cập nhật đánh giá.', 'error');
    }
  };

  const handleDelete = async (reviewId: number) => {
    if (!window.confirm('Bạn có chắc chắn muốn xóa đánh giá này không?')) return;
    try {
      await api.delete(`/reviews/${reviewId}`);
      showNotification('Đã xóa đánh giá.', 'success');
      await Promise.all([fetchReviews(), fetchEligibility()]);
    } catch (err: any) {
      showNotification(err.response?.data?.message || 'Không thể xóa đánh giá.', 'error');
    }
  };

  const activeStarDisplay = hoverRating || rating;

  return (
    <div className="pr-section" id="product-reviews-section">
      {/* Thống kê điểm trung bình & Phân bổ sao (chỉ riêng sản phẩm này) */}
      <div className="pr-summary-card">
        <div className="pr-summary-score">
          <div className="pr-summary-score__num">
            {stats.totalReviews > 0 ? stats.averageRating.toFixed(1) : '0.0'}
            <span> / 5</span>
          </div>
          <div className="pr-summary-score__stars">
            {[1, 2, 3, 4, 5].map((s) => (
              <span key={s} className={s <= Math.round(stats.averageRating) ? 'star-filled' : 'star-empty'}>★</span>
            ))}
          </div>
          <div className="pr-summary-score__count">{stats.totalReviews} lượt đánh giá</div>
        </div>

        <div className="pr-summary-bars">
          {([5, 4, 3, 2, 1] as const).map((star) => {
            const count = stats.counts[star] || 0;
            const pct = stats.totalReviews > 0 ? Math.round((count / stats.totalReviews) * 100) : 0;
            return (
              <button
                key={star}
                type="button"
                className={`pr-bar-row ${selectedStar === star ? 'active' : ''}`}
                onClick={() => {
                  setSelectedStar(selectedStar === star ? null : star);
                  setPage(1);
                }}
              >
                <span className="pr-bar-row__label">{star} ★</span>
                <div className="pr-bar-row__track">
                  <div className="pr-bar-row__fill" style={{ width: `${pct}%` }} />
                </div>
                <span className="pr-bar-row__count">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bộ lọc đánh giá kiểu Shopee + Sắp xếp */}
      <div className="pr-filters-bar">
        <div className="pr-filter-pills">
          <button
            type="button"
            className={`pr-pill ${selectedStar === null ? 'active' : ''}`}
            onClick={() => { setSelectedStar(null); setPage(1); }}
          >
            Tất cả ({stats.totalReviews})
          </button>
          {([5, 4, 3, 2, 1] as const).map((star) => (
            <button
              key={star}
              type="button"
              className={`pr-pill ${selectedStar === star ? 'active' : ''}`}
              onClick={() => { setSelectedStar(star); setPage(1); }}
            >
              {star} Sao ({stats.counts[star] || 0})
            </button>
          ))}
        </div>

        <select
          className="pr-sort-select"
          value={sortOrder}
          onChange={(e) => { setSortOrder(e.target.value as 'newest' | 'oldest'); setPage(1); }}
          aria-label="Sắp xếp đánh giá"
        >
          <option value="newest">Mới nhất</option>
          <option value="oldest">Cũ nhất</option>
        </select>
      </div>

      {/* Khu vực viết đánh giá */}
      <div className="pr-write-box">
        {!isAuthenticated ? (
          <div className="pr-notice">
            <p>Vui lòng đăng nhập để đánh giá sản phẩm sau khi mua hàng.</p>
            <button
              type="button"
              className="btn-primary"
              onClick={() => {
                setPostLoginRedirect(`/products/${productId}`);
                openAuth('login');
              }}
            >
              Đăng nhập để đánh giá
            </button>
          </div>
        ) : eligibility && !eligibility.canReview ? (
          <div className="pr-notice pr-notice--muted">
            <p>{eligibility.reason}</p>
          </div>
        ) : eligibility && eligibility.canReview ? (
          <form onSubmit={handleSubmit} className="pr-form">
            <h4 className="pr-form__title">Viết đánh giá của bạn (Đã xác minh mua hàng)</h4>

            {eligibility.eligibleOrders.length > 1 && (
              <div className="pr-form__row">
                <label>Chọn đơn hàng đã nhận:</label>
                <select
                  className="form-control"
                  value={selectedOrderId}
                  onChange={(e) => setSelectedOrderId(e.target.value)}
                  style={{ maxWidth: 320 }}
                >
                  {eligibility.eligibleOrders.map((o) => (
                    <option key={o.orderId} value={o.orderId}>
                      {o.orderId}{o.size ? ` (Size: ${o.size})` : ''} — {new Date(o.purchasedAt).toLocaleDateString('vi-VN')}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="pr-form__stars-row">
              <span>Chất lượng sản phẩm:</span>
              <div className="pr-star-picker" onMouseLeave={() => setHoverRating(0)}>
                {[1, 2, 3, 4, 5].map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`pr-star-btn ${s <= activeStarDisplay ? 'active' : ''}`}
                    onMouseEnter={() => setHoverRating(s)}
                    onClick={() => setRating(s)}
                    aria-label={`${s} sao`}
                  >
                    ★
                  </button>
                ))}
              </div>
              <span className="pr-star-label">{STAR_LABELS[activeStarDisplay]}</span>
            </div>

            <div className="pr-form__row">
              <textarea
                className="form-control pr-textarea"
                rows={4}
                maxLength={1000}
                placeholder="Chia sẻ trải nghiệm thực tế của bạn về thiết kế, chất liệu, độ hoàn thiện và dịch vụ giao hàng (tối thiểu 5 ký tự)..."
                value={comment}
                onChange={(e) => { setComment(e.target.value); setFormError(''); }}
                required
              />
              <div className="pr-char-count">{comment.trim().length} / 1000 ký tự</div>
            </div>

            <div className="pr-form__media">
              <label className="pr-upload-btn">
                + Thêm hình ảnh ({images.length}/5)
                <input type="file" accept="image/*" multiple onChange={handleImageUpload} hidden disabled={images.length >= 5} />
              </label>
              {images.length > 0 && (
                <div className="pr-preview-list">
                  {images.map((src, idx) => (
                    <div key={idx} className="pr-preview-item">
                      <img src={src} alt={`Preview ${idx + 1}`} />
                      <button
                        type="button"
                        className="pr-preview-remove"
                        onClick={() => setImages((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {formError && <p className="pr-error">{formError}</p>}

            <button type="submit" className="btn-primary" disabled={submitting}>
              {submitting ? 'Đang gửi...' : 'Gửi Đánh Giá'}
            </button>
          </form>
        ) : null}
      </div>

      {/* Danh sách đánh giá */}
      <div className="pr-list">
        {loading ? (
          <p className="pr-empty">Đang tải danh sách đánh giá...</p>
        ) : reviews.length === 0 ? (
          <p className="pr-empty">
            {selectedStar
              ? `Chưa có đánh giá ${selectedStar} sao nào cho sản phẩm này.`
              : 'Chưa có đánh giá nào cho sản phẩm này.'}
          </p>
        ) : (
          reviews.map((r) => {
            const isOwner = user && user.id === r.userId;
            const isAdmin = user?.role === 'admin';
            const isEditing = editingId === r.id;

            return (
              <div key={r.id} className="pr-item">
                <div className="pr-item__avatar">
                  {r.userAvatar ? (
                    <img src={r.userAvatar} alt={r.userName} />
                  ) : (
                    <span>{(r.userName || 'K').charAt(0).toUpperCase()}</span>
                  )}
                </div>

                <div className="pr-item__body">
                  <div className="pr-item__top">
                    <div className="pr-item__author">
                      <strong>{r.userName}</strong>
                      {r.isVerifiedPurchase && (
                        <span className="pr-verified-badge">✓ Đã mua hàng</span>
                      )}
                    </div>
                    <span className="pr-item__date">
                      {new Date(r.createdAt).toLocaleString('vi-VN', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </span>
                  </div>

                  {isEditing ? (
                    <div className="pr-edit-form">
                      <div className="pr-star-picker">
                        {[1, 2, 3, 4, 5].map((s) => (
                          <button
                            key={s}
                            type="button"
                            className={`pr-star-btn ${s <= editRating ? 'active' : ''}`}
                            onClick={() => setEditRating(s)}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                      <textarea
                        className="form-control"
                        rows={3}
                        maxLength={1000}
                        value={editComment}
                        onChange={(e) => setEditComment(e.target.value)}
                      />
                      <div className="pr-edit-actions">
                        <button type="button" className="btn-primary" onClick={() => handleSaveEdit(r.id)}>
                          Lưu
                        </button>
                        <button type="button" className="btn-outline" onClick={() => setEditingId(null)}>
                          Hủy
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="pr-item__stars">
                        {'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}
                        <span className="pr-item__star-text">{STAR_LABELS[r.rating]}</span>
                        {r.variantSize && <span className="pr-item__variant">Phân loại: {r.variantSize}</span>}
                      </div>
                      <p className="pr-item__comment">{r.comment}</p>
                      {r.images && r.images.length > 0 && (
                        <div className="pr-item__images">
                          {r.images.map((img, idx) => (
                            <img
                              key={idx}
                              src={img}
                              alt={`Ảnh đánh giá ${idx + 1}`}
                              onClick={() => setLightboxImg(img)}
                            />
                          ))}
                        </div>
                      )}
                      {(isOwner || isAdmin) && (
                        <div className="pr-item__actions">
                          {isOwner && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(r.id);
                                setEditRating(r.rating);
                                setEditComment(r.comment);
                              }}
                            >
                              Chỉnh sửa
                            </button>
                          )}
                          <button type="button" className="danger" onClick={() => handleDelete(r.id)}>
                            Xóa
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Phân trang */}
      {totalPages > 1 && (
        <div className="pr-pagination">
          <button
            type="button"
            className="btn-outline"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            ← Trước
          </button>
          <span>Trang {page} / {totalPages}</span>
          <button
            type="button"
            className="btn-outline"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Sau →
          </button>
        </div>
      )}

      {lightboxImg && (
        <div className="pr-lightbox" onClick={() => setLightboxImg(null)}>
          <img src={lightboxImg} alt="Xem ảnh đánh giá" />
        </div>
      )}
    </div>
  );
};

export default ProductReviewsSection;
