import { io, Socket } from 'socket.io-client';

const getSocketBaseUrl = (): string => {
  const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:5278/api';
  return apiUrl.replace(/\/api\/?$/, '');
};

let socketInstance: Socket | null = null;
let currentToken: string | null = null;

export const getChatSocket = (token?: string | null): Socket | null => {
  const activeToken = token ?? sessionStorage.getItem('token');
  if (!activeToken) return null;

  if (socketInstance && currentToken === activeToken) {
    if (!socketInstance.connected) socketInstance.connect();
    return socketInstance;
  }

  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }

  currentToken = activeToken;
  socketInstance = io(getSocketBaseUrl(), {
    auth: { token: activeToken },
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 10,
    reconnectionDelay: 1500
  });

  return socketInstance;
};

export const disconnectChatSocket = () => {
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
  currentToken = null;
};
