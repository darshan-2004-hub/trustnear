import math
import os
import secrets
from datetime import datetime, timezone, timedelta, time
from flask import Blueprint, request, jsonify, current_app
from werkzeug.security import generate_password_hash, check_password_hash
from config import Config
from models.schema_models import (
  db, User, Booking, ProviderProfile, Message,
  ProviderAvailability, ProviderNoShow, ArrivalVerification,
  ProviderPortfolio, BookingCompletionRecord, Payment, Review,
  PriceRevision
)
from routes.auth_routes import token_required
from routes.payment_routes import _get_or_create_payment
from ml.recalculator import recalculate_provider_trust
from ml.price_estimator import price_estimator
from utils.upload_helpers import validate_and_save_image
from utils.email_service import send_completion_otp_email
from utils.otp_crypto import encrypt_otp, decrypt_otp

booking_bp = Blueprint('booking_bp', __name__)

IST = timezone(timedelta(hours=5, minutes=30))
COMPLETION_UPLOAD_DIR = os.path.join(
  os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
  'uploads',
  'completion'
)
PRICE_REVISION_UPLOAD_DIR = os.path.join(
  os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
  'uploads',
  'price_revisions'
)


def _haversine_meters(lat1, lon1, lat2, lon2):
  """Calculate great-circle distance in meters between two WGS84 coordinates."""
  r = 6371000.0
  phi1, phi2 = math.radians(lat1), math.radians(lat2)
  d_phi = math.radians(lat2 - lat1)
  d_lambda = math.radians(lon2 - lon1)
  a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(d_lambda / 2.0) ** 2
  return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))

VALID_STATUS_TRANSITIONS = {
  'pending': ['accepted', 'cancelled'],
  'accepted': ['in_progress', 'cancelled'],
  'in_progress': ['completed', 'cancelled'],
  'completed': [],
  'cancelled': []
}

@booking_bp.route('', methods=['POST'])
@token_required
def create_booking(current_user):
  if current_user.role != 'customer':
    return jsonify({'success': False, 'message': 'Only registered customers can book service providers.'}), 403

  if getattr(current_user, 'account_status', 'active') == 'suspended':
    return jsonify({'success': False, 'message': 'Your account is currently suspended. You cannot create new service bookings.'}), 403
  if getattr(current_user, 'account_status', 'active') == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  data = request.get_json() or {}
  provider_id = data.get('provider_id')
  service_title = data.get('service_title', '').strip()
  service_category = data.get('service_category', '').strip()
  booking_date_str = data.get('booking_date', '').strip()
  booking_time_str = data.get('booking_time', '').strip()
  end_time_str = data.get('end_time', '').strip()
  customer_address = data.get('customer_address', '').strip()
  agreed_price = data.get('agreed_price')
  lat = data.get('customer_latitude')
  lon = data.get('customer_longitude')

  if not provider_id or not service_title or not service_category or not booking_date_str or not booking_time_str or not customer_address:
    return jsonify({'success': False, 'message': 'Missing required booking fields.'}), 400

  provider = User.query.filter_by(id=provider_id, role='provider').first()
  if not provider:
    return jsonify({'success': False, 'message': 'Selected provider does not exist.'}), 404

  if getattr(provider, 'account_status', 'active') == 'suspended':
    return jsonify({'success': False, 'message': 'This service provider is currently suspended and cannot accept new bookings.'}), 400
  if getattr(provider, 'account_status', 'active') == 'deleted':
    return jsonify({'success': False, 'message': 'Selected provider is inactive.'}), 400

  profile = ProviderProfile.query.filter_by(user_id=provider.id).first()
  if not profile:
    return jsonify({'success': False, 'message': 'Provider profile does not exist.'}), 404

  if profile.verification_status != 'verified':
    return jsonify({
      'success': False,
      'message': f'Cannot book this provider. Provider verification status is currently "{profile.verification_status}".'
    }), 400

  if not profile.is_available:
    return jsonify({
      'success': False,
      'message': 'This provider is currently marked as unavailable for new bookings.'
    }), 400

  try:
    b_date = datetime.strptime(booking_date_str, '%Y-%m-%d').date()
    b_time = datetime.strptime(booking_time_str, '%H:%M').time()
  except ValueError:
    return jsonify({'success': False, 'message': 'Invalid date format (use YYYY-MM-DD) or time format (use HH:MM).'}), 400

  # Check provider availability settings
  avail = ProviderAvailability.query.filter_by(provider_id=provider.id).first()
  slot_duration = avail.slot_duration_minutes if avail else 60

  if end_time_str:
    try:
      b_end_time = datetime.strptime(end_time_str, '%H:%M').time()
    except ValueError:
      return jsonify({'success': False, 'message': 'Invalid end_time format (use HH:MM).'}), 400
    if b_end_time <= b_time:
      return jsonify({'success': False, 'message': 'End time must be later than start time on the same day.'}), 400
  else:
    end_dt = datetime.combine(b_date, b_time) + timedelta(minutes=slot_duration)
    if end_dt.date() != b_date:
      return jsonify({'success': False, 'message': 'Appointment slot cannot extend past midnight.'}), 400
    b_end_time = end_dt.time()

  # Validation: No booking in the past and within 180-day scheduling window
  now_ist = datetime.now(IST)
  today_ist = now_ist.date()
  slot_start_dt = datetime.combine(b_date, b_time)
  if b_date < today_ist or (b_date == today_ist and b_time <= now_ist.time()):
    return jsonify({'success': False, 'message': 'Cannot book an appointment slot in the past.'}), 400
  if b_date > today_ist + timedelta(days=180):
    return jsonify({'success': False, 'message': 'Bookings can only be scheduled up to 180 days in advance.'}), 400

  # Validation: Agreed price (optional; if provided, must fall within Fair Market Benchmark)
  parsed_price = None
  if agreed_price is not None and str(agreed_price).strip() != '':
    try:
      parsed_price = float(agreed_price)
    except (TypeError, ValueError):
      return jsonify({'success': False, 'message': 'Invalid agreed_price format.'}), 400
    if math.isnan(parsed_price) or math.isinf(parsed_price) or parsed_price <= 0 or parsed_price > 500000:
      return jsonify({'success': False, 'message': 'Agreed price must be between ₹1 and ₹500,000.'}), 400
    parsed_price = round(parsed_price, 2)
    benchmark = price_estimator.estimate_price_range(
      category=service_category,
      duration_hours=1.5,
      is_emergency=False
    )
    min_fair = benchmark['fair_range_min']
    max_fair = benchmark['fair_range_max']
    if parsed_price < min_fair or parsed_price > max_fair:
      return jsonify({
        'success': False,
        'message': f'Estimated initial fee must be between ₹{min_fair} and ₹{max_fair} (Fair Market Benchmark for {service_category}).'
      }), 400

  # Availability rules validation
  if avail:
    if not avail.is_accepting_bookings:
      return jsonify({'success': False, 'message': 'This provider is currently not accepting new bookings.'}), 400

    day_name = b_date.strftime('%A')
    if avail.working_days is not None and day_name not in avail.working_days:
      return jsonify({'success': False, 'message': f'Provider does not operate on {day_name}s.'}), 400

    if avail.unavailable_dates and booking_date_str in avail.unavailable_dates:
      return jsonify({'success': False, 'message': 'Provider has marked this date as unavailable.'}), 400

    if b_time < avail.daily_start_time or b_end_time > avail.daily_end_time:
      return jsonify({'success': False, 'message': 'Requested appointment slot is outside provider operating hours.'}), 400

  try:
    # Atomic Slot Reservation:
    # 1. Lock the provider's user record (which ALWAYS exists) using SELECT FOR UPDATE.
    # This serializes concurrent booking requests for this provider at the DB engine level,
    # preventing race conditions when zero bookings currently exist for this date.
    try:
      _ = User.query.filter_by(id=provider.id).with_for_update().first()
    except Exception:
      # In-memory SQLite during local mock tests may ignore with_for_update safely
      pass

    # 2. Query any existing bookings for this provider on this date using with_for_update()
    # In MySQL REPEATABLE READ, a locking read breaks through consistent read snapshots
    # to guarantee visibility of recently committed bookings across concurrent requests.
    overlapping_bookings = Booking.query.filter(
      Booking.provider_id == provider.id,
      Booking.booking_date == b_date,
      Booking.status.in_(['pending', 'accepted', 'in_progress'])
    ).with_for_update().all()

    for ob in overlapping_bookings:
      ob_start = ob.booking_time
      ob_end = ob.end_time if ob.end_time else (datetime.combine(b_date, ob.booking_time) + timedelta(minutes=slot_duration)).time()

      # Overlap: (b_time < ob_end) and (b_end_time > ob_start)
      if (b_time < ob_end) and (b_end_time > ob_start):
        db.session.rollback()
        return jsonify({
          'success': False,
          'message': 'This appointment slot was just reserved by another customer or is no longer available. Please select another slot.'
        }), 409

    new_booking = Booking(
      customer_id=current_user.id,
      provider_id=provider.id,
      service_title=service_title,
      service_category=service_category,
      booking_date=b_date,
      booking_time=b_time,
      end_time=b_end_time,
      customer_address=customer_address,
      customer_latitude=lat,
      customer_longitude=lon,
      agreed_price=parsed_price,
      status='pending'
    )
    db.session.add(new_booking)
    db.session.commit()

    return jsonify({
      'success': True,
      'message': 'Booking request submitted successfully.',
      'booking_id': new_booking.id,
      'status': new_booking.status,
      'booking_date': new_booking.booking_date.isoformat(),
      'booking_time': new_booking.booking_time.strftime('%H:%M'),
      'end_time': new_booking.end_time.strftime('%H:%M') if new_booking.end_time else None
    }), 201

  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('', methods=['GET'])
@token_required
def get_user_bookings(current_user):
  if current_user.role not in ['customer', 'provider']:
    return jsonify({'success': False, 'message': 'Forbidden: Only customers and providers can access personal bookings.'}), 403

  status_filter = request.args.get('status')

  if current_user.role == 'customer':
    query = db.session.query(Booking, User)\
      .join(User, Booking.provider_id == User.id)\
      .filter(Booking.customer_id == current_user.id)
  else:  # provider
    query = db.session.query(Booking, User)\
      .join(User, Booking.customer_id == User.id)\
      .filter(Booking.provider_id == current_user.id)

  if status_filter:
    query = query.filter(Booking.status == status_filter)

  results = query.order_by(Booking.created_at.desc()).all()
  now_ist_dt = datetime.now(IST).replace(tzinfo=None)

  bookings_data = []
  for booking, counterpart in results:
    # Calculate unread messages intended for this specific logged-in user
    unread_count = Message.query.filter_by(
      booking_id=booking.id,
      receiver_id=current_user.id,
      is_read=False
    ).count()

    # Direct contact details are shared only for confirmed / active / completed bookings
    contact_permitted = booking.status in ['accepted', 'in_progress', 'completed']

    # Check if appointment is overdue for no-show reporting
    apt_datetime = datetime.combine(booking.booking_date, booking.booking_time)
    is_overdue = apt_datetime < now_ist_dt
    no_show = ProviderNoShow.query.filter_by(booking_id=booking.id).first()
    can_report_no_show = (
      current_user.role == 'customer' and
      booking.status in ['accepted', 'in_progress', 'pending'] and
      is_overdue and
      no_show is None
    )

    arrival_verif = ArrivalVerification.query.filter_by(booking_id=booking.id).first()
    completion_rec = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
    review_rec = Review.query.filter_by(booking_id=booking.id).first()
    if current_user.role == 'provider' and review_rec and (not review_rec.is_approved_by_admin or review_rec.is_deleted):
      serialized_review = None
    else:
      serialized_review = review_rec.to_dict() if review_rec else None
    revisions = PriceRevision.query.filter_by(booking_id=booking.id).order_by(PriceRevision.created_at.asc()).all()
    rev_dicts = [r.to_dict() for r in revisions]
    pending_rev = next((r for r in rev_dicts if r['status'] == 'pending'), None)
    approved_extras = [r for r in rev_dicts if r['status'] == 'approved']
    initial_agreed_price = (
      float(revisions[0].original_price)
      if revisions
      else (float(booking.agreed_price) if booking.agreed_price else None)
    )

    bookings_data.append({
      'id': booking.id,
      'service_title': booking.service_title,
      'service_category': booking.service_category,
      'booking_date': booking.booking_date.isoformat(),
      'booking_time': booking.booking_time.strftime('%H:%M'),
      'end_time': booking.end_time.strftime('%H:%M') if booking.end_time else None,
      'customer_address': booking.customer_address,
      'agreed_price': float(booking.agreed_price) if booking.agreed_price else None,
      'initial_agreed_price': initial_agreed_price,
      'price_revisions': rev_dicts,
      'pending_price_revision': pending_rev,
      'approved_extras': approved_extras,
      'status': booking.status,
      'cancellation_reason': booking.cancellation_reason,
      'cancelled_by': booking.cancelled_by,
      'can_report_no_show': can_report_no_show,
      'no_show_status': no_show.status if no_show else None,
      'arrival_verification': arrival_verif.to_public_summary() if arrival_verif else None,
      'completion_record': completion_rec.to_public_summary() if completion_rec else None,
      'review': serialized_review,
      'unread_count': unread_count,
      'created_at': booking.created_at.isoformat(),
      'counterpart': {
        'id': counterpart.id,
        'full_name': counterpart.full_name,
        'email': counterpart.email if contact_permitted else None,
        'phone': counterpart.phone if contact_permitted else None,
        'role': counterpart.role,
        'contact_permitted': contact_permitted
      }
    })

  return jsonify({
    'success': True,
    'count': len(bookings_data),
    'bookings': bookings_data
  }), 200


@booking_bp.route('/<int:booking_id>/status', methods=['PATCH'])
@token_required
def update_booking_status(current_user, booking_id):
  if current_user.role not in ['customer', 'provider']:
    return jsonify({'success': False, 'message': 'Forbidden: Role not permitted for this endpoint.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if current_user.id not in [booking.customer_id, booking.provider_id]:
    return jsonify({'success': False, 'message': 'You are not authorized to update this booking.'}), 403

  # Suspended/deleted users may not modify bookings
  if current_user.role == 'customer':
    if getattr(current_user, 'account_status', 'active') == 'suspended':
      return jsonify({'success': False, 'message': 'Your account is suspended. You cannot modify bookings.'}), 403
    if getattr(current_user, 'account_status', 'active') == 'deleted':
      return jsonify({'success': False, 'message': 'Account is inactive.'}), 403
  elif current_user.role == 'provider':
    if getattr(current_user, 'account_status', 'active') == 'suspended':
      return jsonify({'success': False, 'message': 'Your provider account is suspended. You cannot accept or modify bookings.'}), 403
    if getattr(current_user, 'account_status', 'active') == 'deleted':
      return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  data = request.get_json() or {}
  new_status = data.get('status', '').strip().lower()
  cancellation_reason = data.get('cancellation_reason', '').strip()

  if new_status not in VALID_STATUS_TRANSITIONS.get(booking.status, []):
    return jsonify({
      'success': False,
      'message': f"Cannot transition booking from '{booking.status}' to '{new_status}'."
    }), 400

  if new_status in ['accepted', 'in_progress', 'completed'] and current_user.id != booking.provider_id:
    return jsonify({'success': False, 'message': 'Only the service provider can accept, start, or complete this job.'}), 403

  if new_status == 'completed':
    completion_rec = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
    if not completion_rec or not completion_rec.customer_confirmed:
      return jsonify({
        'success': False,
        'message': 'Submit completion evidence and complete customer OTP confirmation before marking this booking completed.'
      }), 400

  try:
    booking.status = new_status
    if new_status == 'cancelled':
      booking.cancelled_by = current_user.id
      booking.cancellation_reason = (cancellation_reason[:255] if cancellation_reason else f"Cancelled by {current_user.role}")

    db.session.commit()

    # Dynamically recalculate provider trust metrics upon job completion or cancellation
    if new_status in ['completed', 'cancelled']:
      try:
        recalculate_provider_trust(booking.provider_id)
      except Exception as recalc_err:
        print(f"[TrustRecalculator] Post-booking update notice: {recalc_err}")

    return jsonify({
      'success': True,
      'message': f"Booking status updated to '{new_status}'.",
      'status': booking.status
    }), 200

  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('/<int:booking_id>/messages', methods=['GET'])
@token_required
def get_booking_messages(current_user, booking_id):
  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if current_user.id not in [booking.customer_id, booking.provider_id]:
    return jsonify({'success': False, 'message': 'Not authorized to view messages for this booking.'}), 403

  messages = Message.query.filter_by(booking_id=booking_id).order_by(Message.sent_at.asc()).all()

  messages_data = [{
    'id': m.id,
    'sender_id': m.sender_id,
    'receiver_id': m.receiver_id,
    'content': m.content,
    'is_read': m.is_read,
    'sent_at': m.sent_at.isoformat()
  } for m in messages]

  return jsonify({
    'success': True,
    'count': len(messages_data),
    'messages': messages_data
  }), 200


@booking_bp.route('/<int:booking_id>/messages/read', methods=['PATCH'])
@token_required
def mark_messages_as_read(current_user, booking_id):
  """
  Marks all unread messages received by the current user in this booking as READ.
  """
  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if current_user.id not in [booking.customer_id, booking.provider_id]:
    return jsonify({'success': False, 'message': 'Not authorized to update messages for this booking.'}), 403

  try:
    Message.query.filter_by(
      booking_id=booking_id,
      receiver_id=current_user.id,
      is_read=False
    ).update({'is_read': True})

    db.session.commit()
    return jsonify({'success': True, 'message': 'Messages marked as read.'}), 200
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': str(e)}), 500


@booking_bp.route('/<int:booking_id>/report-no-show', methods=['POST'])
@token_required
def report_booking_no_show(current_user, booking_id):
  """
  Allows a customer to report a no-show if a scheduled booking was not fulfilled
  and the scheduled appointment time has passed.
  """
  if current_user.role != 'customer':
    return jsonify({'success': False, 'message': 'Forbidden: Only customers can report missed appointments.'}), 403

  if getattr(current_user, 'account_status', 'active') == 'suspended':
    return jsonify({'success': False, 'message': 'Your account is suspended. You cannot submit missed appointment reports.'}), 403
  if getattr(current_user, 'account_status', 'active') == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.customer_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the customer for this booking.'}), 403

  if booking.status == 'completed':
    return jsonify({'success': False, 'message': 'Cannot report a missed appointment for a completed booking.'}), 400

  now_ist_dt = datetime.now(IST).replace(tzinfo=None)
  apt_datetime = datetime.combine(booking.booking_date, booking.booking_time)
  if apt_datetime >= now_ist_dt:
    return jsonify({'success': False, 'message': 'Cannot report a missed appointment before the scheduled appointment time.'}), 400

  existing_report = ProviderNoShow.query.filter_by(booking_id=booking.id).first()
  if existing_report:
    return jsonify({'success': False, 'message': 'A missed appointment report has already been submitted for this booking.'}), 400

  data = request.get_json() or {}
  raw_reason = data.get('reason')
  reason = (raw_reason or '').strip() if raw_reason is not None else ''
  if raw_reason is not None and len(reason) < 3:
    return jsonify({'success': False, 'message': 'Please provide a clear reason (at least 3 characters).'}), 400
  if len(reason) > 500:
    return jsonify({'success': False, 'message': 'Reason must be 500 characters or fewer.'}), 400
  if not reason:
    reason = 'Provider did not arrive for scheduled appointment.'

  try:
    report = ProviderNoShow(
      booking_id=booking.id,
      customer_id=current_user.id,
      provider_id=booking.provider_id,
      reason=reason,
      status='reported'
    )
    db.session.add(report)
    db.session.commit()

    return jsonify({
      'success': True,
      'message': 'Missed appointment report submitted successfully for administrative review.',
      'report': report.to_dict()
    }), 201
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('/<int:booking_id>/verify-arrival', methods=['POST'])
@token_required
def verify_booking_arrival(current_user, booking_id):
  """
  Booking-specific GPS arrival verification for the assigned provider.
  Compares provider's live coordinates against the booking's service location
  using a configurable distance threshold.
  """
  if current_user.role != 'provider':
    return jsonify({'success': False, 'message': 'Forbidden: Only assigned service providers can verify arrival.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status == 'suspended':
    return jsonify({'success': False, 'message': 'Your provider account is suspended.'}), 403
  if acct_status == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.provider_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the assigned provider for this booking.'}), 403

  if booking.status != 'accepted':
    return jsonify({
      'success': False,
      'message': 'Arrival verification is only available when the booking is in accepted status.'
    }), 400

  existing = ArrivalVerification.query.filter_by(booking_id=booking.id).first()
  if existing and existing.is_verified:
    return jsonify({
      'success': False,
      'message': 'Arrival has already been verified for this booking.',
      'arrival_verification': existing.to_public_summary()
    }), 409

  # Enforce approaching scheduled service window (2 hours before to 4 hours after scheduled time in IST)
  now_ist_dt = datetime.now(IST).replace(tzinfo=None)
  apt_datetime = datetime.combine(booking.booking_date, booking.booking_time)
  if now_ist_dt < apt_datetime - timedelta(hours=2):
    return jsonify({
      'success': False,
      'message': 'Arrival verification opens 2 hours before the scheduled appointment time.'
    }), 400
  if now_ist_dt > apt_datetime + timedelta(hours=4):
    return jsonify({
      'success': False,
      'message': 'The arrival verification window for this appointment has expired.'
    }), 400

  data = request.get_json(silent=True) or {}
  try:
    prov_lat = float(data.get('latitude'))
    prov_lon = float(data.get('longitude'))
  except (TypeError, ValueError):
    return jsonify({'success': False, 'message': 'Valid GPS latitude and longitude are required.'}), 400

  if (
    math.isnan(prov_lat) or math.isnan(prov_lon) or
    not (-90.0 <= prov_lat <= 90.0) or
    not (-180.0 <= prov_lon <= 180.0) or
    (prov_lat == 0.0 and prov_lon == 0.0)
  ):
    return jsonify({'success': False, 'message': 'Invalid or inaccurate GPS coordinates provided.'}), 400

  threshold_m = float(current_app.config.get('ARRIVAL_VERIFICATION_THRESHOLD_METERS', Config.ARRIVAL_VERIFICATION_THRESHOLD_METERS))

  try:
    if existing is None:
      existing = ArrivalVerification(
        booking_id=booking.id,
        provider_id=current_user.id,
        threshold_meters=threshold_m
      )
      db.session.add(existing)

    existing.provider_latitude = prov_lat
    existing.provider_longitude = prov_lon
    existing.threshold_meters = threshold_m

    if booking.customer_latitude is None or booking.customer_longitude is None:
      existing.service_latitude = None
      existing.service_longitude = None
      existing.distance_meters = None
      existing.verification_status = 'location_unavailable'
      existing.is_verified = False
      existing.verified_at = None
      existing.notes = 'Service location GPS coordinates are not recorded on this booking.'
      db.session.commit()
      return jsonify({
        'success': False,
        'verified': False,
        'message': 'Service location coordinates are unavailable for this booking.',
        'arrival_verification': existing.to_public_summary()
      }), 400

    svc_lat = float(booking.customer_latitude)
    svc_lon = float(booking.customer_longitude)
    dist_m = _haversine_meters(prov_lat, prov_lon, svc_lat, svc_lon)
    is_within = dist_m <= threshold_m

    existing.service_latitude = svc_lat
    existing.service_longitude = svc_lon
    existing.distance_meters = round(dist_m, 2)
    existing.is_verified = is_within
    existing.verification_status = 'verified' if is_within else 'failed_distance'
    existing.verified_at = now_ist_dt if is_within else None
    existing.notes = (
      f'Verified within {round(dist_m)}m of service location.'
      if is_within
      else f'Provider is {round(dist_m)}m away (threshold: {round(threshold_m)}m).'
    )
    db.session.commit()

    if is_within:
      return jsonify({
        'success': True,
        'verified': True,
        'message': f'Arrival verified ({round(dist_m)}m from service location).',
        'arrival_verification': existing.to_public_summary()
      }), 200

    return jsonify({
      'success': False,
      'verified': False,
      'message': f'You are {round(dist_m)}m from the service location (must be within {round(threshold_m)}m).',
      'arrival_verification': existing.to_public_summary()
    }), 400

  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('/<int:booking_id>/lifecycle', methods=['GET'])
@token_required
def get_booking_lifecycle(current_user, booking_id):
  """
  Returns the unified booking lifecycle view for a single booking ID,
  connecting booking info, provider/customer details, previous portfolio
  showcase, GPS arrival status, completion evidence, OTP confirmation,
  payment, and review.
  """
  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  is_admin = current_user.role == 'admin'
  if not is_admin and current_user.id not in [booking.customer_id, booking.provider_id]:
    return jsonify({'success': False, 'message': 'Forbidden: You do not have access to this booking.'}), 403

  cust = User.query.get(booking.customer_id)
  prov = User.query.get(booking.provider_id)
  prov_profile = ProviderProfile.query.filter_by(user_id=booking.provider_id).first()

  portfolio_items = ProviderPortfolio.query.filter_by(
    provider_id=booking.provider_id,
    authorized_for_display=True
  ).order_by(ProviderPortfolio.completion_date.desc()).limit(6).all()

  arrival_verif = ArrivalVerification.query.filter_by(booking_id=booking.id).first()
  completion_rec = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
  payment = Payment.query.filter_by(booking_id=booking.id).first()
  review = Review.query.filter_by(booking_id=booking.id, is_deleted=False).first()
  price_revisions = PriceRevision.query.filter_by(booking_id=booking.id).order_by(PriceRevision.created_at.asc()).all()

  completion_payload = completion_rec.to_public_summary() if completion_rec else None
  if (
    completion_payload is not None
    and current_user.role == 'customer'
    and current_user.id == booking.customer_id
    and not completion_rec.customer_confirmed
    and completion_rec.otp_expires_at
    and datetime.utcnow() <= completion_rec.otp_expires_at
  ):
    in_app_otp = decrypt_otp(completion_rec.otp_encrypted, current_app.config['SECRET_KEY'])
    if in_app_otp:
      completion_payload['in_app_otp'] = in_app_otp

  contact_permitted = is_admin or booking.status in ['accepted', 'in_progress', 'completed']

  return jsonify({
    'success': True,
    'booking': booking.to_dict(),
    'customer': {
      'id': cust.id if cust else None,
      'full_name': cust.full_name if cust else 'Unknown',
      'email': cust.email if (cust and contact_permitted) else None,
      'phone': cust.phone if (cust and contact_permitted) else None,
      'contact_permitted': contact_permitted,
    },
    'provider': {
      'id': prov.id if prov else None,
      'full_name': prov.full_name if prov else 'Unknown',
      'email': prov.email if (prov and contact_permitted) else None,
      'phone': prov.phone if (prov and contact_permitted) else None,
      'contact_permitted': contact_permitted,
      'service_category': prov_profile.service_category if prov_profile else booking.service_category,
      'experience_years': prov_profile.experience_years if prov_profile else None,
      'hourly_rate': float(prov_profile.hourly_rate) if (prov_profile and prov_profile.hourly_rate) else None,
      'verification_status': prov_profile.verification_status if prov_profile else None,
      'service_address': prov_profile.service_address if prov_profile else None,
    },
    'provider_portfolio': [p.to_dict() for p in portfolio_items],
    'arrival_verification': arrival_verif.to_public_summary() if arrival_verif else None,
    'completion_evidence': completion_payload,
    'price_revisions': [r.to_dict() for r in price_revisions],
    'payment': payment.to_dict() if payment else None,
    'review': review.to_dict() if review else None,
  }), 200


@booking_bp.route('/<int:booking_id>/completion-evidence', methods=['POST'])
@token_required
def submit_completion_evidence(current_user, booking_id):
  """
  Assigned provider uploads one after-service photograph and completion
  description for an in-progress booking. Generates a 6-digit OTP (5-min expiry,
  hashed) for customer confirmation. Does NOT mark booking as completed.
  """
  if current_user.role != 'provider':
    return jsonify({'success': False, 'message': 'Forbidden: Only service providers can submit completion evidence.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status == 'suspended':
    return jsonify({'success': False, 'message': 'Your provider account is suspended.'}), 403
  if acct_status == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.provider_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the assigned provider for this booking.'}), 403

  if booking.status != 'in_progress':
    return jsonify({
      'success': False,
      'message': 'Completion evidence can only be submitted while the booking is in progress.'
    }), 400

  existing = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
  if existing:
    return jsonify({
      'success': False,
      'message': 'Completion evidence has already been submitted for this booking.',
      'completion_evidence': existing.to_public_summary()
    }), 409

  description = (request.form.get('description') or '').strip()
  if len(description) < 5 or len(description) > 1000:
    return jsonify({
      'success': False,
      'message': 'Please provide a work-completion description between 5 and 1000 characters.'
    }), 400

  file = request.files.get('image') or request.files.get('file')
  if not file:
    return jsonify({'success': False, 'message': 'An after-service photograph is required.'}), 400

  ok, upload_payload, upload_status = validate_and_save_image(
    file,
    COMPLETION_UPLOAD_DIR,
    '/api/uploads/completion'
  )
  if not ok:
    return jsonify(upload_payload), upload_status

  customer = User.query.get(booking.customer_id)
  if not customer:
    return jsonify({'success': False, 'message': 'Associated customer record not found.'}), 404

  otp_code = f"{secrets.randbelow(1000000):06d}"
  now_utc = datetime.utcnow()
  delivery = send_completion_otp_email(customer.email, customer.full_name, booking, otp_code)

  try:
    record = BookingCompletionRecord(
      booking_id=booking.id,
      provider_id=current_user.id,
      customer_id=booking.customer_id,
      evidence_image_url=upload_payload['image_url'],
      completion_description=description,
      evidence_submitted_at=now_utc,
      otp_hash=generate_password_hash(otp_code, method='scrypt'),
      otp_encrypted=encrypt_otp(otp_code, current_app.config['SECRET_KEY']),
      otp_expires_at=now_utc + timedelta(minutes=5),
      otp_attempts=0,
      otp_max_attempts=5,
      otp_resend_count=0,
      otp_max_resends=3,
      otp_last_sent_at=now_utc,
      otp_delivery_status=delivery['status'],
      otp_delivery_error=None if delivery['delivered'] else delivery['message'],
      customer_confirmed=False,
    )
    db.session.add(record)
    db.session.commit()

    return jsonify({
      'success': True,
      'message': 'Completion evidence submitted. Awaiting customer OTP confirmation.',
      'status': booking.status,
      'completion_evidence': record.to_public_summary(),
      'otp_delivery': {
        'delivered': delivery['delivered'],
        'status': delivery['status'],
        'message': delivery['message'],
      }
    }), 201
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('/<int:booking_id>/confirm-completion', methods=['POST'])
@token_required
def confirm_booking_completion(current_user, booking_id):
  """
  Associated customer verifies the 6-digit single-use OTP to confirm service
  completion and transition the booking to 'completed'.
  """
  if current_user.role != 'customer':
    return jsonify({'success': False, 'message': 'Forbidden: Only the booking customer can confirm completion.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status == 'suspended':
    return jsonify({'success': False, 'message': 'Your account is suspended.'}), 403
  if acct_status == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.customer_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the customer for this booking.'}), 403

  record = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
  if not record:
    return jsonify({'success': False, 'message': 'Completion evidence has not been submitted yet.'}), 400

  if record.customer_confirmed:
    return jsonify({
      'success': False,
      'message': 'Completion has already been confirmed for this booking.',
      'completion_evidence': record.to_public_summary()
    }), 409

  if record.otp_attempts >= record.otp_max_attempts:
    return jsonify({
      'success': False,
      'message': 'Maximum OTP verification attempts exceeded. Please request a new OTP.'
    }), 429

  now_utc = datetime.utcnow()
  if not record.otp_expires_at or now_utc > record.otp_expires_at:
    return jsonify({
      'success': False,
      'message': 'OTP has expired. Please request a new OTP.'
    }), 400

  data = request.get_json(silent=True) or {}
  otp_input = str(data.get('otp', '')).strip()
  if not otp_input.isdigit() or len(otp_input) != 6:
    return jsonify({'success': False, 'message': 'Please enter a valid 6-digit OTP.'}), 400

  if not record.otp_hash or not check_password_hash(record.otp_hash, otp_input):
    record.otp_attempts += 1
    db.session.commit()
    remaining = max(0, record.otp_max_attempts - record.otp_attempts)
    return jsonify({
      'success': False,
      'message': f'Invalid OTP. {remaining} attempt(s) remaining.',
      'completion_evidence': record.to_public_summary()
    }), 400

  try:
    record.customer_confirmed = True
    record.customer_confirmed_at = now_utc
    record.confirmed_by_customer_id = current_user.id
    record.otp_hash = None
    record.otp_encrypted = None
    booking.status = 'completed'
    db.session.commit()

    return jsonify({
      'success': True,
      'message': 'Service completion confirmed by customer.',
      'status': booking.status,
      'completion_evidence': record.to_public_summary()
    }), 200
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500




@booking_bp.route('/<int:booking_id>/resend-completion-otp', methods=['POST'])
@token_required
def resend_completion_otp(current_user, booking_id):
  """
  Associated customer requests a fresh 6-digit OTP (subject to resend limits & cooldown).
  """
  if current_user.role != 'customer':
    return jsonify({'success': False, 'message': 'Forbidden: Only the booking customer can request an OTP resend.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status in ('suspended', 'deleted'):
    return jsonify({'success': False, 'message': 'Account is not active.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.customer_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the customer for this booking.'}), 403

  record = BookingCompletionRecord.query.filter_by(booking_id=booking.id).first()
  if not record:
    return jsonify({'success': False, 'message': 'Completion evidence has not been submitted yet.'}), 400

  if record.customer_confirmed:
    return jsonify({'success': False, 'message': 'Completion has already been confirmed for this booking.'}), 409

  if record.otp_resend_count >= record.otp_max_resends:
    return jsonify({
      'success': False,
      'message': 'Maximum OTP resend limit reached for this booking.'
    }), 429

  now_utc = datetime.utcnow()
  if record.otp_last_sent_at and (now_utc - record.otp_last_sent_at).total_seconds() < 30:
    return jsonify({
      'success': False,
      'message': 'Please wait 30 seconds before requesting another OTP.'
    }), 429

  otp_code = f"{secrets.randbelow(1000000):06d}"
  delivery = send_completion_otp_email(current_user.email, current_user.full_name, booking, otp_code)

  try:
    record.otp_hash = generate_password_hash(otp_code, method='scrypt')
    record.otp_encrypted = encrypt_otp(otp_code, current_app.config['SECRET_KEY'])
    record.otp_expires_at = now_utc + timedelta(minutes=5)
    record.otp_attempts = 0
    record.otp_resend_count += 1
    record.otp_last_sent_at = now_utc
    record.otp_delivery_status = delivery['status']
    record.otp_delivery_error = None if delivery['delivered'] else delivery['message']
    db.session.commit()

    ev_summary = record.to_public_summary()
    ev_summary['in_app_otp'] = otp_code

    return jsonify({
      'success': True,
      'message': delivery['message'],
      'completion_evidence': ev_summary,
      'otp_delivery': {
        'delivered': delivery['delivered'],
        'status': delivery['status'],
        'message': delivery['message'],
      }
    }), 200
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500


@booking_bp.route('/<int:booking_id>/price-revision', methods=['POST'])
@token_required
def request_price_revision(current_user, booking_id):
  """
  Allows the assigned provider to request an extra parts / price revision
  while the booking is in_progress. Customer must approve before agreed_price updates.
  """
  if current_user.role != 'provider':
    return jsonify({'success': False, 'message': 'Forbidden: Only service providers can request price revisions.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status == 'suspended':
    return jsonify({'success': False, 'message': 'Your provider account is suspended.'}), 403
  if acct_status == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.provider_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: You are not the assigned provider for this booking.'}), 403

  if booking.status != 'in_progress':
    return jsonify({
      'success': False,
      'message': 'Price revisions can only be requested while the job is in progress.'
    }), 400

  payment = Payment.query.filter_by(booking_id=booking.id).first()
  if payment and payment.payment_status in ['fully_paid', 'refunded']:
    return jsonify({'success': False, 'message': 'Cannot revise price after final payment or refund.'}), 400

  existing_pending = PriceRevision.query.filter_by(booking_id=booking.id, status='pending').first()
  if existing_pending:
    return jsonify({'success': False, 'message': 'A price revision request is already pending customer approval.'}), 409

  json_data = request.get_json(silent=True) or {}
  raw_amount = request.form.get('additional_amount') if 'additional_amount' in request.form else json_data.get('additional_amount')
  raw_reason = request.form.get('reason') if 'reason' in request.form else json_data.get('reason')

  try:
    additional_amount = float(raw_amount)
  except (TypeError, ValueError):
    return jsonify({'success': False, 'message': 'Valid additional amount is required.'}), 400

  if math.isnan(additional_amount) or math.isinf(additional_amount) or additional_amount <= 0 or additional_amount > 50000:
    return jsonify({'success': False, 'message': 'Additional amount must be between ₹1 and ₹50,000.'}), 400

  reason = (raw_reason or '').strip()
  if len(reason) < 3 or len(reason) > 255:
    return jsonify({'success': False, 'message': 'Please provide a clear reason between 3 and 255 characters (e.g., spare parts needed).'}), 400

  file = request.files.get('proof_image') or request.files.get('image') or request.files.get('file')
  if not file:
    return jsonify({
      'success': False,
      'message': 'Proof image (photo of faulty part, spare part MRP, or hardware bill) is required for price revisions.'
    }), 400

  ok, upload_payload, upload_status = validate_and_save_image(
    file,
    PRICE_REVISION_UPLOAD_DIR,
    '/api/uploads/price_revisions'
  )
  if not ok:
    return jsonify(upload_payload), upload_status

  base_price = float(booking.agreed_price or 0.0)
  proposed_total = round(base_price + additional_amount, 2)

  try:
    rev = PriceRevision(
      booking_id=booking.id,
      provider_id=current_user.id,
      customer_id=booking.customer_id,
      original_price=base_price,
      additional_amount=round(additional_amount, 2),
      proposed_total=proposed_total,
      reason=reason[:255],
      proof_image_url=upload_payload['image_url'],
      status='pending'
    )
    db.session.add(rev)
    db.session.commit()

    return jsonify({
      'success': True,
      'message': 'Price revision request sent to customer for approval.',
      'price_revision': rev.to_dict()
    }), 201
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500


@booking_bp.route('/<int:booking_id>/price-revision/<int:revision_id>', methods=['PATCH'])
@token_required
def respond_price_revision(current_user, booking_id, revision_id):
  """
  Allows the booking's customer to approve or reject a pending price revision.
  If approved, updates booking.agreed_price and resynchronizes Payment balance.
  """
  if current_user.role != 'customer':
    return jsonify({'success': False, 'message': 'Forbidden: Only customers can approve or reject price revisions.'}), 403

  acct_status = getattr(current_user, 'account_status', 'active')
  if acct_status == 'suspended':
    return jsonify({'success': False, 'message': 'Your account is suspended.'}), 403
  if acct_status == 'deleted':
    return jsonify({'success': False, 'message': 'Account is inactive.'}), 403

  booking = Booking.query.get(booking_id)
  if not booking:
    return jsonify({'success': False, 'message': 'Booking not found.'}), 404

  if booking.customer_id != current_user.id:
    return jsonify({'success': False, 'message': 'Forbidden: Not your booking.'}), 403

  rev = PriceRevision.query.filter_by(id=revision_id, booking_id=booking.id).first()
  if not rev:
    return jsonify({'success': False, 'message': 'Price revision request not found.'}), 404

  if rev.status != 'pending':
    return jsonify({'success': False, 'message': f'This revision request has already been {rev.status}.'}), 409

  data = request.get_json(silent=True) or {}
  decision = (data.get('decision') or '').strip().lower()
  if decision not in ['approved', 'rejected']:
    return jsonify({'success': False, 'message': "Decision must be 'approved' or 'rejected'."}), 400

  try:
    rev.status = decision
    rev.responded_at = datetime.utcnow()

    updated_payment = None
    if decision == 'approved':
      booking.agreed_price = rev.proposed_total
      existing_payment = Payment.query.filter_by(booking_id=booking.id).first()
      if existing_payment:
        db.session.flush()
        updated_payment = _get_or_create_payment(booking).to_dict()

    db.session.commit()

    return jsonify({
      'success': True,
      'message': f"Price revision {decision}.",
      'price_revision': rev.to_dict(),
      'agreed_price': float(booking.agreed_price) if booking.agreed_price else None,
      'payment': updated_payment
    }), 200
  except Exception as e:
    db.session.rollback()
    return jsonify({'success': False, 'message': f'Server error: {str(e)}'}), 500

