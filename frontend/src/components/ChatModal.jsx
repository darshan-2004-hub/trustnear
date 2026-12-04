import React, { useState, useEffect, useRef, useMemo } from 'react';
import { io } from 'socket.io-client';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import { MessageSquare, Send, X, Bot, Sparkles, AlertCircle } from 'lucide-react';

const buildQuickReplies = ({ role, status, lastIncomingText, booking }) => {
  const txt = (lastIncomingText || '').toLowerCase();

  if (txt) {
    if (/way|reach|coming|min|arrived|outside|gate/.test(txt)) {
      return role === 'customer'
        ? [
            'Got it, thank you!',
            'Please call when you arrive at the gate.',
            'I am available at the service address now.',
          ]
        : [
            'Great, I am on my way now.',
            'Thank you! Reached nearby landmark.',
            'Starting arrival verification shortly.',
          ];
    }
    if (/address|location|landmark|where|find/.test(txt)) {
      return role === 'customer'
        ? [
            `Address confirmed: ${booking?.customer_address || 'my registered location'}.`,
            'I will share the nearest landmark when you call.',
            'Please call on my number once you reach the street.',
          ]
        : [
            'Thanks! Following your shared address now.',
            'Got the location, see you soon.',
          ];
    }
    if (/otp|code|confirm|complete/.test(txt)) {
      return role === 'customer'
        ? [
            'Checking the 6-digit OTP in Details now.',
            'I have confirmed the completion OTP!',
            'Thank you for finishing the job cleanly.',
          ]
        : [
            'Please check Booking Details for your 6-digit OTP.',
            'Completion photo uploaded — kindly confirm OTP when ready.',
          ];
    }
    if (/price|extra|part|revision|bill|proof/.test(txt)) {
      return role === 'customer'
        ? [
            'Please attach a photo/bill proof in the price revision request.',
            'Reviewing the price revision proof now.',
            'Approved the extra parts request.',
          ]
        : [
            'I have uploaded the spare part proof image for your review.',
            'Please check the price revision card in your Bookings tab.',
          ];
    }
  }

  if (role === 'provider') {
    if (status === 'accepted') {
      return [
        'I am on the way to your location.',
        'Reaching within 15-20 minutes.',
        'Please confirm you are available at the address.',
        'I have arrived near your location.',
      ];
    }
    if (status === 'in_progress') {
      return [
        'Work is currently in progress.',
        'Uploading proof for required extra spare part.',
        'Work is nearly complete — submitting photo & OTP soon.',
      ];
    }
    if (status === 'completed') {
      return [
        'Job completed! Thank you for choosing TrustNear.',
        'Feel free to leave a review anytime.',
      ];
    }
    return [
      'Thanks for booking! Please check your schedule details.',
      'Let me know if you have any questions about the work.',
    ];
  }

  // Customer defaults by booking status
  if (status === 'accepted') {
    return [
      'Are you on the way for the appointment?',
      'Please call me when you reach the building.',
      `Service address: ${booking?.customer_address || 'registered address'}.`,
      'Will any extra spare parts be needed?',
    ];
  }
  if (status === 'in_progress') {
    return [
      'How is the repair work progressing?',
      'Please attach part/bill proof for any extra charges.',
      'I am ready to confirm the OTP once finished.',
    ];
  }
  if (status === 'completed') {
    return [
      'Thank you! Everything is working properly.',
      'Great service — leaving a review shortly.',
    ];
  }
  return [
    'Hi! Looking forward to confirming this appointment.',
    'Please let me know once you accept the booking.',
  ];
};

const getBotResponse = (query, booking, role) => {
  const q = (query || '').toLowerCase().trim();
  const title = booking?.service_title || 'this service';
  const slot = `${booking?.booking_date || ''} ${booking?.booking_time || ''}`.trim();

  if (/eta|arrive|way|late|reach|time|status/.test(q)) {
    return {
      answer: `Your booking "${title}" is scheduled for ${slot || 'today'} (Status: ${booking?.status || 'active'}). Use a quick draft below to coordinate arrival:`,
      drafts:
        role === 'customer'
          ? [
              `Hi, could you share your ETA for the ${booking?.booking_time || ''} appointment?`,
              'I am home and ready whenever you arrive.',
            ]
          : [
              `Hi! I am heading over for your ${booking?.booking_time || ''} appointment (${title}).`,
              'Running ~10 minutes behind due to traffic, reaching shortly.',
            ],
    };
  }
  if (/otp|complete|photo|finish|evidence/.test(q)) {
    return {
      answer:
        role === 'customer'
          ? 'Once the provider uploads an after-service photo in Booking Details, a 6-digit OTP appears inside Details (and via email) to confirm job completion.'
          : 'When the job is done, click "Submit Evidence" to upload an after-service photo — this sends a 6-digit OTP to the customer to mark the job completed.',
      drafts:
        role === 'customer'
          ? ['Please let me know once you upload the completion photo so I can confirm the OTP.']
          : ['I have uploaded the completion photo — please check Details and share/enter your 6-digit OTP.'],
    };
  }
  if (/price|extra|part|pay|advance|balance|bill|proof/.test(q)) {
    return {
      answer:
        'TrustNear splits payment into 20% advance (after acceptance) and 80% balance (after OTP completion). Any mid-job extra part requires a proof photo and customer approval.',
      drafts:
        role === 'customer'
          ? ['Please send the extra-parts revision with a clear photo of the part/bill so I can approve it.']
          : ['I am sending a price revision request along with a photo proof of the replacement part.'],
    };
  }
  if (/address|location|direction|landmark|map/.test(q)) {
    return {
      answer: `Registered service address: ${booking?.customer_address || 'See booking details'}.`,
      drafts:
        role === 'customer'
          ? [`Confirmed address: ${booking?.customer_address || 'same as booking'}. Call when near the main gate.`]
          : [`Confirming your address (${booking?.customer_address || 'on file'}) — please let me know any landmark.`],
    };
  }

  return {
    answer: `Booking Assistant can draft quick messages or answer questions about arrival, address, extra-part proof, OTP completion, or 20/80 payments for "${title}".`,
    drafts:
      role === 'customer'
        ? [
            `Hi! Just checking in about "${title}" scheduled at ${booking?.booking_time || 'our slot'}.`,
            'Please let me know if you need any details before arriving.',
          ]
        : [
            `Hello! Updating you on "${title}" (${booking?.booking_time || 'today'}).`,
            'Please let me know if you have any instructions for the visit.',
          ],
  };
};

const ChatModal = ({ booking, onClose }) => {
  const { user, token } = useAuth();
  const [messages, setMessages] = useState([]);
  const [newText, setNewText] = useState('');
  const [connected, setConnected] = useState(false);
  const [chatError, setChatError] = useState('');
  const [botOpen, setBotOpen] = useState(false);
  const [botInput, setBotInput] = useState('');
  const [botMessages, setBotMessages] = useState([
    {
      sender: 'bot',
      text: 'Hi! I am your Booking Chat Bot. Pick a topic below or ask me to draft a message for quick chatting.',
      drafts: [],
    },
  ]);
  const socketRef = useRef(null);
  const messagesEndRef = useRef(null);
  const botEndRef = useRef(null);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (botOpen) {
      botEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [botMessages, botOpen]);

  // REAL DATE & TIME FORMATTER
  const formatMessageTime = (msg) => {
    const rawTime = msg.sent_at || msg.created_at || msg.timestamp;
    if (!rawTime) return 'Just now';
    
    const d = new Date(rawTime);
    if (isNaN(d.getTime())) return 'Just now';

    const now = new Date();
    const isToday = d.toDateString() === now.toDateString();
    
    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    const isYesterday = d.toDateString() === yesterday.toDateString();

    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    if (isToday) return `Today, ${timeStr}`;
    if (isYesterday) return `Yesterday, ${timeStr}`;
    return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${timeStr}`;
  };

  useEffect(() => {
    // 1. Fetch message history from REST API
    const loadChatHistory = async () => {
      try {
        const res = await api.get(`/bookings/${booking.id}/messages`);
        if (res.data?.success && Array.isArray(res.data.messages)) {
          setMessages(res.data.messages);
        }
      } catch (err) {
        console.error('Failed to load chat history:', err);
      }
    };
    loadChatHistory();

    // 2. Connect to Flask-SocketIO
    const socket = io('http://localhost:5000', {
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      setConnected(true);
      setChatError('');
      socket.emit('join_booking_chat', {
        booking_id: booking.id,
        token: token,
      });
    });

    socket.on('disconnect', () => {
      setConnected(false);
    });

    socket.on('chat_error', (err) => {
      setChatError(err?.message || 'Unable to send message.');
    });

    socket.on('new_chat_message', (msg) => {
      setMessages((prev) => [...prev, msg]);
    });

    return () => {
      socket.disconnect();
    };
  }, [booking.id, token]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const sendMessageContent = (rawText) => {
    const clean = (rawText || '').trim();
    if (!clean) return false;
    if (clean.length > 2000) {
      setChatError('Message cannot exceed 2000 characters.');
      return false;
    }
    if (!socketRef.current || !connected) {
      setChatError('Live chat is still connecting. Please try again in a moment.');
      return false;
    }
    setChatError('');
    socketRef.current.emit('send_chat_message', {
      booking_id: booking.id,
      token: token,
      content: clean,
    });
    return true;
  };

  const handleSend = (e) => {
    e.preventDefault();
    if (sendMessageContent(newText)) {
      setNewText('');
    }
  };

  const handleQuickReply = (text) => {
    if (connected) {
      sendMessageContent(text);
    } else {
      setNewText(text);
    }
  };

  const handleAskBot = (topicOrText) => {
    const query = (topicOrText ?? botInput).trim();
    if (!query) return;
    const reply = getBotResponse(query, booking, user?.role);
    setBotMessages((prev) => [
      ...prev,
      { sender: 'user', text: query, drafts: [] },
      { sender: 'bot', text: reply.answer, drafts: reply.drafts },
    ]);
    if (!topicOrText) setBotInput('');
  };

  const lastIncomingText = useMemo(() => {
    const lastIncoming = [...messages].reverse().find((m) => m.sender_id !== user?.id);
    return lastIncoming?.content || lastIncoming?.message_text || '';
  }, [messages, user?.id]);

  const quickReplies = useMemo(
    () =>
      buildQuickReplies({
        role: user?.role,
        status: booking?.status,
        lastIncomingText,
        booking,
      }),
    [user?.role, booking, lastIncomingText]
  );

  const recipientName =
    user?.role === 'customer'
      ? booking.counterpart?.full_name || booking.provider_name || 'Service Provider'
      : booking.counterpart?.full_name || booking.customer_name || 'Customer';

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div 
        className="bg-white/95 backdrop-blur-md rounded-2xl border border-emerald-200 max-w-lg w-full h-[600px] max-h-[90vh] flex flex-col relative shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 bg-gradient-to-r from-emerald-50/90 via-white to-sky-50/90 border-b border-emerald-200/80 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-600 to-sky-600 text-white flex items-center justify-center font-bold text-sm shadow-xs">
              {recipientName.charAt(0)}
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="font-bold text-[#172033] text-sm">{recipientName}</h3>
                <span className="flex items-center space-x-1 text-[10px] font-bold text-emerald-600">
                  <span className={`w-1.5 h-1.5 rounded-full ${connected ? 'bg-emerald-500 animate-ping' : 'bg-amber-400'}`} />
                  <span>{connected ? 'Live' : 'Connecting'}</span>
                </span>
              </div>
              <p className="text-[11px] text-[#475569]">{booking.service_title}</p>
            </div>
          </div>
          <div className="flex items-center space-x-1.5">
            <button
              type="button"
              onClick={() => setBotOpen((prev) => !prev)}
              className={`px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center space-x-1 border transition cursor-pointer ${
                botOpen
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                  : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
              }`}
              title="Open Booking Chat Bot to draft replies or ask booking questions"
            >
              <Bot className="w-3.5 h-3.5" />
              <span>Chat Bot</span>
            </button>
            <button 
              type="button"
              onClick={onClose} 
              className="text-[#475569] hover:text-[#172033] p-1.5 rounded-lg hover:bg-emerald-50 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Collapsible In-Chat Booking Assistant */}
        {botOpen && (
          <div className="bg-emerald-50/70 border-b border-emerald-200 p-3 space-y-2.5 shrink-0 max-h-64 flex flex-col">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-emerald-800 flex items-center space-x-1.5">
                <Bot className="w-3.5 h-3.5 text-emerald-600" />
                <span>Booking Chat Bot (Private Helper)</span>
              </span>
              <span className="text-[10px] text-[#475569]">Drafts & answers only visible to you</span>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1 text-[11px]">
              {botMessages.map((bm, idx) => (
                <div key={idx} className={bm.sender === 'user' ? 'text-right' : 'text-left'}>
                  <div
                    className={`inline-block max-w-[90%] px-3 py-2 rounded-xl ${
                      bm.sender === 'user'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white border border-emerald-200 text-[#172033]'
                    }`}
                  >
                    <p>{bm.text}</p>
                    {bm.drafts?.length > 0 && (
                      <div className="mt-2 pt-1.5 border-t border-emerald-100 space-y-1.5">
                        {bm.drafts.map((draft, dIdx) => (
                          <div key={dIdx} className="p-2 rounded-lg bg-[#f4fbf9] border border-emerald-200/80 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-[#172033] font-medium">{draft}</span>
                            <div className="flex items-center space-x-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => setNewText(draft)}
                                className="px-2 py-0.5 rounded bg-white border border-emerald-300 text-emerald-700 font-bold text-[10px] hover:bg-emerald-50 cursor-pointer"
                              >
                                Fill
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (sendMessageContent(draft)) setBotOpen(false);
                                }}
                                className="px-2 py-0.5 rounded bg-emerald-600 text-white font-bold text-[10px] hover:bg-emerald-700 cursor-pointer"
                              >
                                Send
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={botEndRef} />
            </div>

            <div className="flex flex-wrap gap-1.5 text-[10px]">
              {['Arrival / ETA', 'Address details', 'Extra parts & proof', 'Completion OTP'].map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => handleAskBot(topic)}
                  className="px-2 py-1 rounded-lg bg-white border border-emerald-200 text-emerald-800 font-semibold hover:bg-emerald-100 cursor-pointer"
                >
                  {topic}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAskBot();
              }}
              className="flex items-center space-x-1.5"
            >
              <input
                type="text"
                value={botInput}
                onChange={(e) => setBotInput(e.target.value)}
                placeholder="Ask bot for a reply draft or booking help..."
                className="flex-1 bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 text-[11px] text-[#172033] outline-none focus:border-emerald-600"
              />
              <button
                type="submit"
                disabled={!botInput.trim()}
                className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-[11px] font-bold disabled:opacity-40 cursor-pointer"
              >
                Ask
              </button>
            </form>
          </div>
        )}

        {/* Chat Error Banner */}
        {chatError && (
          <div className="px-3.5 py-2 bg-rose-50 border-b border-rose-200 text-rose-700 text-[11px] flex items-center space-x-1.5 shrink-0">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{chatError}</span>
          </div>
        )}

        {/* Messages Stream */}
        <div className="flex-1 p-4 overflow-y-auto space-y-3 bg-[#f4fbf9] min-h-0">
          {messages.length === 0 ? (
            <div className="text-center py-12 text-xs text-[#475569]">
              <MessageSquare className="w-8 h-8 text-emerald-600 mx-auto mb-2 opacity-60" />
              <p>No messages yet. Tap a quick reply below or ask the Chat Bot!</p>
            </div>
          ) : (
            messages.map((m, idx) => {
              const isMine = m.sender_id === user?.id;
              return (
                <div key={m.id || idx} className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}>
                  <div
                    className={`max-w-[78%] px-4 py-2.5 rounded-2xl text-xs leading-relaxed ${
                      isMine
                        ? 'bg-gradient-to-r from-emerald-600 to-sky-600 text-white rounded-br-xs shadow-xs'
                        : 'bg-white border border-emerald-100 text-[#172033] rounded-bl-xs shadow-xs'
                    }`}
                  >
                    {m.content || m.message_text}
                  </div>
                  <span className="text-[10px] text-[#475569] mt-1 px-1 font-medium">
                    {formatMessageTime(m)}
                  </span>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Smart Quick-Reply Chips */}
        <div className="px-3 py-2 bg-white border-t border-emerald-100 flex items-center space-x-1.5 overflow-x-auto text-[11px] shrink-0">
          <span className="inline-flex items-center space-x-1 text-[10px] font-bold text-emerald-700 uppercase tracking-wider shrink-0 pr-1">
            <Sparkles className="w-3 h-3 text-emerald-600" />
            <span>Quick:</span>
          </span>
          {quickReplies.map((reply, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleQuickReply(reply)}
              className="px-2.5 py-1 rounded-full bg-emerald-50/80 border border-emerald-200 hover:bg-emerald-100 hover:border-emerald-400 text-[#065f46] font-medium whitespace-nowrap transition cursor-pointer"
              title="Click to send quick reply"
            >
              {reply}
            </button>
          ))}
        </div>

        {/* Input Bar */}
        <form onSubmit={handleSend} className="p-3 bg-white border-t border-emerald-100 flex items-center space-x-2 shrink-0">
          <input
            type="text"
            value={newText}
            maxLength={2000}
            onChange={(e) => setNewText(e.target.value)}
            placeholder="Type your message or pick a quick reply above..."
            className="flex-1 bg-[#f4fbf9] border border-emerald-200 rounded-xl px-4 py-2.5 text-xs text-[#172033] placeholder-slate-400 outline-none focus:bg-white focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600 transition"
          />
          <button
            type="submit"
            disabled={!newText.trim()}
            className="p-2.5 btn-primary rounded-xl disabled:opacity-40 cursor-pointer"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  );
};

export default ChatModal;
