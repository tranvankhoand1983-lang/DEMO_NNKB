import React, { useState, useRef, useEffect } from 'react';
import api from '../../services/api';
import './AiChatbot.css';

interface Message {
  text: string;
  sender: 'user' | 'bot';
}

const INITIAL_SUGGESTIONS = [
  'Ở đây có những sản phẩm gì?',
  'Mã ưu đãi hôm nay',
  'Phí giao hàng & thanh toán',
  'Hợp đồng điện tử',
  'Bảo mật hệ thống',
  'Cách đo size nhẫn',
];

const AiChatbot: React.FC = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([
    {
      text: 'Dạ, **VELMORA Jewelry** xin chào anh/chị! ✨ Em có thể tra cứu sản phẩm, mã ưu đãi, giao hàng, bảo hành, hợp đồng điện tử và thông tin bảo mật. Anh/chị cần hỗ trợ gì ạ?',
      sender: 'bot',
    },
  ]);
  const [suggestions, setSuggestions] = useState<string[]>(INITIAL_SUGGESTIONS);
  const [inputValue, setInputValue] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const toggleChat = () => setIsOpen((prev) => !prev);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isTyping]);

  const sendMessage = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || isTyping) return;

    setMessages((prev) => [...prev, { text, sender: 'user' }]);
    setInputValue('');
    setIsTyping(true);

    try {
      const response = await api.post('/chat', { message: text });
      const data = response.data || {};
      setMessages((prev) => [
        ...prev,
        { text: data.reply || 'Dạ em đã nhận được câu hỏi của anh/chị ạ.', sender: 'bot' },
      ]);
      if (Array.isArray(data.suggestions) && data.suggestions.length > 0) {
        setSuggestions(data.suggestions);
      }
    } catch (error: any) {
      const errMsg =
        error?.response?.data?.reply ||
        'Không thể kết nối tới Trợ lý Velmora lúc này. Anh/chị vui lòng thử lại sau ít giây nhé!';
      setMessages((prev) => [...prev, { text: errMsg, sender: 'bot' }]);
    } finally {
      setIsTyping(false);
    }
  };

  const handleSend = () => {
    sendMessage(inputValue);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <>
      <div className={`velmora-chat-bubble ${isOpen ? 'hide' : ''}`} onClick={toggleChat} role="button" aria-label="Mở trợ lý AI Velmora">
        <span className="bubble-tooltip">Trợ lý AI Velmora</span>
        <svg viewBox="0 0 24 24">
          <path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm-2 12H6v-2h12v2zm0-3H6V9h12v2zm0-3H6V6h12v2z" />
        </svg>
      </div>

      <div className={`velmora-chat-window ${isOpen ? 'open' : ''}`}>
        <div className="chat-header">
          <div className="header-info">
            <div className="avatar">V</div>
            <div>
              <h4>Velmora Assistant</h4>
              <span>Trực tuyến</span>
            </div>
          </div>
          <button type="button" className="close-chat" onClick={toggleChat} aria-label="Đóng trợ lý">
            &times;
          </button>
        </div>

        <div className="chat-messages">
          {messages.map((msg, idx) => {
            const lines = String(msg.text || '').split('\n');
            return (
              <div key={idx} className={`message ${msg.sender}`}>
                {lines.map((line, lIdx) => {
                  const parts = line.split(/(\*\*.*?\*\*)/g);
                  return (
                    <React.Fragment key={lIdx}>
                      {parts.map((part, pIdx) =>
                        part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
                          <strong key={pIdx}>{part.slice(2, -2)}</strong>
                        ) : (
                          <React.Fragment key={pIdx}>{part}</React.Fragment>
                        )
                      )}
                      {lIdx < lines.length - 1 && <br />}
                    </React.Fragment>
                  );
                })}
              </div>
            );
          })}
          {isTyping && (
            <div className="message bot">
              <div className="typing-indicator">
                <span></span><span></span><span></span>
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {suggestions.length > 0 && (
          <div className="chat-suggestions">
            {suggestions.slice(0, 6).map((q) => (
              <button
                key={q}
                type="button"
                className="chat-suggestion-chip"
                disabled={isTyping}
                onClick={() => sendMessage(q)}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        <div className="chat-input-area">
          <input
            type="text"
            maxLength={500}
            placeholder="Nhắn tin cho Velmora..."
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isTyping}
          />
          <button type="button" onClick={handleSend} disabled={isTyping || !inputValue.trim()}>
            GỬI
          </button>
        </div>
      </div>
    </>
  );
};

export default AiChatbot;
