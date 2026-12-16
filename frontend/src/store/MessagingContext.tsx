import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import api from '../services/api';
import { getChatSocket, disconnectChatSocket } from '../services/socket';
import { useAuth } from './AuthContext';

export interface PromotionMeta {
  id: number;
  code?: string;
  name?: string;
  discount?: number;
  endDate?: string | null;
  minOrderAmount?: number;
  isDeleted: boolean;
  isActive: boolean;
  isExpired: boolean;
  isOutOfStock?: boolean;
  isSaved: boolean;
  isUsed: boolean;
  canSave: boolean;
}

export interface SystemNotification {
  id: string;
  recipientId: string;
  recipientRole: 'customer' | 'admin';
  type: string;
  title: string;
  message: string;
  link: string;
  conversationId?: string | null;
  orderId?: string | null;
  promotionId?: number | null;
  productId?: number | null;
  imageUrl?: string | null;
  promotionMeta?: PromotionMeta;
  isRead: boolean;
  createdAt: string;
}

type MessageListener = (payload: { message: any; conversation: any }) => void;
type ReadListener = (payload: { conversationId: string; reader: string; readAt: string }) => void;

interface MessagingContextType {
  unreadMessages: number;
  unreadNotifications: number;
  notifications: SystemNotification[];
  storeUnreadMessages: number;
  storeUnreadNotifications: number;
  storeNotifications: SystemNotification[];
  voucherVersion: number;
  notifyVoucherChanged: () => void;
  refreshAll: () => Promise<void>;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: (scope?: 'customer' | 'store') => Promise<void>;
  subscribeMessages: (fn: MessageListener) => () => void;
  subscribeReadReceipts: (fn: ReadListener) => () => void;
}

const MessagingContext = createContext<MessagingContextType | undefined>(undefined);

export const POST_LOGIN_REDIRECT_KEY = 'velmora_post_login_redirect';

export const setPostLoginRedirect = (path: string) => {
  if (path && path.startsWith('/')) {
    sessionStorage.setItem(POST_LOGIN_REDIRECT_KEY, path);
  }
};

export const consumePostLoginRedirect = (): string | null => {
  const val = sessionStorage.getItem(POST_LOGIN_REDIRECT_KEY);
  if (val) sessionStorage.removeItem(POST_LOGIN_REDIRECT_KEY);
  return val;
};

export const MessagingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAuthenticated } = useAuth();
  const isStore = user?.role === 'admin' || (user?.role as string) === 'staff';

  const [unreadMessages, setUnreadMessages] = useState(0);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);

  const [storeUnreadMessages, setStoreUnreadMessages] = useState(0);
  const [storeUnreadNotifications, setStoreUnreadNotifications] = useState(0);
  const [storeNotifications, setStoreNotifications] = useState<SystemNotification[]>([]);
  const [voucherVersion, setVoucherVersion] = useState(0);

  const messageListenersRef = useRef<Set<MessageListener>>(new Set());
  const readListenersRef = useRef<Set<ReadListener>>(new Set());

  const refreshAll = useCallback(async () => {
    if (!isAuthenticated || !user || !sessionStorage.getItem('token')) return;
    try {
      const [custSummary, custNotifs] = await Promise.all([
        api.get('/messages/unread-summary'),
        api.get('/notifications?limit=25')
      ]);
      setUnreadMessages(custSummary.data?.unreadMessages || 0);
      setUnreadNotifications(custNotifs.data?.unreadCount || 0);
      setNotifications(custNotifs.data?.notifications || []);

      if (isStore) {
        const [storeSummary, storeNotifs] = await Promise.all([
          api.get('/messages/unread-summary?scope=store'),
          api.get('/notifications?scope=store&limit=25')
        ]);
        setStoreUnreadMessages(storeSummary.data?.unreadMessages || 0);
        setStoreUnreadNotifications(storeNotifs.data?.unreadCount || 0);
        setStoreNotifications(storeNotifs.data?.notifications || []);
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời
    }
  }, [isAuthenticated, user, isStore]);

  useEffect(() => {
    if (!isAuthenticated || !user) {
      disconnectChatSocket();
      setUnreadMessages(0);
      setUnreadNotifications(0);
      setNotifications([]);
      setStoreUnreadMessages(0);
      setStoreUnreadNotifications(0);
      setStoreNotifications([]);
      return;
    }

    refreshAll();
    const token = sessionStorage.getItem('token');
    const socket = getChatSocket(token);
    if (!socket) return;

    const handleNewMessage = (payload: { message: any; conversation: any }) => {
      messageListenersRef.current.forEach((fn) => fn(payload));
      refreshAll();
    };

    const handleRead = (payload: { conversationId: string; reader: string; readAt: string }) => {
      readListenersRef.current.forEach((fn) => fn(payload));
      refreshAll();
    };

    const handleNewNotification = () => {
      refreshAll();
    };

    const handleVoucherSync = () => {
      setVoucherVersion((v) => v + 1);
      refreshAll();
    };

    socket.on('chat:new_message', handleNewMessage);
    socket.on('chat:messages_read', handleRead);
    socket.on('notification:new', handleNewNotification);
    socket.on('voucher:sync', handleVoucherSync);

    // Fallback polling nhẹ mỗi 25s phòng khi WebSocket bị gián đoạn tạm thời
    const interval = setInterval(refreshAll, 25000);

    return () => {
      socket.off('chat:new_message', handleNewMessage);
      socket.off('chat:messages_read', handleRead);
      socket.off('notification:new', handleNewNotification);
      socket.off('voucher:sync', handleVoucherSync);
      clearInterval(interval);
    };
  }, [isAuthenticated, user, refreshAll]);

  const markNotificationRead = async (id: string) => {
    try {
      await api.patch(`/notifications/${id}/read`);
      await refreshAll();
    } catch {}
  };

  const markAllNotificationsRead = async (scope: 'customer' | 'store' = 'customer') => {
    try {
      await api.patch(`/notifications/read-all${scope === 'store' ? '?scope=store' : ''}`);
      await refreshAll();
    } catch {}
  };

  const subscribeMessages = useCallback((fn: MessageListener) => {
    messageListenersRef.current.add(fn);
    return () => {
      messageListenersRef.current.delete(fn);
    };
  }, []);

  const subscribeReadReceipts = useCallback((fn: ReadListener) => {
    readListenersRef.current.add(fn);
    return () => {
      readListenersRef.current.delete(fn);
    };
  }, []);

  const notifyVoucherChanged = useCallback(() => {
    setVoucherVersion((v) => v + 1);
    refreshAll();
  }, [refreshAll]);

  return (
    <MessagingContext.Provider
      value={{
        unreadMessages,
        unreadNotifications,
        notifications,
        storeUnreadMessages,
        storeUnreadNotifications,
        storeNotifications,
        voucherVersion,
        notifyVoucherChanged,
        refreshAll,
        markNotificationRead,
        markAllNotificationsRead,
        subscribeMessages,
        subscribeReadReceipts
      }}
    >
      {children}
    </MessagingContext.Provider>
  );
};

export const useMessaging = () => {
  const ctx = useContext(MessagingContext);
  if (!ctx) throw new Error('useMessaging must be used inside MessagingProvider');
  return ctx;
};
