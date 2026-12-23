import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../services/api';
import { useMessaging } from '../../store/MessagingContext';
import { useNotification } from '../../store/NotificationContext';
import MessageCard from '../../Components/chat/MessageCard';
import './AdminLayout.css';
import './AdminMessages.css';

const AdminMessages: React.FC = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { refreshAll, subscribeMessages, subscribeReadReceipts } = useMessaging();
  const { showNotification } = useNotification();

  const [conversations, setConversations] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(searchParams.get('conversation') || '');
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingThread, setLoadingThread] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [lastEmailStatus, setLastEmailStatus] = useState<string>('');

  const messagesContainerRef = useRef<HTMLDivElement>(null);

  const scrollMessagesToBottom = useCallback(() => {
    const el = messagesContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  const fetchConversations = useCallback(async () => {
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
      const res = await api.get(`/messages/admin/conversations${q}`);
      const list = res.data?.conversations || [];
      setConversations(list);
      setSelectedId((prev) => {
        if (prev && list.some((c: any) => c.id === prev)) return prev;
        const paramId = searchParams.get('conversation');
        if (paramId && list.some((c: any) => c.id === paramId)) return paramId;
        return list[0]?.id || '';
      });
    } catch (err) {
      console.error('Lỗi tải danh sách hội thoại:', err);
    } finally {
      setLoadingList(false);
    }
  }, [search, searchParams]);

  const markStoreRead = useCallback(
    async (convId: string) => {
      try {
        await api.patch(`/messages/conversations/${convId}/read`);
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, unreadByStore: 0 } : c))
        );
        await refreshAll();
      } catch {}
    },
    [refreshAll]
  );

  const fetchThread = useCallback(
    async (convId: string, targetPage = 1, appendOlder = false) => {
      if (!convId) return;
      try {
        if (!appendOlder) setLoadingThread(true);
        const res = await api.get(`/messages/admin/conversations/${convId}?page=${targetPage}&limit=30`);
        setSelectedCustomer(res.data.customer || null);
        setHasMore(Boolean(res.data.pagination?.hasMore));
        setPage(targetPage);

        if (appendOlder) {
          setMessages((prev) => {
            const ids = new Set(prev.map((m) => m.id));
            const older = (res.data.messages || []).filter((m: any) => !ids.has(m.id));
            return [...older, ...prev];
          });
        } else {
          setMessages(res.data.messages || []);
          markStoreRead(convId);
          setTimeout(scrollMessagesToBottom, 80);
        }
      } catch (err) {
        console.error('Lỗi tải tin nhắn khách hàng:', err);
      } finally {
        setLoadingThread(false);
      }
    },
    [markStoreRead]
  );

  useEffect(() => {
    fetchConversations();
  }, [fetchConversations]);

  useEffect(() => {
    const paramId = searchParams.get('conversation');
    if (paramId && paramId !== selectedId) {
      setSelectedId(paramId);
    }
  }, [searchParams, selectedId]);

  useEffect(() => {
    if (selectedId) {
      fetchThread(selectedId, 1, false);
    } else {
      setMessages([]);
      setSelectedCustomer(null);
    }
  }, [selectedId, fetchThread]);

  // Realtime Socket.IO
  useEffect(() => {
    const unsubMsg = subscribeMessages(({ message, conversation }) => {
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === conversation.id);
        const updated = exists
          ? prev.map((c) => (c.id === conversation.id ? conversation : c))
          : [conversation, ...prev];
        return [...updated].sort(
          (a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
        );
      });

      if (conversation.id === selectedId) {
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
        if (message.senderRole === 'customer') {
          markStoreRead(conversation.id);
        }
        setTimeout(scrollMessagesToBottom, 60);
      }
    });

    const unsubRead = subscribeReadReceipts(({ conversationId, reader }) => {
      if (conversationId === selectedId && reader === 'customer') {
        setMessages((prev) =>
          prev.map((m) => (m.senderRole !== 'customer' ? { ...m, isRead: true } : m))
        );
      }
    });

    return () => {
      unsubMsg();
      unsubRead();
    };
  }, [selectedId, subscribeMessages, subscribeReadReceipts, markStoreRead]);

  const handleSelectConversation = (convId: string) => {
    setSelectedId(convId);
    setLastEmailStatus('');
    setSearchParams({ conversation: convId }, { replace: true });
  };

  const handleReply = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = replyText.trim();
    if (!text || !selectedId) return;

    setSending(true);
    setLastEmailStatus('');
    try {
      const res = await api.post(`/messages/admin/conversations/${selectedId}/reply`, {
        type: 'text',
        content: text
      });
      const sentMsg = res.data.message;
      setMessages((prev) => (prev.some((m) => m.id === sentMsg.id) ? prev : [...prev, sentMsg]));
      setConversations((prev) =>
        prev.map((c) => (c.id === selectedId ? res.data.conversation : c))
      );
      setReplyText('');

      if (res.data.email?.sent) {
        setLastEmailStatus('✔ Đã gửi tin nhắn & gửi Email thông báo thành công cho khách hàng.');
      } else if (res.data.email && !res.data.email.configured) {
        setLastEmailStatus('✔ Đã lưu tin nhắn & thông báo trong hệ thống (Email đang chờ cấu hình SMTP trong .env).');
      } else if (res.data.email?.error) {
        setLastEmailStatus(`✔ Đã lưu tin nhắn (Email gặp lỗi gửi và đã lưu hàng đợi thử lại: ${res.data.email.error}).`);
      }

      setTimeout(scrollMessagesToBottom, 60);
    } catch (err: any) {
      showNotification(err.response?.data?.message || 'Không thể gửi phản hồi.', 'error');
    } finally {
      setSending(false);
    }
  };

  const activeConv = conversations.find((c) => c.id === selectedId);

  return (
    <div className="admin-page admin-messages-page">
      <div className="admin-header">
        <div>
          <h2 className="admin-title">Tin Nhắn & Chăm Sóc Khách Hàng</h2>
          <p style={{ color: '#666', fontSize: 13, marginTop: 4 }}>
            Trò chuyện trực tiếp hai chiều, xem thẻ sản phẩm / đơn hàng và tự động gửi email thông báo khi cửa hàng phản hồi
          </p>
        </div>
        <button className="btn-outline" onClick={fetchConversations}>Làm mới</button>
      </div>

      <div className="admin-chat-shell">
        {/* Cột trái: Danh sách cuộc trò chuyện */}
        <aside className="admin-chat-sidebar">
          <div className="admin-chat-search">
            <input
              type="text"
              className="form-control"
              placeholder="Tìm theo tên hoặc email khách..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="admin-chat-list">
            {loadingList ? (
              <div className="admin-chat-empty">Đang tải danh sách...</div>
            ) : conversations.length === 0 ? (
              <div className="admin-chat-empty">Chưa có cuộc trò chuyện nào.</div>
            ) : (
              conversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`admin-chat-item ${c.id === selectedId ? 'active' : ''}`}
                  onClick={() => handleSelectConversation(c.id)}
                >
                  <div className="admin-chat-item__avatar">
                    {c.customerAvatar ? (
                      <img src={c.customerAvatar} alt={c.customerName} />
                    ) : (
                      <span>{(c.customerName || 'K').charAt(0).toUpperCase()}</span>
                    )}
                  </div>
                  <div className="admin-chat-item__info">
                    <div className="admin-chat-item__top">
                      <strong>{c.customerName}</strong>
                      <span className="admin-chat-item__time">
                        {c.lastMessageAt
                          ? new Date(c.lastMessageAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
                          : ''}
                      </span>
                    </div>
                    <div className="admin-chat-item__email">{c.customerEmail}</div>
                    <div className="admin-chat-item__preview">
                      <span>{c.lastMessageText || 'Chưa có tin nhắn'}</span>
                      {c.unreadByStore > 0 && (
                        <span className="admin-chat-unread">{c.unreadByStore}</span>
                      )}
                    </div>
                  </div>
                </button>
              ))
            )}
          </div>
        </aside>

        {/* Cột phải: Nội dung trò chuyện */}
        <section className="admin-chat-main">
          {!activeConv ? (
            <div className="admin-chat-empty" style={{ paddingTop: 100 }}>
              Chọn một khách hàng bên trái để xem lịch sử trò chuyện và phản hồi.
            </div>
          ) : (
            <>
              <div className="admin-chat-thread-header">
                <div>
                  <h3>{activeConv.customerName}</h3>
                  <div className="admin-chat-customer-meta">
                    <span>Email: <strong>{selectedCustomer?.email || activeConv.customerEmail}</strong></span>
                    {selectedCustomer?.phone && (
                      <span> · SĐT: <strong>{selectedCustomer.phone}</strong></span>
                    )}
                    {typeof selectedCustomer?.walletBalance === 'number' && selectedCustomer.walletBalance > 0 && (
                      <span> · Ví hoàn tiền: <strong>{selectedCustomer.walletBalance.toLocaleString('vi-VN')}₫</strong></span>
                    )}
                  </div>
                </div>
              </div>

              <div className="admin-chat-messages" ref={messagesContainerRef}>
                {hasMore && (
                  <div style={{ textAlign: 'center', marginBottom: 14 }}>
                    <button
                      type="button"
                      className="btn-outline"
                      style={{ fontSize: 12, padding: '6px 12px' }}
                      onClick={() => fetchThread(selectedId, page + 1, true)}
                    >
                      Tải thêm tin nhắn cũ hơn
                    </button>
                  </div>
                )}

                {loadingThread ? (
                  <div className="admin-chat-empty">Đang tải tin nhắn...</div>
                ) : messages.length === 0 ? (
                  <div className="admin-chat-empty">Cuộc trò chuyện chưa có tin nhắn nào.</div>
                ) : (
                  messages.map((m) => (
                    <MessageCard
                      key={m.id}
                      message={m}
                      isOwn={m.senderRole === 'admin' || m.senderRole === 'staff'}
                    />
                  ))
                )}
              </div>

              {lastEmailStatus && (
                <div className="admin-chat-email-note">{lastEmailStatus}</div>
              )}

              <form className="admin-chat-composer" onSubmit={handleReply}>
                <input
                  type="text"
                  className="form-control"
                  placeholder={`Phản hồi tới ${activeConv.customerName} (tự động gửi thông báo + email)...`}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  maxLength={4000}
                  disabled={sending}
                />
                <button type="submit" className="btn-primary" disabled={sending || !replyText.trim()}>
                  {sending ? 'Đang gửi...' : 'Gửi phản hồi'}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </div>
  );
};

export default AdminMessages;
