import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { io } from 'socket.io-client';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import ChatModal from '../components/ChatModal';
import ReviewModal from '../components/ReviewModal';
import InvoiceModal from '../components/InvoiceModal';
import PaymentModal from '../components/PaymentModal';
import BookingLifecycleModal from '../components/BookingLifecycleModal';
import TrustBadge from '../components/TrustBadge';
import StatCard from '../components/StatCard';
import { 
  Calendar, 
  Clock, 
  MapPin, 
  MessageSquare, 
  Check, 
  X, 
  Play, 
  CheckCircle2, 
  AlertCircle,
  AlertTriangle,
  Bell, 
  Star,
  Users,
  IndianRupee,
  ShoppingBag,
  FileText,
  TrendingUp,
  ChevronRight,
  Phone,
  Upload,
  Image as ImageIcon
} from 'lucide-react';

const API_ORIGIN = 'http://localhost:5000';
const resolveImageUrl = (url) => {
  if (!url) return null;
  return url.startsWith('http') ? url : `${API_ORIGIN}${url}`;
};

const STATUS_PILLS = {
  pending: { bg: 'bg-amber-50 text-amber-700 border-amber-200', label: 'Pending Approval' },
  accepted: { bg: 'bg-blue-50 text-blue-700 border-blue-200', label: 'Accepted' },
  in_progress: { bg: 'bg-purple-50 text-purple-700 border-purple-200', label: 'In Progress' },
  completed: { bg: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: 'Completed' },
  cancelled: { bg: 'bg-rose-50 text-rose-700 border-rose-200', label: 'Cancelled' },
};

const Bookings = () => {
  const { user, token } = useAuth();
  const [bookings, setBookings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('all');
  
  const [selectedChatBooking, setSelectedChatBooking] = useState(null);
  const [selectedReviewBooking, setSelectedReviewBooking] = useState(null);
  const [selectedInvoiceBooking, setSelectedInvoiceBooking] = useState(null);
  const [cancellationBooking, setCancellationBooking] = useState(null);
  const [cancellationReason, setCancellationReason] = useState('Schedule conflict / Change of plans');
  const [customReason, setCustomReason] = useState('');
  const [noShowBooking, setNoShowBooking] = useState(null);
  const [noShowReason, setNoShowReason] = useState('Provider did not arrive for scheduled appointment.');
  const [noShowLoading, setNoShowLoading] = useState(false);
  const [noShowError, setNoShowError] = useState('');
  const [actionLoading, setActionLoading] = useState(null);
  const [arrivalLoading, setArrivalLoading] = useState(null);
  const [arrivalFeedback, setArrivalFeedback] = useState({});
  const [toastNotification, setToastNotification] = useState(null);
  const [selectedPaymentBooking, setSelectedPaymentBooking] = useState(null);
  const [selectedLifecycleBookingId, setSelectedLifecycleBookingId] = useState(null);
  const [revisionModalBooking, setRevisionModalBooking] = useState(null);
  const [revisionAmount, setRevisionAmount] = useState('');
  const [revisionReason, setRevisionReason] = useState('');
  const [revisionProofFile, setRevisionProofFile] = useState(null);
  const [revisionProofPreview, setRevisionProofPreview] = useState('');
  const [revisionError, setRevisionError] = useState('');
  const [revisionLoading, setRevisionLoading] = useState(false);
  const [revisionRespondLoading, setRevisionRespondLoading] = useState(null);
  const socketRef = useRef(null);

  const isCustomer = user?.role === 'customer';
  const isProvider = user?.role === 'provider';

  // Live Provider ML Trust Metrics State
  const [providerTrustData, setProviderTrustData] = useState(null);
  const [trustLoading, setTrustLoading] = useState(false);

  const fetchProviderMetrics = async () => {
    if (user?.role !== 'provider') return;
    setTrustLoading(true);
    try {
      const [meRes, providersRes] = await Promise.allSettled([
        api.get('/auth/me'),
        api.get('/providers')
      ]);

      let score = null;
      let shap = null;
      let note = null;

      if (providersRes.status === 'fulfilled' && providersRes.value.data?.success) {
        const found = (providersRes.value.data.providers || []).find(
          (p) => p.user_id === user.id || p.id === user.id
        );
        if (found) {
          score = found.trust_score;
          shap = found.shap_factors;
          note = found.evidence_note;
        }
      }

      if (score === null && meRes.status === 'fulfilled' && meRes.value.data?.success) {
        const tm = meRes.value.data.user?.trust_metrics;
        if (tm && tm.trust_score !== null && tm.trust_score !== undefined) {
          score = Number(tm.trust_score);
          shap = tm.shap_factors;
        }
      }

      if (score !== null && score !== undefined) {
        setProviderTrustData({
          trust_score: Number(score),
          shap_factors: shap,
          evidence_note: note,
        });
      }
    } catch (err) {
      console.warn('Could not fetch live provider trust data:', err.message);
    } finally {
      setTrustLoading(false);
    }
  };

  const fetchBookings = async () => {
    setLoading(true);
    try {
      const res = await api.get('/bookings');
      if (res.data?.success && Array.isArray(res.data.bookings)) {
        setBookings(res.data.bookings);
      }
    } catch (err) {
      console.error('Failed to load appointments:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBookings();
    if (isProvider) {
      fetchProviderMetrics();
    }

    // Connect to Flask-SocketIO for real-time booking status notifications
    const socket = io('http://localhost:5000', {
      transports: ['websocket', 'polling'],
    });
    socketRef.current = socket;

    socket.on('booking_status_changed', (data) => {
      fetchBookings();
      if (isProvider) fetchProviderMetrics();
      setToastNotification({
        title: 'Booking Updated',
        message: `Booking #${data.booking_id} status changed to ${data.new_status}`,
        type: 'info',
      });
      setTimeout(() => setToastNotification(null), 5000);
    });

    socket.on('new_chat_message', (msg) => {
      setBookings((prev) =>
        prev.map((b) => (b.id === msg.booking_id ? { ...b, unread_count: (b.unread_count || 0) + 1 } : b))
      );
      setToastNotification({
        title: 'New Message',
        message: `${msg.sender_name}: ${msg.content}`,
        booking_id: msg.booking_id,
        type: 'message',
      });
      setTimeout(() => setToastNotification(null), 6000);
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  const handleStatusUpdate = async (bookingId, nextStatus, optionalReason = null) => {
    setActionLoading(bookingId);
    try {
      const payload = { status: nextStatus };
      if (optionalReason) {
        payload.cancellation_reason = optionalReason;
      }
      const res = await api.patch(`/bookings/${bookingId}/status`, payload);
      if (res.data?.success) {
        setBookings((prev) =>
          prev.map((b) =>
            b.id === bookingId
              ? {
                  ...b,
                  status: nextStatus,
                  cancellation_reason: optionalReason || b.cancellation_reason,
                }
              : b
          )
        );
        if (isProvider) fetchProviderMetrics();
      }
    } catch (err) {
      console.error('Failed to update status:', err);
      setToastNotification({
        title: 'Action Failed',
        message: err.response?.data?.message || 'Unable to update booking status.',
        type: 'error'
      });
      setTimeout(() => setToastNotification(null), 5000);
    } finally {
      setActionLoading(null);
      setCancellationBooking(null);
    }
  };

  const handleVerifyArrival = (bookingId) => {
    setArrivalFeedback((prev) => ({ ...prev, [bookingId]: null }));

    if (!navigator.geolocation) {
      setArrivalFeedback((prev) => ({
        ...prev,
        [bookingId]: { success: false, message: 'Location services are not supported by your browser.' }
      }));
      return;
    }

    setArrivalLoading(bookingId);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const { latitude, longitude, accuracy } = pos.coords;
        if (
          typeof latitude !== 'number' || typeof longitude !== 'number' ||
          Number.isNaN(latitude) || Number.isNaN(longitude)
        ) {
          setArrivalLoading(null);
          setArrivalFeedback((prev) => ({
            ...prev,
            [bookingId]: { success: false, message: 'Inaccurate or invalid GPS coordinates received.' }
          }));
          return;
        }

        try {
          const res = await api.post(`/bookings/${bookingId}/verify-arrival`, {
            latitude,
            longitude,
            accuracy
          });
          const av = res.data?.arrival_verification;
          setBookings((prev) =>
            prev.map((b) => (b.id === bookingId ? { ...b, arrival_verification: av } : b))
          );
          setArrivalFeedback((prev) => ({
            ...prev,
            [bookingId]: { success: true, message: res.data?.message || 'Arrival verified.' }
          }));
        } catch (err) {
          const av = err.response?.data?.arrival_verification;
          if (av) {
            setBookings((prev) =>
              prev.map((b) => (b.id === bookingId ? { ...b, arrival_verification: av } : b))
            );
          }
          setArrivalFeedback((prev) => ({
            ...prev,
            [bookingId]: {
              success: false,
              message: err.response?.data?.message || 'Arrival verification failed.'
            }
          }));
        } finally {
          setArrivalLoading(null);
        }
      },
      (geoErr) => {
        setArrivalLoading(null);
        let msg = 'Unable to retrieve your current GPS location.';
        if (geoErr.code === 1) {
          msg = 'Location permission denied. Please allow browser location access to verify arrival.';
        } else if (geoErr.code === 2) {
          msg = 'GPS location is currently unavailable. Please ensure location services are enabled.';
        } else if (geoErr.code === 3) {
          msg = 'Location request timed out. Please try again.';
        }
        setArrivalFeedback((prev) => ({
          ...prev,
          [bookingId]: { success: false, message: msg }
        }));
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const handleRevisionProofChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) {
      setRevisionProofFile(null);
      setRevisionProofPreview('');
      return;
    }
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/jpg'];
    if (!allowed.includes(file.type)) {
      setRevisionError('Please upload a valid JPG, PNG, or WEBP proof image.');
      e.target.value = '';
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setRevisionError('Proof image must be smaller than 5 MB.');
      e.target.value = '';
      return;
    }
    setRevisionError('');
    setRevisionProofFile(file);
    const reader = new FileReader();
    reader.onloadend = () => setRevisionProofPreview(reader.result || '');
    reader.readAsDataURL(file);
  };

  const handleRequestRevision = async (e) => {
    e.preventDefault();
    if (!revisionModalBooking) return;
    setRevisionError('');
    const amt = parseFloat(revisionAmount);
    if (Number.isNaN(amt) || amt < 1 || amt > 50000) {
      setRevisionError('Additional amount must be between ₹1 and ₹50,000.');
      return;
    }
    if (revisionReason.trim().length < 3) {
      setRevisionError('Please specify the parts or additional work reason.');
      return;
    }
    if (!revisionProofFile) {
      setRevisionError('Please upload a proof photo (faulty part, spare part MRP, or hardware bill) for customer verification.');
      return;
    }

    setRevisionLoading(true);
    try {
      const formData = new FormData();
      formData.append('additional_amount', String(amt));
      formData.append('reason', revisionReason.trim());
      formData.append('proof_image', revisionProofFile);

      const res = await api.post(`/bookings/${revisionModalBooking.id}/price-revision`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (res.data?.success) {
        const rev = res.data.price_revision;
        setBookings((prev) =>
          prev.map((b) =>
            b.id === revisionModalBooking.id
              ? {
                  ...b,
                  pending_price_revision: rev,
                  price_revisions: [...(b.price_revisions || []), rev]
                }
              : b
          )
        );
        setToastNotification({
          title: 'Price Revision Sent',
          message: `Requested +₹${amt.toFixed(0)} with proof image for customer approval.`,
          type: 'info'
        });
        setTimeout(() => setToastNotification(null), 5000);
        setRevisionModalBooking(null);
        setRevisionAmount('');
        setRevisionReason('');
        setRevisionProofFile(null);
        setRevisionProofPreview('');
      }
    } catch (err) {
      setRevisionError(err.response?.data?.message || 'Failed to submit price revision.');
    } finally {
      setRevisionLoading(false);
    }
  };

  const handleRespondRevision = async (bookingId, revisionId, decision) => {
    setRevisionRespondLoading(revisionId);
    try {
      const res = await api.patch(`/bookings/${bookingId}/price-revision/${revisionId}`, { decision });
      if (res.data?.success) {
        const updatedRev = res.data.price_revision;
        setBookings((prev) =>
          prev.map((b) => {
            if (b.id !== bookingId) return b;
            const nextRevs = (b.price_revisions || []).map((r) =>
              r.id === revisionId ? updatedRev : r
            );
            return {
              ...b,
              agreed_price: res.data.agreed_price ?? b.agreed_price,
              pending_price_revision: null,
              approved_extras: nextRevs.filter((r) => r.status === 'approved'),
              price_revisions: nextRevs
            };
          })
        );
        setToastNotification({
          title: decision === 'approved' ? 'Price Revision Approved' : 'Price Revision Rejected',
          message:
            decision === 'approved'
              ? `Updated total price to ₹${parseFloat(res.data.agreed_price).toFixed(0)}.`
              : 'Original agreed price has been retained.',
          type: 'info'
        });
        setTimeout(() => setToastNotification(null), 5000);
      }
    } catch (err) {
      console.error('Failed to respond to price revision:', err);
      setToastNotification({
        title: 'Update Failed',
        message: err.response?.data?.message || 'Failed to submit price revision decision.',
        type: 'error'
      });
      setTimeout(() => setToastNotification(null), 5000);
    } finally {
      setRevisionRespondLoading(null);
    }
  };

  const handleReportNoShow = async (e) => {
    e.preventDefault();
    if (!noShowBooking) return;
    setNoShowError('');
    if (noShowReason.trim().length < 5) {
      setNoShowError('Please describe what happened (at least 5 characters).');
      return;
    }
    setNoShowLoading(true);
    try {
      const res = await api.post(`/bookings/${noShowBooking.id}/report-no-show`, {
        reason: noShowReason.trim()
      });
      if (res.data?.success) {
        setToastNotification({
          title: 'Missed Appointment Reported',
          message: 'Your report has been logged and queued for administrative review.'
        });
        setNoShowBooking(null);
        setNoShowReason('Provider did not arrive for scheduled appointment.');
        fetchBookings();
      }
    } catch (err) {
      setNoShowError(err.response?.data?.message || 'Failed to submit missed appointment report.');
    } finally {
      setNoShowLoading(false);
    }
  };

  // Filter Bookings by Tab
  const filteredBookings = bookings.filter((b) => {
    if (activeTab === 'all') return true;
    if (activeTab === 'active') return ['pending', 'accepted', 'in_progress'].includes(b.status);
    if (activeTab === 'completed') return b.status === 'completed';
    if (activeTab === 'cancelled') return b.status === 'cancelled';
    return true;
  });

  const totalCount = bookings.length;
  const activeCount = bookings.filter((b) => ['pending', 'accepted', 'in_progress'].includes(b.status)).length;
  const completedCount = bookings.filter((b) => b.status === 'completed').length;
  
  // Real Financial Calculation (Uses ONLY completed bookings with real agreed prices)
  const totalSpent = bookings
    .filter((b) => b.status === 'completed')
    .reduce((sum, b) => sum + (parseFloat(b.agreed_price) || 0), 0);

  const providerTrustScore = providerTrustData?.trust_score ?? user?.trust_metrics?.trust_score ?? null;

  return (
    <div className="min-h-screen text-[#172033] py-8 px-4 sm:px-6 lg:px-8">
      
      {/* Real-time Toast Banner */}
      {toastNotification && (
        <div className="fixed bottom-6 left-6 z-50 glass-panel border-emerald-300 rounded-2xl p-4 shadow-xl flex items-center space-x-3 animate-in slide-in-from-bottom-5">
          <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-[#172033]">{toastNotification.title}</h4>
            <p className="text-xs text-[#475569]">{toastNotification.message}</p>
          </div>
          <button
            onClick={() => {
              const b = bookings.find((item) => item.id === toastNotification.booking_id);
              if (b) setSelectedChatBooking(b);
              setToastNotification(null);
            }}
            className="btn-primary px-3 py-1 text-[11px] rounded-lg shadow-2xs"
          >
            Open
          </button>
        </div>
      )}

      <div className="max-w-7xl mx-auto space-y-6">
        
        {/* Top Header */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2.5">
              <h1 className="text-2xl sm:text-3xl font-black text-[#172033]">
                {isCustomer ? 'My Bookings & Appointments' : 'Provider Job Queue & Work Orders'}
              </h1>
              <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                {user?.role}
              </span>
            </div>
            <p className="text-xs text-[#475569] mt-1">
              {isCustomer
                ? 'Track your home service requests, coordinate live with assigned pros, and view official invoices.'
                : 'Manage active customer jobs, accept or decline incoming requests, update work progress, and coordinate with clients.'}
            </p>
          </div>

          {/* Quick link for providers to jump to their dedicated dashboard */}
          {isProvider && (
            <Link
              to="/provider-dashboard"
              className="btn-secondary px-3.5 py-2 text-xs font-bold flex items-center space-x-1.5 shadow-2xs transition-colors rounded-xl"
            >
              <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
              <span>Provider Analytics</span>
              <ChevronRight className="w-3.5 h-3.5 text-[#475569]" />
            </Link>
          )}
        </div>

        {/* 4 STAT CARDS */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          
          <StatCard
            title={isCustomer ? 'TOTAL BOOKINGS' : 'TOTAL JOB REQUESTS'}
            value={totalCount}
            change={totalCount > 0 ? `${totalCount} on record` : 'No bookings yet'}
            icon={isCustomer ? ShoppingBag : Calendar}
            accent="violet"
          />

          <StatCard
            title={isCustomer ? 'ACTIVE APPOINTMENTS' : 'ACTIVE JOBS'}
            value={activeCount}
            change={activeCount > 0 ? `${activeCount} in progress` : 'All clear'}
            icon={Clock}
            accent="teal"
          />

          <StatCard
            title={isCustomer ? 'SERVICES COMPLETED' : 'COMPLETED JOBS'}
            value={completedCount}
            subtitle={isCustomer ? 'Verified delivered' : 'Verified in MySQL'}
            icon={CheckCircle2}
            accent="amber"
          />

          {isCustomer ? (
            <div className="bg-white rounded-2xl border border-[#e2e8f0] p-5 relative overflow-hidden flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-extrabold text-blue-700 tracking-wider uppercase">
                  TOTAL COMPLETED SPENT
                </span>
                <IndianRupee className="w-4 h-4 text-blue-600" />
              </div>
              <div>
                <p className="text-2xl sm:text-3xl font-black text-[#172033] flex items-center">
                  <IndianRupee className="w-5 h-5 text-blue-600" />
                  {totalSpent.toFixed(0)}
                </p>
                <span className="text-xs text-[#475569] mt-1 block">
                  Across {completedCount} completed services
                </span>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#e2e8f0] p-5 relative overflow-hidden flex flex-col justify-between shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <span className="text-[10px] font-extrabold text-blue-700 tracking-wider uppercase">
                  ML TRUST SCORE
                </span>
                <span className="text-xs text-amber-500">★</span>
              </div>
              <div>
                {trustLoading ? (
                  <div className="py-2">
                    <div className="h-8 w-24 bg-slate-100 rounded-lg animate-pulse mb-2" />
                    <span className="text-[11px] text-[#475569]">Fetching verified metrics...</span>
                  </div>
                ) : providerTrustScore !== null && providerTrustScore !== undefined ? (
                  <>
                    <p className="text-2xl sm:text-3xl font-black text-blue-600">
                      {Number(providerTrustScore).toFixed(1)} <span className="text-xs font-normal text-[#475569]">/ 100</span>
                    </p>
                    <div className="mt-2">
                      <TrustBadge 
                        score={providerTrustScore} 
                        providerName={user?.full_name} 
                        shapFactors={providerTrustData?.shap_factors}
                      />
                    </div>
                    {providerTrustData?.evidence_note && (
                      <p className="text-[10px] text-[#475569] mt-1.5 truncate" title={providerTrustData.evidence_note}>
                        {providerTrustData.evidence_note}
                      </p>
                    )}
                  </>
                ) : (
                  <div className="py-1">
                    <p className="text-lg font-bold text-amber-600">Unavailable</p>
                    <span className="text-[11px] text-[#475569] block mt-0.5">
                      Pending verified jobs & reviews
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

        </div>

        {/* Filter Tabs */}
        <div className="flex items-center space-x-2 border-b border-emerald-200/70 pb-3 text-xs font-semibold">
          {[
            { id: 'all', label: `All (${bookings.length})` },
            { id: 'active', label: `Active (${activeCount})` },
            { id: 'completed', label: `Completed (${completedCount})` },
            { id: 'cancelled', label: `Cancelled` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-1.5 rounded-xl transition-all cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-gradient-to-r from-emerald-600 to-sky-600 text-white font-bold shadow-xs'
                  : 'text-[#475569] hover:text-emerald-800 hover:bg-emerald-50/80'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Bookings Table */}
        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="bg-white rounded-2xl border border-[#e2e8f0] p-6 h-24 animate-pulse shadow-sm" />
            ))}
          </div>
        ) : filteredBookings.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#e2e8f0] p-12 text-center text-xs text-[#475569] space-y-3 shadow-sm">
            <Calendar className="w-10 h-10 text-blue-600 mx-auto opacity-60" />
            <div>
              <p className="text-base font-bold text-[#172033] mb-1">No appointments found</p>
              <p>You don't have any bookings matching this filter category.</p>
            </div>
            {isCustomer && (
              <div className="pt-2">
                <Link to="/providers" className="btn-primary px-5 py-2.5 text-xs font-bold inline-flex items-center space-x-2 rounded-xl shadow-sm">
                  <ShoppingBag className="w-4 h-4" />
                  <span>Explore Local Services</span>
                </Link>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-[#e2e8f0] p-4 sm:p-6 overflow-hidden shadow-sm">
            <div className="overflow-x-auto text-xs">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-[#e2e8f0] text-[#475569] uppercase tracking-wider text-[10px]">
                    <th className="pb-3">{isCustomer ? 'Assigned Service Provider' : 'Customer Name'}</th>
                    <th className="pb-3">Service Details</th>
                    <th className="pb-3">Scheduled Date & Time</th>
                    <th className="pb-3">Service Fee</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#e2e8f0]">
                  {filteredBookings.map((b) => {
                    const counterpartName = isCustomer
                      ? b.counterpart?.full_name || b.provider_name || 'Verified Pro'
                      : b.counterpart?.full_name || b.customer_name || 'Customer';

                    const pill = STATUS_PILLS[b.status] || STATUS_PILLS.pending;

                    return (
                      <tr key={b.id} className="hover:bg-slate-50/80 transition-colors">
                        {/* Name Column with Contact Privacy Policy */}
                        <td className="py-3.5 pr-2">
                          <p className="font-bold text-[#172033]">{counterpartName}</p>
                          <p className="text-[11px] text-[#475569]">{b.customer_address || b.service_address}</p>

                          {/* Contact detail reveal logic: only when confirmed/in-progress/completed */}
                          {isCustomer && (
                            b.counterpart?.contact_permitted && (b.counterpart?.phone || b.counterpart?.email) ? (
                              <div className="flex items-center space-x-1.5 text-[11px] text-emerald-700 mt-0.5">
                                <Phone className="w-3 h-3 shrink-0" />
                                <span>{b.counterpart.phone || b.counterpart.email}</span>
                              </div>
                            ) : b.status === 'pending' ? (
                              <span className="text-[10px] text-[#475569] italic mt-0.5 block">
                                Contact revealed upon confirmation
                              </span>
                            ) : null
                          )}

                          {b.status === 'cancelled' && b.cancellation_reason && (
                            <span className="text-[10px] text-rose-600 italic mt-0.5 block">
                              Reason: {b.cancellation_reason}
                            </span>
                          )}
                        </td>

                        {/* Title & Category */}
                        <td className="py-3.5 pr-2">
                          <p className="font-semibold text-[#172033]">{b.service_title}</p>
                          <span className="text-[10px] text-blue-600 font-semibold">{b.service_category}</span>
                        </td>

                        {/* Date & Time */}
                        <td className="py-3.5 pr-2 text-[#475569] whitespace-nowrap">
                          <span>{b.booking_date}</span>
                          <br />
                          <span className="text-[11px]">
                            {b.booking_time}
                            {b.end_time ? ` – ${b.end_time}` : ''}
                          </span>
                        </td>

                        {/* Fee — Actual booking price or TBD (never fabricated fallback) */}
                        <td className="py-3.5 pr-2 font-bold text-[#172033] whitespace-nowrap">
                          {b.agreed_price ? (
                            `₹${parseFloat(b.agreed_price).toFixed(0)}`
                          ) : (
                            <span className="text-[#475569] italic text-[11px]">TBD</span>
                          )}
                        </td>

                        {/* Status Pill */}
                        <td className="py-3.5 pr-2">
                          <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold border ${pill.bg}`}>
                            {pill.label}
                          </span>
                        </td>

                        {/* Action Buttons */}
                        <td className="py-3.5 text-right space-x-2 whitespace-nowrap">
                          {/* Live Chat Button */}
                          <button
                            onClick={() => setSelectedChatBooking(b)}
                            className="btn-secondary px-3 py-1.5 text-xs font-semibold inline-flex items-center space-x-1 relative cursor-pointer rounded-xl shadow-2xs"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-blue-600" />
                            <span>Chat</span>
                            {b.unread_count > 0 && (
                              <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-blue-600 text-white text-[9px] font-bold flex items-center justify-center animate-pulse">
                                {b.unread_count}
                              </span>
                            )}
                          </button>

                          {/* 1-CLICK PRINTABLE INVOICE (for Completed Bookings) */}
                          {b.status === 'completed' && (
                            <button
                              onClick={() => setSelectedInvoiceBooking(b)}
                              className="btn-secondary px-3 py-1.5 text-xs font-bold inline-flex items-center space-x-1 text-emerald-700 border-emerald-200 hover:bg-emerald-50 cursor-pointer rounded-xl"
                              title="Print / Save Official Invoice"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>Invoice</span>
                            </button>
                          )}

                          {/* PAYMENT BUTTON – shown for accepted (customer pay advance) or completed (customer pay balance) or any (provider view) */}
                          {b.agreed_price && (
                            (isCustomer && (b.status === 'accepted' || b.status === 'completed')) ||
                            (isProvider && (b.status === 'accepted' || b.status === 'in_progress' || b.status === 'completed'))
                          ) && (
                            <button
                              onClick={() => setSelectedPaymentBooking(b)}
                              className="btn-secondary px-3 py-1.5 text-xs font-bold inline-flex items-center space-x-1 text-blue-700 border-blue-200 hover:bg-blue-50 cursor-pointer rounded-xl"
                              title="View / Make Payment"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              <span>Payment</span>
                            </button>
                          )}

                          {/* PROVIDER ACTIONS */}
                          {isProvider && b.status === 'pending' && (
                            <>
                              <button
                                onClick={() => handleStatusUpdate(b.id, 'accepted')}
                                disabled={actionLoading === b.id}
                                className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 font-bold text-xs cursor-pointer"
                              >
                                Accept
                              </button>
                              <button
                                onClick={() => setCancellationBooking(b)}
                                disabled={actionLoading === b.id}
                                className="px-2.5 py-1.5 text-rose-600 hover:bg-rose-50 rounded-xl font-medium text-xs cursor-pointer"
                              >
                                Decline
                              </button>
                            </>
                          )}

                          {isProvider && b.status === 'accepted' && (
                            <>
                              {b.arrival_verification?.is_verified ? (
                                <span
                                  className="px-2.5 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-xs inline-flex items-center space-x-1"
                                  title="GPS Arrival Verified"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  <span>
                                    Arrival Verified
                                    {b.arrival_verification.distance_meters != null
                                      ? ` (${Math.round(b.arrival_verification.distance_meters)}m)`
                                      : ''}
                                  </span>
                                </span>
                              ) : (
                                <button
                                  onClick={() => handleVerifyArrival(b.id)}
                                  disabled={arrivalLoading === b.id}
                                  className="px-3 py-1.5 rounded-xl bg-teal-50 text-teal-700 border border-teal-200 hover:bg-teal-100 font-bold text-xs inline-flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                                  title="Verify GPS arrival at customer location"
                                >
                                  <MapPin className="w-3.5 h-3.5" />
                                  <span>{arrivalLoading === b.id ? 'Checking GPS...' : 'Verify Arrival'}</span>
                                </button>
                              )}
                              <button
                                onClick={() => handleStatusUpdate(b.id, 'in_progress')}
                                disabled={actionLoading === b.id}
                                className="px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 font-bold text-xs cursor-pointer"
                              >
                                Start Job
                              </button>
                            </>
                          )}

                          {isProvider && arrivalFeedback[b.id] && (
                            <div
                              className={`w-full mt-2 px-3 py-2 rounded-xl text-[11px] font-medium border flex items-center space-x-1.5 ${
                                arrivalFeedback[b.id].success
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : 'bg-rose-50 text-rose-700 border-rose-200'
                              }`}
                            >
                              {arrivalFeedback[b.id].success ? (
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                              )}
                              <span>{arrivalFeedback[b.id].message}</span>
                            </div>
                          )}

                          {isProvider && b.status === 'in_progress' && !b.pending_price_revision && (
                            <button
                              onClick={() => {
                                setRevisionModalBooking(b);
                                setRevisionAmount('');
                                setRevisionReason('');
                                setRevisionProofFile(null);
                                setRevisionProofPreview('');
                                setRevisionError('');
                              }}
                              className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 font-bold text-xs cursor-pointer inline-flex items-center space-x-1"
                              title="Request extra cost for spare parts or additional work"
                            >
                              <IndianRupee className="w-3.5 h-3.5" />
                              <span>Add Parts / Revise Price</span>
                            </button>
                          )}

                          {isProvider && b.pending_price_revision && (
                            <span className="px-2.5 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-bold">
                              Revision +₹{parseFloat(b.pending_price_revision.additional_amount).toFixed(0)} awaiting approval
                            </span>
                          )}

                          {isProvider && b.status === 'in_progress' && (
                            b.completion_record && !b.completion_record.customer_confirmed ? (
                              <button
                                onClick={() => setSelectedLifecycleBookingId(b.id)}
                                className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 font-bold text-xs cursor-pointer"
                                title="Completion evidence submitted; awaiting customer OTP"
                              >
                                Awaiting Customer OTP
                              </button>
                            ) : (
                              <button
                                onClick={() => setSelectedLifecycleBookingId(b.id)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 font-bold text-xs cursor-pointer shadow-sm"
                              >
                                Submit Evidence
                              </button>
                            )
                          )}

                          {isCustomer && b.status === 'in_progress' && b.completion_record && !b.completion_record.customer_confirmed && (
                            <button
                              onClick={() => setSelectedLifecycleBookingId(b.id)}
                              className="px-3 py-1.5 rounded-xl bg-blue-600 text-white hover:bg-blue-700 font-bold text-xs cursor-pointer shadow-sm"
                            >
                              Confirm OTP
                            </button>
                          )}

                          <button
                            onClick={() => setSelectedLifecycleBookingId(b.id)}
                            className="px-2.5 py-1.5 rounded-xl bg-slate-100 text-[#172033] border border-[#e2e8f0] hover:bg-slate-200 font-bold text-xs cursor-pointer"
                            title="View full booking lifecycle, arrival, portfolio & completion evidence"
                          >
                            Details
                          </button>

                          {/* CUSTOMER ACTIONS */}
                          {isCustomer && b.pending_price_revision && (
                            <div className="w-full mt-2 p-3 rounded-xl bg-amber-50/90 border border-amber-200 text-xs space-y-2.5">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="flex items-start space-x-3">
                                  {b.pending_price_revision.proof_image_url && (
                                    <a
                                      href={resolveImageUrl(b.pending_price_revision.proof_image_url)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="shrink-0 block rounded-lg overflow-hidden border border-amber-300 bg-white hover:opacity-90 transition"
                                      title="Click to inspect full-size parts/bill proof"
                                    >
                                      <img
                                        src={resolveImageUrl(b.pending_price_revision.proof_image_url)}
                                        alt="Price revision proof"
                                        className="w-16 h-16 object-cover"
                                      />
                                    </a>
                                  )}
                                  <div>
                                    <p className="font-bold text-amber-900">
                                      Extra Parts / Price Revision Request (+₹{parseFloat(b.pending_price_revision.additional_amount).toFixed(0)})
                                    </p>
                                    <p className="text-[11px] text-amber-800 mt-0.5">
                                      Reason: {b.pending_price_revision.reason}
                                    </p>
                                    <p className="text-[11px] text-[#475569] mt-0.5">
                                      Base: ₹{parseFloat(b.pending_price_revision.original_price).toFixed(0)} → New Total:{' '}
                                      <span className="font-bold text-[#172033]">
                                        ₹{parseFloat(b.pending_price_revision.proposed_total).toFixed(0)}
                                      </span>
                                      {b.pending_price_revision.proof_image_url && (
                                        <>
                                          {' · '}
                                          <a
                                            href={resolveImageUrl(b.pending_price_revision.proof_image_url)}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="text-blue-600 hover:underline font-semibold inline-flex items-center space-x-1"
                                          >
                                            <ImageIcon className="w-3 h-3 inline mr-0.5" />
                                            <span>View Proof Photo</span>
                                          </a>
                                        </>
                                      )}
                                    </p>
                                  </div>
                                </div>
                                <div className="flex items-center space-x-2">
                                  <button
                                    onClick={() => handleRespondRevision(b.id, b.pending_price_revision.id, 'approved')}
                                    disabled={revisionRespondLoading === b.pending_price_revision.id}
                                    className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    onClick={() => handleRespondRevision(b.id, b.pending_price_revision.id, 'rejected')}
                                    disabled={revisionRespondLoading === b.pending_price_revision.id}
                                    className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs cursor-pointer disabled:opacity-50"
                                  >
                                    Reject
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}

                          {b.approved_extras?.length > 0 && (
                            <div className="w-full mt-1.5 px-3 py-1.5 rounded-xl bg-emerald-50/70 border border-emerald-200 text-[11px] text-emerald-800 flex flex-wrap items-center gap-x-2">
                              <span className="font-bold">Approved Extras:</span>
                              {b.approved_extras.map((ex) => (
                                <span key={ex.id} className="inline-flex items-center space-x-1">
                                  <span>+₹{parseFloat(ex.additional_amount).toFixed(0)} ({ex.reason})</span>
                                  {ex.proof_image_url && (
                                    <a
                                      href={resolveImageUrl(ex.proof_image_url)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-blue-700 underline font-semibold"
                                    >
                                      [Proof]
                                    </a>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}

                          {isCustomer && b.status === 'completed' && !b.review && (
                            <button
                              onClick={() => setSelectedReviewBooking(b)}
                              className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 font-bold text-xs inline-flex items-center space-x-1 cursor-pointer"
                            >
                              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                              <span>Rate Service</span>
                            </button>
                          )}

                          {isCustomer && b.status === 'completed' && b.review && (
                            b.review.is_deleted ? (
                              <span
                                className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 border border-slate-200 font-semibold text-xs inline-flex items-center space-x-1"
                                title={b.review.moderation_reason || 'Removed by admin'}
                              >
                                <AlertTriangle className="w-3.5 h-3.5 text-slate-500" />
                                <span>Review Removed</span>
                              </span>
                            ) : b.review.is_suspicious && !b.review.is_approved_by_admin ? (
                              <div className="w-full mt-1.5 px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-start space-x-2">
                                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                                <div>
                                  <span className="font-bold">Review Flagged for Admin Moderation</span>
                                  {b.review.flag_reason && (
                                    <p className="text-[11px] text-amber-700 mt-0.5">{b.review.flag_reason}</p>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-xs inline-flex items-center space-x-1">
                                <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                                <span>Reviewed ({b.review.rating}/5)</span>
                              </span>
                            )
                          )}

                          {isCustomer && b.status === 'pending' && (
                            <button
                              onClick={() => setCancellationBooking(b)}
                              disabled={actionLoading === b.id}
                              className="px-2.5 py-1.5 text-rose-600 hover:bg-rose-50 rounded-xl font-medium text-xs cursor-pointer"
                            >
                              Cancel
                            </button>
                          )}

                          {/* Report Missed Appointment: shown after appointment time has passed and not yet reported */}
                          {isCustomer && b.can_report_no_show && !b.no_show_status && (
                            <button
                              onClick={() => { setNoShowBooking(b); setNoShowReason('Provider did not arrive for scheduled appointment.'); setNoShowError(''); }}
                              className="px-2.5 py-1.5 text-orange-600 hover:bg-orange-50 border border-orange-200 rounded-xl font-medium text-[11px] inline-flex items-center space-x-1 cursor-pointer"
                              title="Report missed appointment"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Report Absence</span>
                            </button>
                          )}

                          {/* Already-reported absence badge */}
                          {isCustomer && b.no_show_status && (
                            <span className={`px-2 py-1 rounded-full text-[10px] font-bold border inline-flex items-center space-x-1 ${
                              b.no_show_status === 'confirmed'
                                ? 'bg-red-50 text-red-700 border-red-200'
                                : b.no_show_status === 'dismissed'
                                ? 'bg-slate-50 text-slate-500 border-slate-200'
                                : 'bg-orange-50 text-orange-700 border-orange-200'
                            }`}>
                              <AlertTriangle className="w-3 h-3" />
                              <span>Absence Report: {b.no_show_status}</span>
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

      </div>

      {/* Cancellation Reason Modal */}
      {cancellationBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-rose-200 animate-in fade-in duration-150">
            <div className="flex items-start justify-between pb-3 border-b border-[#e2e8f0]">
              <div className="flex items-center space-x-2 text-rose-600">
                <AlertCircle className="w-5 h-5" />
                <h3 className="text-base font-bold text-[#172033]">Cancel Appointment</h3>
              </div>
              <button
                onClick={() => setCancellationBooking(null)}
                className="text-[#475569] hover:text-[#172033] p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 mt-4 text-xs">
              <p className="text-[#475569]">
                Please let us know why you are cancelling this appointment with{' '}
                <strong className="text-[#172033]">
                  {cancellationBooking.counterpart?.full_name || 'the service pro'}
                </strong>:
              </p>

              <div className="space-y-2">
                {[
                  'Schedule conflict / Change of plans',
                  'Found alternative service provider',
                  'Issue resolved on my own',
                  'Price disagreement / Negotiating',
                  'Other reason',
                ].map((reasonOption) => (
                  <label
                    key={reasonOption}
                    className={`flex items-center space-x-2.5 p-2.5 rounded-xl border cursor-pointer transition ${
                      cancellationReason === reasonOption
                        ? 'bg-blue-50 border-blue-300 text-blue-900 font-medium'
                        : 'bg-slate-50 border-[#e2e8f0] text-[#475569] hover:border-blue-200'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancel_reason"
                      value={reasonOption}
                      checked={cancellationReason === reasonOption}
                      onChange={(e) => setCancellationReason(e.target.value)}
                      className="accent-blue-600"
                    />
                    <span>{reasonOption}</span>
                  </label>
                ))}
              </div>

              {cancellationReason === 'Other reason' && (
                <div>
                  <textarea
                    rows={2}
                    value={customReason}
                    onChange={(e) => setCustomReason(e.target.value)}
                    placeholder="Briefly describe the reason for cancellation..."
                    className="w-full p-2.5 bg-white border border-[#e2e8f0] rounded-xl text-xs text-[#172033] placeholder-slate-400 focus:outline-none focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                  />
                </div>
              )}

              <div className="flex items-center space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setCancellationBooking(null)}
                  className="flex-1 py-2.5 btn-secondary rounded-xl text-xs font-bold cursor-pointer"
                >
                  Keep Booking
                </button>
                <button
                  type="button"
                  disabled={
                    actionLoading === cancellationBooking.id ||
                    (cancellationReason === 'Other reason' && customReason.trim().length < 3)
                  }
                  onClick={() => {
                    const finalReason = cancellationReason === 'Other reason'
                      ? customReason.trim()
                      : cancellationReason;
                    handleStatusUpdate(cancellationBooking.id, 'cancelled', finalReason);
                  }}
                  className="flex-1 py-2.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-xl text-xs transition disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {actionLoading === cancellationBooking.id ? 'Cancelling...' : 'Confirm Cancellation'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* No-Show Report Modal */}
      {noShowBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-orange-200 animate-in fade-in duration-150">
            <div className="flex items-start justify-between pb-3 border-b border-[#e2e8f0]">
              <div className="flex items-center space-x-2 text-orange-600">
                <AlertTriangle className="w-5 h-5" />
                <h3 className="text-base font-bold text-[#172033]">Report Missed Appointment</h3>
              </div>
              <button
                onClick={() => setNoShowBooking(null)}
                className="text-[#475569] hover:text-[#172033] p-1.5 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleReportNoShow} className="space-y-4 mt-4 text-xs">
              <div className="p-3 bg-orange-50 rounded-xl border border-orange-200 text-orange-900 text-[11px] leading-relaxed">
                <p>
                  You are reporting that{' '}
                  <strong>{noShowBooking.counterpart?.full_name || 'the provider'}</strong>{' '}
                  did not arrive for your appointment on{' '}
                  <strong>{noShowBooking.booking_date}</strong> at{' '}
                  <strong>{noShowBooking.booking_time}</strong>.
                </p>
                <p className="mt-1.5 text-orange-700">
                  This report will be reviewed by the TrustNear admin team. False reports may result in account action.
                </p>
              </div>

              <div>
                <label className="block font-semibold text-[#475569] uppercase mb-1">
                  Reason / Additional Details
                </label>
                <textarea
                  rows={3}
                  value={noShowReason}
                  onChange={(e) => setNoShowReason(e.target.value)}
                  placeholder="Describe what happened — e.g. waited 30 minutes, provider unreachable..."
                  className="w-full p-2.5 bg-white border border-[#e2e8f0] rounded-xl text-xs text-[#172033] placeholder-slate-400 focus:outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-400"
                />
              </div>

              {noShowError && (
                <p className="text-xs text-rose-600 font-medium flex items-center space-x-1">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{noShowError}</span>
                </p>
              )}

              <div className="flex items-center space-x-3 pt-1">
                <button
                  type="button"
                  onClick={() => setNoShowBooking(null)}
                  className="flex-1 py-2.5 btn-secondary rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={noShowLoading}
                  className="flex-1 py-2.5 bg-orange-500 hover:bg-orange-600 text-white font-bold rounded-xl text-xs transition disabled:opacity-50 cursor-pointer shadow-sm"
                >
                  {noShowLoading ? 'Submitting...' : 'Submit Absence Report'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Provider Price Revision Modal */}
      {revisionModalBooking && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-3 sm:p-4 overflow-y-auto"
          onClick={() => setRevisionModalBooking(null)}
        >
          <div
            className="bg-white rounded-2xl border border-amber-200 max-w-md w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 pt-5 pb-3 border-b border-slate-100 shrink-0">
              <div>
                <h3 className="text-base font-bold text-[#172033]">Request Extra Parts / Price Revision</h3>
                <p className="text-xs text-[#475569]">
                  Booking #{revisionModalBooking.id} · Current Price: ₹{parseFloat(revisionModalBooking.agreed_price || 0).toFixed(0)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRevisionModalBooking(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRequestRevision} className="flex flex-col flex-1 min-h-0 text-xs">
              <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
                {revisionError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-medium">
                    {revisionError}
                  </div>
                )}

                <div>
                  <label className="block font-bold text-[#475569] uppercase text-[10px] mb-1">
                    Additional Amount (₹) <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="number"
                    min="1"
                    max="50000"
                    step="1"
                    required
                    value={revisionAmount}
                    onChange={(e) => setRevisionAmount(e.target.value)}
                    placeholder="e.g. 350"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm text-[#172033] focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                  {revisionAmount > 0 && (
                    <p className="text-[11px] text-emerald-700 font-semibold mt-1">
                      Proposed New Total: ₹{(parseFloat(revisionModalBooking.agreed_price || 0) + (parseFloat(revisionAmount) || 0)).toFixed(2)}
                    </p>
                  )}
                </div>

                <div>
                  <label className="block font-bold text-[#475569] uppercase text-[10px] mb-1">
                    Parts / Additional Work Reason <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={revisionReason}
                    onChange={(e) => setRevisionReason(e.target.value)}
                    placeholder="e.g. Replaced burnt 16A MCB + 2m copper wire"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-[#172033] focus:bg-white focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-[#475569] uppercase text-[10px] mb-1">
                    Proof Photo / Hardware Bill <span className="text-rose-500">*</span>
                  </label>
                  <p className="text-[11px] text-[#475569] mb-2">
                    Upload a clear photo of the faulty part, spare part MRP box, or store receipt for customer verification.
                  </p>
                  <label className="flex flex-col items-center justify-center p-3.5 border-2 border-dashed border-amber-300 rounded-xl bg-amber-50/40 hover:bg-amber-50 cursor-pointer transition">
                    <Upload className="w-5 h-5 text-amber-600 mb-1" />
                    <span className="font-semibold text-[#172033]">
                      {revisionProofFile ? revisionProofFile.name : 'Choose JPG, PNG, or WEBP proof image'}
                    </span>
                    <span className="text-[10px] text-[#475569] mt-0.5">Max 5 MB</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleRevisionProofChange}
                      className="hidden"
                    />
                  </label>
                  {revisionProofPreview && (
                    <div className="mt-2 rounded-xl overflow-hidden border border-[#e2e8f0] bg-slate-50">
                      <img
                        src={revisionProofPreview}
                        alt="Proof preview"
                        className="w-full h-36 object-cover"
                      />
                    </div>
                  )}
                </div>
              </div>

              <div className="flex space-x-2 px-6 py-4 border-t border-slate-100 bg-slate-50/70 shrink-0">
                <button
                  type="button"
                  onClick={() => setRevisionModalBooking(null)}
                  className="flex-1 py-2.5 btn-secondary rounded-xl font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={revisionLoading}
                  className="flex-1 py-2.5 btn-primary rounded-xl font-bold cursor-pointer disabled:opacity-50"
                >
                  {revisionLoading ? 'Sending...' : 'Send for Approval'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Real-Time Chat Modal */}
      {selectedChatBooking && (
        <ChatModal
          booking={selectedChatBooking}
          onClose={() => setSelectedChatBooking(null)}
        />
      )}

      {/* Review Modal */}
      {selectedReviewBooking && (
        <ReviewModal
          booking={selectedReviewBooking}
          onClose={() => setSelectedReviewBooking(null)}
          onReviewSubmitted={() => {
            fetchBookings();
          }}
        />
      )}

      {/* 1-CLICK PRINTABLE INVOICE MODAL */}
      {selectedInvoiceBooking && (
        <InvoiceModal
          booking={selectedInvoiceBooking}
          onClose={() => setSelectedInvoiceBooking(null)}
        />
      )}

      {/* DEMO PAYMENT MODAL */}
      {selectedPaymentBooking && (
        <PaymentModal
          booking={selectedPaymentBooking}
          role={user?.role}
          onClose={() => setSelectedPaymentBooking(null)}
          onPaid={fetchBookings}
        />
      )}

      {/* UNIFIED BOOKING LIFECYCLE MODAL */}
      {selectedLifecycleBookingId && (
        <BookingLifecycleModal
          bookingId={selectedLifecycleBookingId}
          userRole={user?.role}
          onClose={() => setSelectedLifecycleBookingId(null)}
          onLifecycleUpdated={() => {
            fetchBookings();
            if (isProvider) fetchProviderMetrics();
          }}
        />
      )}

    </div>
  );
};

export default Bookings;
