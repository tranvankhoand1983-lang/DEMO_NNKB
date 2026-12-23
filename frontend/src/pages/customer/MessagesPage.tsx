import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams, useLocation, Link, Navigate } from 'react-router-dom';
import api from '../../services/api';
import { useAuth } from '../../store/AuthContext';
import { useMessaging, setPostLoginRedirect } from '../../store/MessagingContext';
import { useNotification } from '../../store/NotificationContext';
import MessageCard from '../../Components/chat/MessageCard';
import './MessagesPage.css';

const formatPrice = (n: number) => `${new Intl.NumberFormat('vi-VN').format(Math.round(Number(n) || 0))}₫`;

const MessagesPage: React.FC = () => {
  const { user, isAuthenticated, openAuth } = useAuth();
  const { refreshAll, subscribeMessages, subscribeReadReceipts } = useMessaging();
  const { showNotification } = useNotification();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();

  const [conversation, setConversation] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [accessWarning, setAccessWarning] = useState('');

  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [attachedProduct, setAttachedProduct] = useState<any>(null);
  const [attachedSize, setAttachedSize] = useState<string>('');

  const messagesBodyRef = useRef<HTMLDivElement>(null);
  const scrollMessagesToBottom = useCallback(() => {
    const el = messagesBodyRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, []);
  const hasAutoOpenedAuthRef = useRef(false);
  const convIdParam = searchParams.get('conversation') || '';
  const productIdParam = searchParams.get('productId') || '';
  const sizeParam = searchParams.get('size') || '';

  // Chỉ tự mở modal đăng nhập ĐÚNG 1 LẦN khi vào /messages mà chưa đăng nhập (không bao giờ khóa nút X hay tab Đăng ký)
  useEffect(() => {
    if (isAuthenticated) {
      hasAutoOpenedAuthRef.current = false;
      return;
    }
    if (!hasAutoOpenedAuthRef.current) {
      hasAutoOpenedAuthRef.current = true;
      setPostLoginRedirect(location.pathname + location.search);
      openAuth('login');
    }
  }, [isAuthenticated, location.pathname, location.search, openAuth]);

  // Tải thông tin sản phẩm đính kèm nếu đi từ nút "Bạn thắc mắc về sản phẩm?"
  useEffect(() => {
    if (!isAuthenticated || !productIdParam) return;
    api
      .get(`/products/${productIdParam}`)
      .then((res) => {
        setAttachedProduct(res.data);
        setAttachedSize(sizeParam);
      })
      .catch(() => {});
  }, [isAuthenticated, productIdParam, sizeParam]);

  const markRead = useCallback(
    async (convId: string) => {
      try {
        await api.patch(`/messages/conversations/${convId}/read?as=customer`);
        await refreshAll();
      } catch {}
    },
    [refreshAll]
  );

  const fetchConversation = useCallback(
    async (targetPage = 1, appendOlder = false) => {
      if (!isAuthenticated || user?.role === 'admin') return;
      try {
        if (!appendOlder) setLoading(true);
        setAccessWarning('');
        const params = new URLSearchParams();
        params.set('page', String(targetPage));
        params.set('limit', '30');
        if (convIdParam && !appendOlder) params.set('conversationId', convIdParam);

        const res = await api.get(`/messages/my-conversation?${params.toString()}`);
        setConversation(res.data.conversation);
        setHasMore(Boolean(res.data.pagination?.hasMore));
        setPage(targetPage);

        if (appendOlder) {
          setMessages((prev) => {
            const existingIds = new Set(prev.map((m) => m.id));
            const older = (res.data.messages || []).filter((m: any) => !existingIds.has(m.id));
            return [...older, ...prev];
          });
        } else {
          setMessages(res.data.messages || []);
          if (res.data.conversation?.id) {
            markRead(res.data.conversation.id);
          }
          setTimeout(scrollMessagesToBottom, 80);
        }
      } catch (err: any) {
        if (err.response?.status === 403) {
          setAccessWarning('Bạn không có quyền xem cuộc trò chuyện của người khác. Đang chuyển về hộp thoại của bạn.');
          setSearchParams({});
        } else {
          console.error('Lỗi tải hộp thoại:', err);
        }
      } finally {
        setLoading(false);
      }
    },
    [isAuthenticated, convIdParam, markRead, setSearchParams]
  );

  useEffect(() => {
    fetchConversation(1, false);
  }, [fetchConversation]);

  // Lắng nghe tin nhắn realtime qua Socket.IO
  useEffect(() => {
    if (!isAuthenticated) return;
    const unsubMsg = subscribeMessages(({ message, conversation: updatedConv }) => {
      if (conversation && updatedConv?.id !== conversation.id) return;
      setConversation(updatedConv);
      setMessages((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        return [...prev, message];
      });
      if (message.senderRole !== 'customer' && updatedConv?.id) {
        markRead(updatedConv.id);
      }
      setTimeout(scrollMessagesToBottom, 60);
    });

    const unsubRead = subscribeReadReceipts(({ conversationId, reader }) => {
      if (conversation && conversationId === conversation.id && reader === 'store') {
        setMessages((prev) =>
          prev.map((m) => (m.senderRole === 'customer' ? { ...m, isRead: true } : m))
        );
      }
    });

    return () => {
      unsubMsg();
      unsubRead();
    };
  }, [isAuthenticated, conversation, subscribeMessages, subscribeReadReceipts, markRead]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = inputText.trim();
    if (!text && !attachedProduct) return;

    setSending(true);
    try {
      const payload: any = attachedProduct
        ? {
            type: 'product',
            productId: attachedProduct.id,
            variantSize: attachedSize,
            content: text || `Tôi muốn hỏi thêm về sản phẩm ${attachedProduct.name}.`
          }
        : { type: 'text', content: text };

      const res = await api.post('/messages/send', payload);
      const sentMsg = res.data.message;
      setConversation(res.data.conversation);
      setMessages((prev) => (prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg]));
      setInputText('');
      if (attachedProduct) {
        setAttachedProduct(null);
        setAttachedSize('');
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('productId');
        nextParams.delete('size');
        setSearchParams(nextParams, { replace: true });
      }
      setTimeout(scrollMessagesToBottom, 60);
    } catch (err: any) {
      showNotification(err.response?.data?.message || 'Không thể gửi tin nhắn.', 'error');
    } finally {
      setSending(false);
    }
  };

  // Nếu quản trị viên vào /messages thì chuyển sang hộp thư quản lý /admin/messages
  if (isAuthenticated && user?.role === 'admin') {
    return <Navigate to={convIdParam ? `/admin/messages?conversation=${encodeURIComponent(convIdParam)}` : '/admin/messages'} replace />;
  }

  if (!isAuthenticated) {
    return (
      <div className="messages-page messages-page--unauth">
        <div className="messages-unauth-box">
          <h2>Đăng nhập để nhắn tin với VELMORA</h2>
          <p>Lịch sử trò chuyện, tư vấn sản phẩm và thông báo đơn hàng được bảo mật riêng cho từng tài khoản.</p>
          <button
            className="btn-primary"
            onClick={() => {
              setPostLoginRedirect(location.pathname + location.search);
              openAuth('login');
            }}
          >
            Đăng Nhập Ngay
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="messages-page">
      <div className="messages-container">
        <div className="messages-header">
          <div className="messages-header__brand">
            <div className="messages-header__avatar">V</div>
            <div>
              <h1>Hỗ Trợ Khách Hàng VELMORA</h1>
              <p>Nhắn tin trực tiếp hai chiều với cửa hàng · Lưu lịch sử & thông báo đơn hàng</p>
            </div>
          </div>
          <Link to="/orders" className="btn-outline" style={{ fontSize: 12, padding: '8px 14px' }}>
            Đơn hàng của tôi
          </Link>
        </div>

        {accessWarning && <div className="messages-warning">{accessWarning}</div>}

        <div className="messages-body" ref={messagesBodyRef}>
          {hasMore && (
            <div className="messages-load-more">
              <button
                type="button"
                className="btn-outline"
                onClick={() => fetchConversation(page + 1, true)}
              >
                Tải thêm tin nhắn cũ hơn
              </button>
            </div>
          )}

          {loading ? (
            <div className="messages-empty">Đang tải lịch sử trò chuyện...</div>
          ) : messages.length === 0 ? (
            <div className="messages-empty">
              <p>Xin chào <strong>{user?.name}</strong>!</p>
              <p>Hãy gửi tin nhắn để được nhân viên VELMORA tư vấn chi tiết về trang sức, kích thước hoặc đơn hàng của bạn.</p>
            </div>
          ) : (
            messages.map((m) => (
              <MessageCard
                key={m.id}
                message={m}
                isOwn={m.senderRole === 'customer'}
              />
            ))
          )}
        </div>

        {/* Thanh xem trước sản phẩm đính kèm khi bấm "Bạn thắc mắc về sản phẩm?" */}
        {attachedProduct && (
          <div className="messages-product-draft">
            {attachedProduct.images?.[0] && (
              <img src={attachedProduct.images[0]} alt={attachedProduct.name} />
            )}
            <div className="messages-product-draft__info">
              <div className="messages-product-draft__label">Đang đính kèm sản phẩm hỏi cửa hàng</div>
              <div className="messages-product-draft__name">{attachedProduct.name}</div>
              <div className="messages-product-draft__meta">
                <span>{formatPrice(attachedProduct.price)}</span>
                {attachedProduct.sku && <span>· SKU: {attachedProduct.sku}</span>}
                {attachedSize && <span>· Size: {attachedSize}</span>}
              </div>
            </div>
            <button
              type="button"
              className="messages-product-draft__remove"
              onClick={() => { setAttachedProduct(null); setAttachedSize(''); }}
              aria-label="Gỡ sản phẩm"
            >
              ×
            </button>
          </div>
        )}

        <form className="messages-composer" onSubmit={handleSend}>
          <input
            type="text"
            className="messages-composer__input"
            placeholder={
              attachedProduct
                ? 'Nhập câu hỏi của bạn về sản phẩm này (VD: Tôi muốn hỏi thêm về chất liệu...)'
                : 'Nhập tin nhắn gửi cửa hàng VELMORA...'
            }
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            maxLength={4000}
            disabled={sending}
          />
          <button
            type="submit"
            className="btn-primary messages-composer__send"
            disabled={sending || (!inputText.trim() && !attachedProduct)}
          >
            {sending ? 'Đang gửi...' : 'Gửi'}
          </button>
        </form>
      </div>
    </div>
  );
};

export default MessagesPage;
