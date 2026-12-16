import React from 'react';
import { Link } from 'react-router-dom';
import './MessageCard.css';

const formatPrice = (n: number) => `${new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0))}₫`;
const formatDateTime = (d?: string | null) => {
  if (!d) return '';
  try {
    return new Date(d).toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  } catch {
    return '';
  }
};

interface MessageCardProps {
  message: any;
  isOwn: boolean;
}

const MessageCard: React.FC<MessageCardProps> = ({ message, isOwn }) => {
  const isSystem = message.senderRole === 'system' || message.type === 'order';
  const product = message.productSnapshot;
  const order = message.orderSnapshot;

  const getOrderBadgeClass = (eventType?: string) => {
    if (!eventType) return 'status-info';
    if (eventType === 'payment_paid' || eventType === 'order_status_hoan_tat' || eventType === 'order_refunded') {
      return 'status-success';
    }
    if (eventType === 'order_cancelled' || eventType === 'payment_failed') {
      return 'status-danger';
    }
    return 'status-warning';
  };

  const actorLabel = (by?: string | null) => {
    if (by === 'admin') return 'Cửa hàng VELMORA';
    if (by === 'system') return 'Hệ thống (quá hạn thanh toán)';
    if (by === 'customer') return 'Khách hàng';
    return '';
  };

  if (message.type === 'order' && order) {
    return (
      <div className="msg-row msg-row--system">
        <div className="msg-order-card">
          <div className={`msg-order-card__header ${getOrderBadgeClass(order.eventType)}`}>
            <span className="msg-order-card__title">{order.eventTitle || `Thông báo đơn hàng ${order.orderId}`}</span>
            <span className="msg-order-card__code">{order.orderId}</span>
          </div>

          {message.content && <p className="msg-order-card__lead">{message.content}</p>}

          <div className="msg-order-card__meta">
            <div><span>Mã đơn hàng:</span> <strong>{order.orderId}</strong></div>
            {order.transactionId && (
              <div><span>Mã giao dịch:</span> <strong>{order.transactionId}</strong></div>
            )}
            <div><span>Ngày đặt hàng:</span> <strong>{formatDateTime(order.orderDate)}</strong></div>
            {order.paidAt && (
              <div><span>Thanh toán lúc:</span> <strong style={{ color: '#1e8449' }}>{formatDateTime(order.paidAt)}</strong></div>
            )}
            <div><span>Phương thức TT:</span> <strong>{order.paymentMethod || 'PayOS'}</strong></div>
            <div><span>Trạng thái thanh toán:</span> <strong>{order.paymentStatus}</strong></div>
            <div><span>Trạng thái đơn hàng:</span> <strong>{order.orderStatus}</strong></div>
            {order.recipientName && (
              <div><span>Người nhận:</span> <strong>{order.recipientName}</strong></div>
            )}
            {order.phone && (
              <div><span>Số điện thoại:</span> <strong>{order.phone}</strong></div>
            )}
            {order.address && (
              <div className="msg-order-card__meta-full"><span>Địa chỉ nhận hàng:</span> <strong>{order.address}</strong></div>
            )}
          </div>

          {order.cancelledAt && (
            <div className="msg-order-card__cancel-box">
              <div><strong>Thời gian hủy:</strong> {formatDateTime(order.cancelledAt)}</div>
              {order.cancelledBy && <div><strong>Người thực hiện:</strong> {actorLabel(order.cancelledBy)}</div>}
              {order.cancelReason && <div><strong>Lý do hủy:</strong> {order.cancelReason}</div>}
              {order.refundAmount > 0 && (
                <div style={{ color: '#1e8449', marginTop: 4 }}>
                  <strong>Hoàn tiền:</strong> Đã hoàn {formatPrice(order.refundAmount)} {order.refundedAt ? `lúc ${formatDateTime(order.refundedAt)}` : ''}
                </div>
              )}
            </div>
          )}

          {Array.isArray(order.items) && order.items.length > 0 && (
            <div className="msg-order-card__items">
              {order.items.map((it: any, idx: number) => (
                <div key={idx} className="msg-order-card__item">
                  {it.image ? (
                    <img src={it.image} alt={it.name} className="msg-order-card__item-img" />
                  ) : (
                    <div className="msg-order-card__item-img msg-order-card__item-img--empty">V</div>
                  )}
                  <div className="msg-order-card__item-info">
                    <div className="msg-order-card__item-name">{it.name}</div>
                    <div className="msg-order-card__item-sub">
                      {it.size ? `Phân loại: ${it.size} · ` : ''}SL: {it.quantity} × {formatPrice(it.unitPrice)}
                    </div>
                  </div>
                  <div className="msg-order-card__item-total">{formatPrice(it.lineTotal)}</div>
                </div>
              ))}
            </div>
          )}

          <div className="msg-order-card__totals">
            <div><span>Tổng tiền hàng:</span> <span>{formatPrice(order.subtotal)}</span></div>
            <div><span>Phí vận chuyển:</span> <span>{formatPrice(order.shippingFee)}</span></div>
            {order.discountAmount > 0 && (
              <div><span>Giảm giá:</span> <span style={{ color: '#c0392b' }}>-{formatPrice(order.discountAmount)}</span></div>
            )}
            <div className="msg-order-card__grand-total">
              <span>{order.paidAt ? 'Tổng tiền đã thanh toán:' : 'Tổng giá trị đơn hàng:'}</span>
              <strong>{formatPrice(order.totalAmount)}</strong>
            </div>
          </div>

          <div className="msg-order-card__footer">
            <span>{formatDateTime(message.createdAt)}</span>
            <Link to="/orders" className="msg-order-card__link">Xem chi tiết đơn hàng →</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`msg-row ${isOwn ? 'msg-row--own' : 'msg-row--other'}`}>
      <div className={`msg-bubble ${isOwn ? 'msg-bubble--own' : 'msg-bubble--other'} ${isSystem ? 'msg-bubble--system' : ''}`}>
        <div className="msg-bubble__sender">{message.senderName}</div>

        {message.type === 'product' && product && (
          <div className="msg-product-card">
            {product.image ? (
              <img src={product.image} alt={product.name} className="msg-product-card__img" />
            ) : (
              <div className="msg-product-card__img msg-product-card__img--placeholder">VELMORA</div>
            )}
            <div className="msg-product-card__body">
              <div className="msg-product-card__badge">Sản phẩm quan tâm</div>
              <div className="msg-product-card__name">{product.name}</div>
              <div className="msg-product-card__meta">
                {product.sku && <span>SKU: {product.sku}</span>}
                {product.variantSize && <span>Size: {product.variantSize}</span>}
              </div>
              <div className="msg-product-card__price">{formatPrice(product.price)}</div>
              <Link to={product.url || `/products/${product.id}`} className="msg-product-card__link">
                Xem chi tiết sản phẩm →
              </Link>
            </div>
          </div>
        )}

        {message.content && <div className="msg-bubble__text">{message.content}</div>}

        <div className="msg-bubble__footer">
          <span>{formatDateTime(message.createdAt)}</span>
          {isOwn && (
            <span className="msg-bubble__receipt">
              {message.isRead ? '✓✓ Đã xem' : '✓ Đã gửi'}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export default MessageCard;
