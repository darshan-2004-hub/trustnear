import React, { useState, useEffect, useCallback } from 'react';
import api from '../services/api';
import {
  X,
  MapPin,
  CheckCircle2,
  Clock,
  AlertCircle,
  Upload,
  ShieldCheck,
  Briefcase,
  CreditCard,
  Star,
  RefreshCw,
  Image as ImageIcon,
  KeyRound,
} from 'lucide-react';

const API_ORIGIN = 'http://localhost:5000';

const formatDateTime = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const BookingLifecycleModal = ({
  bookingId,
  userRole,
  onClose,
  onLifecycleUpdated,
}) => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Provider completion evidence form state
  const [imageFile, setImageFile] = useState(null);
  const [description, setDescription] = useState('');
  const [submittingEvidence, setSubmittingEvidence] = useState(false);
  const [evidenceMsg, setEvidenceMsg] = useState(null);

  // Customer OTP confirmation state
  const [otp, setOtp] = useState('');
  const [confirmingOtp, setConfirmingOtp] = useState(false);
  const [resendingOtp, setResendingOtp] = useState(false);
  const [otpMsg, setOtpMsg] = useState(null);

  const isProvider = userRole === 'provider';
  const isCustomer = userRole === 'customer';

  const fetchLifecycle = useCallback(async () => {
    if (!bookingId) return;
    setLoading(true);
    setError('');
    try {
      const res = await api.get(`/bookings/${bookingId}/lifecycle`);
      if (res.data?.success) {
        setData(res.data);
      } else {
        setError(res.data?.message || 'Failed to load booking lifecycle.');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load booking details.');
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => {
    fetchLifecycle();
  }, [fetchLifecycle]);

  const handleSubmitEvidence = async (e) => {
    e.preventDefault();
    setEvidenceMsg(null);
    if (!imageFile) {
      setEvidenceMsg({ success: false, text: 'Please select an after-service photograph.' });
      return;
    }
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(imageFile.type)) {
      setEvidenceMsg({ success: false, text: 'Only JPG, PNG, or WEBP photographs are supported.' });
      return;
    }
    if (imageFile.size > 5 * 1024 * 1024) {
      setEvidenceMsg({ success: false, text: 'Photograph must be 5MB or smaller.' });
      return;
    }
    if (description.trim().length < 5) {
      setEvidenceMsg({ success: false, text: 'Please enter at least 5 characters describing the completed work.' });
      return;
    }

    const formData = new FormData();
    formData.append('image', imageFile);
    formData.append('description', description.trim());

    setSubmittingEvidence(true);
    try {
      const res = await api.post(`/bookings/${bookingId}/completion-evidence`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const deliveryNote = res.data?.otp_delivery?.message || '';
      setEvidenceMsg({
        success: true,
        text: `${res.data?.message || 'Evidence submitted.'}${deliveryNote ? ` (${deliveryNote})` : ''}`,
      });
      setImageFile(null);
      setDescription('');
      await fetchLifecycle();
      if (onLifecycleUpdated) onLifecycleUpdated();
    } catch (err) {
      setEvidenceMsg({
        success: false,
        text: err.response?.data?.message || 'Failed to submit completion evidence.',
      });
    } finally {
      setSubmittingEvidence(false);
    }
  };

  const handleConfirmOtp = async (e) => {
    e.preventDefault();
    setOtpMsg(null);
    const cleaned = otp.trim();
    if (!/^\d{6}$/.test(cleaned)) {
      setOtpMsg({ success: false, text: 'Enter the 6-digit OTP.' });
      return;
    }

    setConfirmingOtp(true);
    try {
      const res = await api.post(`/bookings/${bookingId}/confirm-completion`, { otp: cleaned });
      setOtpMsg({ success: true, text: res.data?.message || 'Completion confirmed.' });
      setOtp('');
      await fetchLifecycle();
      if (onLifecycleUpdated) onLifecycleUpdated();
    } catch (err) {
      setOtpMsg({
        success: false,
        text: err.response?.data?.message || 'OTP verification failed.',
      });
      await fetchLifecycle();
    } finally {
      setConfirmingOtp(false);
    }
  };

  const handleResendOtp = async () => {
    setOtpMsg(null);
    setResendingOtp(true);
    try {
      const res = await api.post(`/bookings/${bookingId}/resend-completion-otp`);
      setOtpMsg({
        success: Boolean(res.data?.otp_delivery?.delivered),
        text: res.data?.message || 'OTP request processed.',
      });
      await fetchLifecycle();
    } catch (err) {
      setOtpMsg({
        success: false,
        text: err.response?.data?.message || 'Could not resend OTP.',
      });
    } finally {
      setResendingOtp(false);
    }
  };

  const booking = data?.booking;
  const arrival = data?.arrival_verification;
  const evidence = data?.completion_evidence;
  const priceRevisions = data?.price_revisions || [];
  const portfolio = data?.provider_portfolio || [];
  const payment = data?.payment;
  const review = data?.review;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-3xl w-full shadow-2xl border border-[#e2e8f0] max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#e2e8f0] flex items-center justify-between bg-slate-50/70">
          <div>
            <h3 className="text-base font-extrabold text-[#172033]">
              Booking #{bookingId} — Unified Lifecycle
            </h3>
            {booking && (
              <p className="text-xs text-[#475569]">
                {booking.service_title} · {booking.service_category} · Status:{' '}
                <span className="font-bold uppercase text-[#172033]">{booking.status}</span>
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#475569] hover:bg-slate-200/70 hover:text-[#172033] cursor-pointer"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 text-xs">
          {loading ? (
            <div className="py-12 text-center text-[#475569] space-y-2">
              <RefreshCw className="w-6 h-6 animate-spin mx-auto text-emerald-600" />
              <p>Loading booking lifecycle...</p>
            </div>
          ) : error ? (
            <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 font-medium">
              {error}
            </div>
          ) : (
            <>
              {/* 1. Booking, Provider & Customer Summary */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl border border-[#e2e8f0] bg-slate-50/60 space-y-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 block">
                    Service & Location
                  </span>
                  <p className="font-bold text-sm text-[#172033]">{booking.service_title}</p>
                  <p className="text-[#475569]">
                    {booking.booking_date} · {booking.booking_time}
                    {booking.end_time ? ` – ${booking.end_time}` : ''}
                  </p>
                  <p className="text-[#172033] flex items-center space-x-1">
                    <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>{booking.customer_address}</span>
                  </p>
                  <p className="font-bold text-[#172033]">
                    Agreed Fee: ₹{booking.agreed_price ?? '—'}
                  </p>
                </div>

                <div className="p-4 rounded-2xl border border-[#e2e8f0] bg-slate-50/60 space-y-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 block">
                    {isProvider ? 'Customer' : 'Assigned Provider'}
                  </span>
                  {isProvider ? (
                    <>
                      <p className="font-bold text-sm text-[#172033]">{data.customer.full_name}</p>
                      <p className="text-[#475569]">
                        {data.customer.contact_permitted
                          ? data.customer.phone || data.customer.email || 'No contact info'
                          : 'Contact details unlock after acceptance'}
                      </p>
                    </>
                  ) : (
                    <>
                      <p className="font-bold text-sm text-[#172033]">{data.provider.full_name}</p>
                      <p className="text-blue-700 font-semibold">{data.provider.service_category}</p>
                      <p className="text-[#475569]">
                        {data.provider.experience_years ? `${data.provider.experience_years} yrs exp · ` : ''}
                        {data.provider.verification_status === 'verified' ? 'Verified Provider' : 'Provider'}
                      </p>
                      <p className="text-[#475569]">
                        {data.provider.contact_permitted
                          ? data.provider.phone || data.provider.email || 'No contact info'
                          : 'Contact details unlock after acceptance'}
                      </p>
                    </>
                  )}
                </div>
              </div>

              {/* 2. GPS Arrival Verification */}
              <div className="p-4 rounded-2xl border border-[#e2e8f0] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#172033] flex items-center space-x-1.5">
                    <MapPin className="w-4 h-4 text-teal-600" />
                    <span>GPS Arrival Verification</span>
                  </span>
                  {arrival?.is_verified ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-[11px] inline-flex items-center space-x-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Verified</span>
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold text-[11px] inline-flex items-center space-x-1">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{arrival?.verification_status || 'Not Verified'}</span>
                    </span>
                  )}
                </div>
                {arrival ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-[#475569] bg-slate-50 p-3 rounded-xl">
                    <div>
                      <span className="font-semibold text-[#172033] block">Distance</span>
                      {arrival.distance_meters != null
                        ? `${Math.round(arrival.distance_meters)}m (limit ${Math.round(arrival.threshold_meters || 500)}m)`
                        : '—'}
                    </div>
                    <div>
                      <span className="font-semibold text-[#172033] block">Verified At</span>
                      {formatDateTime(arrival.verified_at)}
                    </div>
                    <div>
                      <span className="font-semibold text-[#172033] block">Notes</span>
                      {arrival.notes || '—'}
                    </div>
                  </div>
                ) : (
                  <p className="text-[#475569]">No arrival verification recorded for this booking yet.</p>
                )}
              </div>

              {/* 3. Completion Evidence & Customer OTP Confirmation */}
              <div className="p-4 rounded-2xl border border-[#e2e8f0] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#172033] flex items-center space-x-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    <span>Current Booking Completion Evidence & Confirmation</span>
                  </span>
                  {evidence?.customer_confirmed ? (
                    <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold text-[11px]">
                      Customer Confirmed
                    </span>
                  ) : evidence ? (
                    <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-bold text-[11px]">
                      Awaiting Customer OTP
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 border border-slate-200 font-bold text-[11px]">
                      Not Submitted
                    </span>
                  )}
                </div>

                {/* Provider submission form when in_progress & no evidence yet */}
                {isProvider && booking.status === 'in_progress' && !evidence && (
                  <form onSubmit={handleSubmitEvidence} className="space-y-3 bg-slate-50 p-4 rounded-xl border border-[#e2e8f0]">
                    <p className="text-[#475569] font-medium">
                      Upload one after-service photograph and describe the completed work. Submitting evidence will generate a 6-digit OTP for the customer to confirm completion.
                    </p>
                    <div>
                      <label className="block font-bold text-[#172033] mb-1">
                        After-Service Photograph (JPG, PNG, WEBP, max 5MB)
                      </label>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => setImageFile(e.target.files?.[0] || null)}
                        className="block w-full text-xs text-[#475569] file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border file:border-emerald-200 file:bg-emerald-50 file:text-emerald-700 file:font-bold cursor-pointer"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-[#172033] mb-1">
                        Work-Completion Description
                      </label>
                      <textarea
                        rows={3}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="Describe the work completed, parts replaced, or safety checks performed..."
                        className="w-full rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-xs text-[#172033] focus:outline-none focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                    {evidenceMsg && (
                      <div
                        className={`p-2.5 rounded-xl border text-[11px] font-medium ${
                          evidenceMsg.success
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-rose-50 border-rose-200 text-rose-700'
                        }`}
                      >
                        {evidenceMsg.text}
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={submittingEvidence}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs inline-flex items-center space-x-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{submittingEvidence ? 'Submitting...' : 'Submit Completion Evidence'}</span>
                    </button>
                  </form>
                )}

                {/* Display submitted evidence */}
                {evidence && (
                  <div className="bg-slate-50 p-3.5 rounded-xl border border-[#e2e8f0] space-y-3">
                    <div className="flex flex-col sm:flex-row gap-3">
                      <a
                        href={`${API_ORIGIN}${evidence.evidence_image_url}`}
                        target="_blank"
                        rel="noreferrer"
                        className="shrink-0"
                      >
                        <img
                          src={`${API_ORIGIN}${evidence.evidence_image_url}`}
                          alt="After-service completion evidence"
                          className="w-36 h-28 object-cover rounded-xl border border-[#e2e8f0] bg-white"
                        />
                      </a>
                      <div className="space-y-1 flex-1">
                        <span className="text-[10px] font-bold uppercase text-emerald-700 block">
                          After-Service Evidence (Current Booking)
                        </span>
                        <p className="text-[#172033] font-medium">{evidence.completion_description}</p>
                        <p className="text-[11px] text-[#475569]">
                          Submitted: {formatDateTime(evidence.evidence_submitted_at)}
                        </p>
                        {evidence.customer_confirmed && (
                          <p className="text-[11px] text-emerald-700 font-bold">
                            Confirmed by Customer: {formatDateTime(evidence.customer_confirmed_at)}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Customer OTP Confirmation Form */}
                    {isCustomer && !evidence.customer_confirmed && (
                      <div className="pt-3 border-t border-[#e2e8f0] space-y-2.5">
                        <div className="flex items-center space-x-1.5 font-bold text-[#172033]">
                          <KeyRound className="w-4 h-4 text-blue-600" />
                          <span>Customer OTP Confirmation</span>
                        </div>

                        {evidence.in_app_otp ? (
                          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 block">
                                Your In-App Completion OTP (Valid 5 min)
                              </span>
                              <span className="text-lg font-black tracking-[0.25em] text-[#172033]">
                                {evidence.in_app_otp}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setOtp(evidence.in_app_otp)}
                              className="px-3 py-1.5 rounded-lg bg-white border border-blue-300 text-blue-700 hover:bg-blue-100 font-bold text-[11px] cursor-pointer"
                            >
                              Fill OTP
                            </button>
                          </div>
                        ) : (
                          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] flex items-start space-x-1.5">
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <span>
                              No active OTP is currently available (it may have expired). Click Resend OTP to generate a new 6-digit code.
                            </span>
                          </div>
                        )}

                        <p className="text-[11px] text-[#475569]">
                          Enter the 6-digit OTP above to confirm completion (
                          {Math.max(0, (evidence.otp_max_attempts || 5) - (evidence.otp_attempts || 0))} attempts left).
                        </p>

                        <form onSubmit={handleConfirmOtp} className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            maxLength={6}
                            value={otp}
                            onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                            placeholder="6-digit OTP"
                            className="w-36 rounded-xl border border-[#e2e8f0] bg-white px-3 py-2 text-xs font-bold tracking-widest text-[#172033] focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                          <button
                            type="submit"
                            disabled={confirmingOtp}
                            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
                          >
                            {confirmingOtp ? 'Verifying...' : 'Confirm Completion'}
                          </button>
                          <button
                            type="button"
                            onClick={handleResendOtp}
                            disabled={resendingOtp}
                            className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#172033] font-bold text-xs cursor-pointer disabled:opacity-50"
                          >
                            {resendingOtp ? 'Sending...' : 'Resend OTP'}
                          </button>
                        </form>

                        {otpMsg && (
                          <div
                            className={`p-2.5 rounded-xl border text-[11px] font-medium ${
                              otpMsg.success
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-rose-50 border-rose-200 text-rose-700'
                            }`}
                          >
                            {otpMsg.text}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {!evidence && !(isProvider && booking.status === 'in_progress') && (
                  <p className="text-[#475569]">
                    Completion evidence can be submitted once the job is in progress.
                  </p>
                )}
              </div>

              {/* Price Revisions & Supporting Proof */}
              {priceRevisions.length > 0 && (
                <div className="p-4 rounded-2xl border border-[#e2e8f0] space-y-2.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#172033] flex items-center space-x-1.5">
                    <ImageIcon className="w-4 h-4 text-amber-600" />
                    <span>Price Revisions & Proof Evidence</span>
                  </span>
                  <div className="space-y-2.5">
                    {priceRevisions.map((rev) => (
                      <div key={rev.id} className="p-3 rounded-xl bg-slate-50 border border-[#e2e8f0] flex flex-col sm:flex-row gap-3 items-start">
                        {rev.proof_image_url && (
                          <a
                            href={rev.proof_image_url.startsWith('http') ? rev.proof_image_url : `${API_ORIGIN}${rev.proof_image_url}`}
                            target="_blank"
                            rel="noreferrer"
                            className="shrink-0 block rounded-lg overflow-hidden border border-[#e2e8f0] bg-white hover:opacity-90"
                            title="Open proof image"
                          >
                            <img
                              src={rev.proof_image_url.startsWith('http') ? rev.proof_image_url : `${API_ORIGIN}${rev.proof_image_url}`}
                              alt={`Revision #${rev.id} proof`}
                              className="w-20 h-20 object-cover"
                            />
                          </a>
                        )}
                        <div className="flex-1 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-[#172033]">
                              +₹{parseFloat(rev.additional_amount || 0).toFixed(0)} (Total: ₹{parseFloat(rev.proposed_total || 0).toFixed(0)})
                            </span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                              rev.status === 'approved'
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : rev.status === 'rejected'
                                ? 'bg-rose-50 text-rose-700 border-rose-200'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}>
                              {rev.status}
                            </span>
                          </div>
                          <p className="text-[#475569]">{rev.reason}</p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 4. Provider Portfolio Showcase (Previous Work Only) */}
              {!isProvider && (
                <div className="p-4 rounded-2xl border border-[#e2e8f0] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#172033] flex items-center space-x-1.5">
                      <Briefcase className="w-4 h-4 text-indigo-600" />
                      <span>Provider Portfolio (Previous Showcase Work)</span>
                    </span>
                    <span className="text-[10px] font-semibold text-[#475569]">
                      Background showcase only — not proof of this booking
                    </span>
                  </div>
                  {portfolio.length === 0 ? (
                    <p className="text-[#475569]">No public portfolio entries listed for this provider.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {portfolio.map((item) => (
                        <div key={item.id} className="p-2.5 rounded-xl bg-slate-50 border border-[#e2e8f0] flex items-start space-x-2.5">
                          {item.after_image_url ? (
                            <img
                              src={`${API_ORIGIN}${item.after_image_url}`}
                              alt={item.title}
                              className="w-14 h-14 rounded-lg object-cover border border-[#e2e8f0] shrink-0"
                            />
                          ) : (
                            <div className="w-14 h-14 rounded-lg bg-slate-200 flex items-center justify-center shrink-0">
                              <ImageIcon className="w-5 h-5 text-slate-400" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="font-bold text-[#172033] truncate">{item.title}</p>
                            <p className="text-[10px] text-indigo-700 font-semibold">{item.service_category}</p>
                            <p className="text-[11px] text-[#475569] line-clamp-2">{item.description}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 5. Payment & Review Summary */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-3.5 rounded-2xl border border-[#e2e8f0] space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#475569] flex items-center space-x-1">
                    <CreditCard className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Payment Status (20/80)</span>
                  </span>
                  {payment ? (
                    <>
                      <p className="font-bold text-[#172033] uppercase">{payment.payment_status}</p>
                      <p className="text-[11px] text-[#475569]">
                        Paid: ₹{payment.amount_paid} / ₹{payment.total_amount}
                      </p>
                    </>
                  ) : (
                    <p className="text-[#475569]">No payment recorded yet.</p>
                  )}
                </div>

                <div className="p-3.5 rounded-2xl border border-[#e2e8f0] space-y-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#475569] flex items-center space-x-1">
                    <Star className="w-3.5 h-3.5 text-amber-500" />
                    <span>Customer Review</span>
                  </span>
                  {review ? (
                    <>
                      <p className="font-bold text-amber-600">★ {review.rating}/5</p>
                      <p className="text-[11px] text-[#475569] line-clamp-2">"{review.review_text}"</p>
                    </>
                  ) : (
                    <p className="text-[#475569]">No review submitted yet.</p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-[#e2e8f0] bg-slate-50/70 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-200/80 hover:bg-slate-300/80 text-[#172033] font-bold text-xs cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default BookingLifecycleModal;
