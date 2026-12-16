import React, { useState, useEffect } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { ChevronDown, MessageCircle } from 'lucide-react';
import api from '../../services/api';
import { Product } from '../../types';
import { useCart } from '../../store/CartContext';
import { useAuth } from '../../store/AuthContext';
import { useFavorites } from '../../store/FavoritesContext';
import { useNotification } from '../../store/NotificationContext';
import { setPostLoginRedirect } from '../../store/MessagingContext';

import ProductCard from '../../Components/product/ProductCard';
import SizeGuideDrawer from '../../Components/product/SizeGuideDrawer';
import ProductReviewsSection, { ReviewStats } from '../../Components/product/ProductReviewsSection';
import './ProductDetailPage.css';

const formatPrice = (n: number) => new Intl.NumberFormat('vi-VN').format(n) + '₫';

const MATERIAL_MAP: Record<string, string> = {
  gold: 'Vàng 10K', silver: 'Bạc S925', platinum: 'Bạch Kim', diamond: 'Kim Cương Lab',
};
const CATEGORY_MAP: Record<string, string> = {
  necklace: 'Dây Chuyền', ring: 'Nhẫn', bracelet: 'Lắc Tay', anklet: 'Lắc Chân', earring: 'Bông Tai',
};

const ProductDetailPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [product, setProduct] = useState<Product | null>(null);
  const [related, setRelated] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const { addToCart } = useCart();
  const { isFavorite, toggleFavorite } = useFavorites();
  const { showNotification } = useNotification();


  const [selectedImage, setSelectedImage] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  
  const [isSizeGuideOpen, setIsSizeGuideOpen] = useState(false);
  const [selectedSize, setSelectedSize] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'policy' | 'description' | 'faq' | 'reviews'>('description');
  const [expandedFaq, setExpandedFaq] = useState<number | null>(null);
  const [reviewStats, setReviewStats] = useState<ReviewStats>({
    averageRating: 0,
    totalReviews: 0,
    counts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 }
  });
  const { isAuthenticated, openAuth } = useAuth();
  const navigate = useNavigate();

  const productFaqs = [
    {
      id: 1,
      question: "Sản phẩm có bao gồm hộp đựng và chứng nhận không?",
      answer: "Tất cả sản phẩm tại Velmora đều đi kèm hộp đựng cao cấp, túi giấy và hóa đơn đảm bảo. Với trang sức kim cương, quý khách sẽ nhận được chứng chỉ kiểm định (GIA hoặc trong nước) đi kèm."
    },
    {
      id: 2,
      question: "Tôi có được kiểm tra hàng trước khi thanh toán không?",
      answer: "Quý khách hoàn toàn được quyền kiểm tra sản phẩm trước khi thanh toán. Tuy nhiên, vì tính chất trang sức cao cấp, quý khách vui lòng không đeo thử sản phẩm khi chưa thanh toán."
    },
    {
      id: 3,
      question: "Nếu không vừa size tôi có được đổi không?",
      answer: "Chúng tôi hỗ trợ đổi size miễn phí trong vòng 48h kể từ khi nhận hàng. Quý khách vui lòng giữ nguyên tem mác và hóa đơn mua hàng."
    }
  ];

  useEffect(() => {
    const fetchProduct = async () => {
      try {
        setIsLoading(true);
        const [prodRes, allRes] = await Promise.all([
          api.get(`/products/${id}`),
          api.get('/products')
        ]);
        setProduct(prodRes.data);
        
        // Filter related
        const all = allRes.data as Product[];
        setRelated(all.filter(p => p.category === prodRes.data.category && p.id !== prodRes.data.id).slice(0, 4));

        // Fetch real per-product review stats separately so it doesn't block product loading
        try {
          const revRes = await api.get(`/reviews/product/${id}?limit=1`);
          if (revRes.data?.stats) {
            setReviewStats(revRes.data.stats);
          } else {
            setReviewStats({ averageRating: 0, totalReviews: 0, counts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } });
          }
        } catch (revErr) {
          console.warn('Could not fetch reviews:', revErr);
          setReviewStats({ averageRating: 0, totalReviews: 0, counts: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 } });
        }
      } catch (err) {
        console.error('Error fetching product detail:', err);
      } finally {
        setIsLoading(false);
      }
    };
    if (id) fetchProduct();
  }, [id]);

  const selectedVariant = product?.variants?.find(v => v.size === selectedSize);

  if (isLoading) return <div className="page-content" style={{ textAlign: 'center', padding: '120px 0' }}>Đang tải...</div>;

  if (!product) {
    return (
      <div className="page-content" style={{ textAlign: 'center', padding: '120px 24px' }}>
        <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '32px' }}>Không tìm thấy sản phẩm</h2>
        <Link to="/products" className="btn-primary" style={{ marginTop: '24px', display: 'inline-flex' }}>
          Quay lại cửa hàng
        </Link>
      </div>
    );
  }

  const handleAddToCart = () => {
    if (product?.variants && product.variants.length > 0 && !selectedSize) {
      showNotification('Vui lòng chọn size trước khi thêm vào giỏ hàng', 'warning');
      return;
    }

    addToCart(product, quantity, selectedSize, selectedVariant);
    setAdded(true);
    setTimeout(() => setAdded(false), 2000);
  };

  const handleAskAboutProduct = () => {
    if (!isAuthenticated) {
      setPostLoginRedirect(`/products/${product.id}`);
      showNotification('Vui lòng đăng nhập để nhắn tin hỏi cửa hàng về sản phẩm này.', 'warning');
      openAuth('login');
      return;
    }
    const qs = new URLSearchParams();
    qs.set('productId', String(product.id));
    if (selectedSize) qs.set('size', selectedSize);
    navigate(`/messages?${qs.toString()}`);
  };

  const disc = (selectedVariant?.originalPrice ?? product.originalPrice)
    ? Math.round((1 - (selectedVariant?.price ?? product.price) / (selectedVariant?.originalPrice ?? product.originalPrice!)) * 100)
    : 0;

  return (
    <div className="product-detail page-content">
      <div className="container">
        {/* Breadcrumb */}
        <nav className="breadcrumb" style={{ padding: '24px 0' }}>
          <Link to="/">Trang chủ</Link>
          <span>/</span>
          <Link to="/products">Sản phẩm</Link>
          <span>/</span>
          <Link to={`/products?category=${product.category}`}>{CATEGORY_MAP[product.category]}</Link>
          <span>/</span>
          <span>{product.name}</span>
        </nav>

        {/* Main Layout */}
        <div className="product-detail__layout">
          {/* Gallery */}
          <div className="product-detail__gallery">
            <div className="product-detail__thumbs">
              {product.images.map((img, i) => (
                <button
                  key={i}
                  className={`product-detail__thumb ${selectedImage === i ? 'active' : ''}`}
                  onClick={() => setSelectedImage(i)}
                >
                  <img src={img} alt={`${product.name} ${i + 1}`} />
                </button>
              ))}
            </div>
            <div className="product-detail__main-image">
              <img src={product.images[selectedImage]} alt={product.name} />
              {product.isNew && <span className="badge-new" style={{ position: 'absolute', top: '16px', left: '16px' }}>Mới</span>}
              {product.isSale && disc > 0 && (
                <span className="badge-sale" style={{ position: 'absolute', top: product.isNew ? '40px' : '16px', left: '16px' }}>−{disc}%</span>
              )}
              {!product.inStock && (
                <div className="product-detail__out-of-stock">
                  <span>Hết hàng</span>
                </div>
              )}
            </div>
          </div>

          {/* Info */}
          <div className="product-detail__info">
            <p className="product-detail__category">{CATEGORY_MAP[product.category]}</p>
            <h1 className="product-detail__name">{product.name}</h1>

            {/* Rating (tính thực tế từ đánh giá riêng của sản phẩm này) */}
            <div
              className="product-detail__rating"
              style={{ cursor: 'pointer' }}
              onClick={() => {
                setActiveTab('reviews');
                setTimeout(() => {
                  document.getElementById('product-reviews-section')?.scrollIntoView({ behavior: 'smooth' });
                }, 60);
              }}
            >
              <span className="product-detail__stars">
                {'★'.repeat(Math.round(reviewStats.averageRating))}{'☆'.repeat(5 - Math.round(reviewStats.averageRating))}
              </span>
              <span className="product-detail__rating-text">
                {reviewStats.totalReviews > 0
                  ? `${reviewStats.averageRating.toFixed(1)} (${reviewStats.totalReviews} đánh giá)`
                  : 'Chưa có đánh giá'}
              </span>
            </div>

            {/* Price */}
            <div className="product-detail__price">
              <span className={`product-detail__price-current ${(selectedVariant?.isSale ?? product.isSale) ? 'price-sale' : ''}`}>
                {formatPrice(selectedVariant?.price ?? product.price)}
              </span>
              {(selectedVariant?.originalPrice ?? product.originalPrice ?? 0) > 0 && (
                <span className="price-original">{formatPrice(selectedVariant?.originalPrice ?? product.originalPrice!)}</span>
              )}
            </div>

            <div className="product-detail__divider" />

            {/* Details */}
            <div className="product-detail__meta">
              <div className="product-detail__meta-item">
                <span>Chất liệu</span>
                <span>{MATERIAL_MAP[product.material]}</span>
              </div>
              <div className="product-detail__meta-item">
                <span>SKU</span>
                <span>{product.sku}</span>
              </div>
              <div className="product-detail__meta-item">
                <span>Tình trạng</span>
                <span className={product.inStock ? 'in-stock' : 'out-stock'}>
                  {product.inStock ? '✓ Còn hàng' : '✗ Hết hàng'}
                </span>
              </div>
            </div>

            {/* Description & Origin Story */}
            <div className="product-detail__descriptions">
              {(() => {
                try {
                  const descData = JSON.parse(product.description);
                  return (
                    <div className="parsed-desc">
                      <p className="product-detail__desc">{descData.description || product.description}</p>
                      <div className="product-detail__specs" style={{ marginTop: '16px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                        {descData.brand && <div style={{ fontSize: '13px' }}><strong>Bộ sưu tập:</strong> {descData.brand}</div>}
                        {descData.stone && <div style={{ fontSize: '13px' }}><strong>Loại đá:</strong> {descData.stone}</div>}
                        {descData.weight && <div style={{ fontSize: '13px' }}><strong>Trọng lượng:</strong> {descData.weight}</div>}
                        {descData.certificate && <div style={{ fontSize: '13px' }}><strong>Kiểm định:</strong> {descData.certificate}</div>}
                      </div>
                    </div>
                  );
                } catch {
                  return <p className="product-detail__desc">{product.description}</p>;
                }
              })()}
              
              {product.originStory && (
                <div className="product-detail__origin">
                  <h3>Câu Chuyện Thiết Kế</h3>
                  <p>{product.originStory}</p>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="product-detail__actions-container">
              {product.availableSizes && product.availableSizes.length > 0 && (
                <div className="product-detail__size-selector">
                  <div className="size-selector-header">
                    <span className="size-label">Kích thước</span>
                      {['ring', 'necklace', 'bracelet', 'anklet'].includes(product.category) && (
                        <button className="btn-size-guide" onClick={() => setIsSizeGuideOpen(true)}>
                          Hướng dẫn chọn size
                        </button>
                      )}
                  </div>
                  
                  <div className="size-options">
                    {product.availableSizes.map(size => {
                      const variant = product.variants?.find(v => v.size === size);
                      const isOutOfStock = variant ? (variant.stockQuantity ?? 0) <= 0 : !product.inStock;
                      
                      return (
                        <button 
                          key={size}
                          disabled={isOutOfStock}
                          className={`size-option ${selectedSize === size ? 'selected' : ''} ${isOutOfStock ? 'out-of-stock' : ''}`}
                          onClick={() => !isOutOfStock && setSelectedSize(s => s === size ? '' : size)}
                        >
                          {size}
                          {isOutOfStock && <span className="out-of-stock-label">Hết</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="product-detail__actions">
              {product.inStock && (
                <>
                  <div className="product-detail__qty">
                    <button onClick={() => setQuantity(q => Math.max(1, q - 1))}>−</button>
                    <span>{quantity}</span>
                    <button 
                      disabled={(() => {
                        const variant = product.variants?.find(v => v.size === selectedSize);
                        const maxStock = variant ? (variant.stockQuantity ?? 0) : (product.stockQuantity ?? 0);
                        return quantity >= maxStock;
                      })()}
                      onClick={() => {
                        const variant = product.variants?.find(v => v.size === selectedSize);
                        const maxStock = variant ? (variant.stockQuantity ?? 0) : (product.stockQuantity ?? 0);
                        if (quantity < maxStock) {
                          setQuantity(q => q + 1);
                        }
                      }}
                    >+</button>
                  </div>
                <button
                  className={`btn-primary product-detail__add-btn ${added ? 'added' : ''}`}
                  onClick={handleAddToCart}
                  style={{ flex: 1 }}
                >
                  {added ? (
                    <>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="20 6 9 17 4 12"/>
                      </svg>
                      Đã thêm!
                    </>
                  ) : 'Thêm vào giỏ hàng'}
                </button>
                </>
              )}

              <button
                onClick={() => toggleFavorite(product)}
                aria-label="Thêm vào yêu thích"
                style={{
                  width: '48px', height: '48px', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  border: '1px solid var(--color-border)', borderRadius: '4px', cursor: 'pointer',
                  background: 'transparent', transition: 'all 0.3s ease',
                  color: isFavorite(product.id) ? 'var(--color-gold)' : 'var(--color-text)',
                  borderColor: isFavorite(product.id) ? 'var(--color-gold)' : 'var(--color-border)'
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill={isFavorite(product.id) ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2">
                  <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
                </svg>
              </button>
            </div>

              <button
                type="button"
                className="btn-outline"
                onClick={handleAskAboutProduct}
                style={{
                  width: '100%',
                  marginTop: '12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  padding: '12px 16px',
                  borderColor: 'var(--color-gold)',
                  color: 'var(--color-gold-dark, #a88749)',
                  fontWeight: 500
                }}
              >
                <MessageCircle size={17} />
                Bạn thắc mắc về sản phẩm?
              </button>
            </div>

            {/* Features */}
            <div className="product-detail__features">
              {['Miễn phí vận chuyển từ 10tr', 'Bảo hành vĩnh viễn', 'Đổi trả 30 ngày'].map(f => (
                <div key={f} className="product-detail__feature">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--color-gold)" strokeWidth="2">
                    <polyline points="20 6 9 17 4 12"/>
                  </svg>
                  <span>{f}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Tabbed Section */}
        <div className="product-detail__tabs-section">
          <div className="product-detail__tabs-nav">
            <button 
              className={`product-tab-btn ${activeTab === 'policy' ? 'active' : ''}`}
              onClick={() => setActiveTab('policy')}
            >
              Chính sách hậu mãi
            </button>
            <button 
              className={`product-tab-btn ${activeTab === 'description' ? 'active' : ''}`}
              onClick={() => setActiveTab('description')}
            >
              Mô tả sản phẩm
            </button>
            <button 
              className={`product-tab-btn ${activeTab === 'faq' ? 'active' : ''}`}
              onClick={() => setActiveTab('faq')}
            >
              Câu hỏi thường gặp
            </button>
            <button 
              className={`product-tab-btn ${activeTab === 'reviews' ? 'active' : ''}`}
              onClick={() => setActiveTab('reviews')}
            >
              Đánh giá ({reviewStats.totalReviews})
            </button>
          </div>

          <div className="product-detail__tabs-content">
            {activeTab === 'policy' && (
              <div className="tab-content policy-content">
                <div className="policy-group">
                  <h4>Chế độ bảo hành</h4>
                  <ul>
                    <li>Làm sạch, siêu âm trang sức miễn phí trọn đời.</li>
                    <li>Bảo hành lỗi kỹ thuật, nước xi 6 tháng (Vàng) và 3 tháng (Bạc).</li>
                    <li>Khắc tên miễn phí theo yêu cầu linh hoạt.</li>
                  </ul>
                </div>
                <div className="policy-group">
                  <h4>Chính sách thu đổi</h4>
                  <ul>
                    <li>Áp dụng thu đổi trên toàn quốc theo bảng giá hiện hành.</li>
                    <li>Không áp dụng thu đổi cho các dòng trang sức Bạc, Đồng hồ.</li>
                  </ul>
                </div>
              </div>
            )}

            {activeTab === 'description' && (
              <div className="tab-content description-content">
                <div className="description-text">
                  {(() => {
                    try {
                      const descData = JSON.parse(product.description);
                      return (
                        <div className="tab-parsed-desc">
                          <p style={{ marginBottom: '24px' }}>{descData.description || product.description}</p>
                          <h4 style={{ fontFamily: 'var(--font-serif)', marginBottom: '16px' }}>Thông số kỹ thuật</h4>
                          <table className="specs-table" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '24px' }}>
                            <tbody>
                              {Object.entries(descData).map(([key, value]) => {
                                if (key === 'description') return null;
                                const labels: any = { brand: 'Bộ sưu tập', material: 'Chất liệu', stone: 'Đá đính kết', weight: 'Trọng lượng', style: 'Phong cách', certificate: 'Kiểm định', care: 'Bảo quản' };
                                return (
                                  <tr key={key} style={{ borderBottom: '1px solid #eee' }}>
                                    <td style={{ padding: '12px 0', fontWeight: '500', color: '#666', width: '30%' }}>{labels[key] || key}</td>
                                    <td style={{ padding: '12px 0', color: 'var(--color-charcoal)' }}>{value as string}</td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      );
                    } catch {
                      return <p>{product.description}</p>;
                    }
                  })()}
                </div>
                {product.originStory && (
                  <div className="origin-story">
                    <h4>Câu chuyện thiết kế</h4>
                    <p>{product.originStory}</p>
                  </div>
                )}
              </div>
            )}

            {activeTab === 'faq' && (
              <div className="tab-content faq-content">
                <div className="product-faq-list">
                  {productFaqs.map(faq => (
                    <div key={faq.id} className={`product-faq-item ${expandedFaq === faq.id ? 'expanded' : ''}`}>
                      <button 
                        className="product-faq-header"
                        onClick={() => setExpandedFaq(expandedFaq === faq.id ? null : faq.id)}
                      >
                        <span>{faq.question}</span>
                        <ChevronDown className="faq-chevron" />
                      </button>
                      <div className="product-faq-body">
                        <div className="product-faq-answer">
                          {faq.answer}
                        </div>
                      </div>
                    </div>
                  ))}
                  <div style={{ marginTop: '24px', textAlign: 'center' }}>
                    <Link to="/faq" className="view-more-faq">Xem tất cả các câu hỏi khác</Link>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'reviews' && (
              <div className="tab-content reviews-content" style={{ width: '100%', maxWidth: 'none' }}>
                <ProductReviewsSection productId={product.id} onStatsChange={setReviewStats} />
              </div>
            )}
          </div>
        </div>

        {/* Related Products */}
        {related.length > 0 && (
          <section className="product-detail__related">
            <div className="section__header">
              <p className="section__subtitle">Có thể bạn thích</p>
              <h2 className="section__title">Sản Phẩm Liên Quan</h2>
              <div className="divider" />
            </div>
            <div className="products-grid">
              {related.map(p => (<ProductCard key={p.id} product={p} />))}
            </div>
          </section>
        )}
      </div>
      
      <SizeGuideDrawer 
        isOpen={isSizeGuideOpen} 
        onClose={() => setIsSizeGuideOpen(false)} 
        category={product.category}
        availableSizes={product.availableSizes || []}
        selectedSize={selectedSize}
        onSelectSize={(size) => setSelectedSize(size)}
      />
    </div>
  );
};

export default ProductDetailPage;
