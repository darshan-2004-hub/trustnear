import React, { useState, useEffect, useCallback } from 'react';
import api from '../services/api';
import {
  MapPin, CheckCircle2, AlertTriangle, Clock, Search, RefreshCw, Loader2, XCircle
} from 'lucide-react';

const STATUS_BADGES = {
  verified: {
    bg: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    label: 'Verified',
    icon: CheckCircle2
  },
  failed_distance: {
    bg: 'bg-rose-50 text-rose-700 border-rose-200',
    label: 'Out of Range',
    icon: XCircle
  },
  location_unavailable: {
    bg: 'bg-amber-50 text-amber-700 border-amber-200',
    label: 'GPS Unavailable',
    icon: AlertTriangle
  },
  not_verified: {
    bg: 'bg-slate-100 text-slate-600 border-slate-200',
    label: 'Not Verified',
    icon: Clock
  }
};

export default function AdminArrivalMonitoring() {
  const [arrivals, setArrivals] = useState([]);
  const [stats, setStats] = useState({
    total_monitored: 0,
    verified_count: 0,
    unverified_count: 0,
    failed_count: 0
  });
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchArrivals = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'all') params.append('status', statusFilter);
      if (search.trim()) params.append('search', search.trim());
      const res = await api.get(`/admin/arrivals?${params.toString()}`);
      if (res.data?.success) {
        setArrivals(res.data.arrivals || []);
        if (res.data.stats) setStats(res.data.stats);
      } else {
        setError(res.data?.message || 'Failed to load arrival records.');
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load arrival verification records.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search]);

  useEffect(() => {
    fetchArrivals();
  }, [fetchArrivals]);

  const formatDist = (m) => {
    if (m === null || m === undefined) return '—';
    if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
    return `${Math.round(m)} m`;
  };

  const formatTimestamp = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString([], {
      month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });
  };

  return (
    <div className="space-y-5">
      {/* Summary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card rounded-2xl p-4 border border-emerald-200/70">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">Monitored Bookings</p>
          <p className="text-2xl font-black text-[#172033] mt-1">{stats.total_monitored}</p>
        </div>
        <div className="glass-card rounded-2xl p-4 border border-emerald-200/70">
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Arrival Verified</p>
          <p className="text-2xl font-black text-emerald-700 mt-1">{stats.verified_count}</p>
        </div>
        <div className="glass-card rounded-2xl p-4 border border-amber-200/80 bg-amber-50/40">
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Not Verified</p>
          <p className="text-2xl font-black text-amber-700 mt-1">{stats.unverified_count}</p>
        </div>
        <div className="glass-card rounded-2xl p-4 border border-rose-200/80 bg-rose-50/40">
          <p className="text-[11px] font-bold uppercase tracking-wider text-rose-700">Failed / Out of Range</p>
          <p className="text-2xl font-black text-rose-700 mt-1">{stats.failed_count}</p>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="glass-card rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {[
            { id: 'all', label: 'All Bookings' },
            { id: 'unverified', label: 'Not Verified' },
            { id: 'verified', label: 'Verified' },
            { id: 'failed', label: 'Failed Attempts' }
          ].map((f) => (
            <button
              key={f.id}
              onClick={() => setStatusFilter(f.id)}
              className={`px-3 py-1.5 rounded-xl font-bold transition cursor-pointer ${
                statusFilter === f.id
                  ? 'btn-primary text-white shadow-xs'
                  : 'bg-slate-100 text-[#475569] hover:bg-emerald-50 hover:text-emerald-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex items-center space-x-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search booking, provider, location..."
              className="pl-8 pr-3 py-1.5 bg-white border border-emerald-200 rounded-xl text-xs text-[#172033] focus:outline-none focus:border-emerald-500 w-56"
            />
          </div>
          <button
            onClick={fetchArrivals}
            className="p-2 rounded-xl bg-white border border-emerald-200 text-[#475569] hover:text-emerald-700 hover:bg-emerald-50 cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Error */}
      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
          {error}
        </div>
      )}

      {/* Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-[#475569]">
            <Loader2 className="w-5 h-5 animate-spin mr-2 text-emerald-600" />
            <span>Loading arrival verification records...</span>
          </div>
        ) : arrivals.length === 0 ? (
          <div className="text-center py-12 text-xs text-[#475569]">
            <MapPin className="w-8 h-8 text-emerald-600/50 mx-auto mb-2" />
            <p className="font-semibold text-[#172033]">No matching arrival records found.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-emerald-50/70 border-b border-emerald-100 text-[10px] font-extrabold uppercase tracking-wider text-[#475569]">
                  <th className="py-3 px-4">Booking</th>
                  <th className="py-3 px-4">Provider</th>
                  <th className="py-3 px-4">Customer / Job Location</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Verified At</th>
                  <th className="py-3 px-4">Distance</th>
                  <th className="py-3 px-4">Verification Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-emerald-100/70">
                {arrivals.map((row) => {
                  const badge = STATUS_BADGES[row.verification_status] || STATUS_BADGES.not_verified;
                  const BadgeIcon = badge.icon;
                  return (
                    <tr
                      key={row.booking_id}
                      className={`hover:bg-emerald-50/30 transition ${
                        !row.is_verified ? 'bg-amber-50/20' : ''
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="font-bold text-[#172033]">#{row.booking_id}</div>
                        <div className="text-[11px] text-[#475569]">{row.service_title}</div>
                        <div className="text-[10px] text-slate-400">
                          {row.booking_date} · {row.booking_time} ({row.booking_status})
                        </div>
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#172033]">
                        {row.provider_name}
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-[#172033] font-medium">{row.customer_address}</div>
                        <div className="text-[10px] text-[#475569]">Customer: {row.customer_name}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[10px] font-bold border ${badge.bg}`}>
                          <BadgeIcon className="w-3 h-3" />
                          <span>{badge.label}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4 text-[#475569]">
                        {formatTimestamp(row.verified_at)}
                      </td>
                      <td className="py-3 px-4 font-bold text-[#172033]">
                        {formatDist(row.distance_meters)}
                      </td>
                      <td className="py-3 px-4 text-[11px] text-[#475569]">
                        {row.verification_result}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
