"""
Comprehensive idempotent demo data seeder for TrustNear.
Populates:
  - Demo customers, providers (via seed_data), and admin (via seed_admin)
  - Provider availability schedules & portfolio showcase items
  - Historical completed, cancelled, active, and live-window bookings
  - GPS arrival verifications (verified, failed_distance, location_unavailable)
  - Booking completion records (confirmed & awaiting OTP)
  - 20/80 payments (fully_paid, partially_paid, unpaid, refunded)
  - Customer reviews (normal + 1 flagged suspicious review for Admin moderation)
  - Chat messages, no-show reports, and admin audit logs
"""
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from werkzeug.security import generate_password_hash
from app import create_app
from models.schema_models import (
    db, User, ProviderProfile, Booking, ProviderPortfolio,
    ProviderAvailability, ProviderNoShow, Review, Message,
    AdminAuditLog, Payment, ArrivalVerification, BookingCompletionRecord
)

IST = timezone(timedelta(hours=5, minutes=30))

# Minimal valid 1x1 teal/emerald PNG so seeded image URLs load cleanly with 200 OK
SAMPLE_PNG = (
    b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x02\x00\x00\x00\x02'
    b'\x08\x02\x00\x00\x00\xfd\xd4\x9as\x00\x00\x00\x14IDATx\x9cc\x14\xc7'
    b'\x87\x81\x81\x01\x94\x01\x19\x18\x18\x00\x00\x19\xc1\x02\xa3\x05\x91'
    b'\x13\xab\x00\x00\x00\x00IEND\xaeB`\x82'
)


def _ensure_demo_images(root_path):
    for sub, name in [('portfolio', 'demo_portfolio.png'), ('completion', 'demo_completion.png')]:
        folder = os.path.join(root_path, 'uploads', sub)
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            with open(path, 'wb') as f:
                f.write(SAMPLE_PNG)


def seed_full_demo():
    app, _ = create_app()
    with app.app_context():
        _ensure_demo_images(app.root_path)

        # 1. Ensure demo customers exist
        demo_customers = [
            ('Alice Fernandes', 'alice@example.com', '+919845000001'),
            ('Lesly Dsouza', 'lesly123@gmail.com', '+919845000002'),
            ('Rajesh Shetty', 'rajesh123@gmail.com', '+919845000003'),
        ]
        for name, email, phone in demo_customers:
            if not User.query.filter_by(email=email).first():
                db.session.add(User(
                    full_name=name,
                    email=email,
                    password_hash=generate_password_hash('Password123', method='scrypt'),
                    role='customer',
                    phone=phone,
                ))
        db.session.commit()

        customers = {u.email: u for u in User.query.filter_by(role='customer').all()}
        providers = {u.email: u for u in User.query.filter_by(role='provider').all()}
        admin = User.query.filter_by(role='admin').first()

        if not providers or not customers:
            print('Run seed_data.py and seed_admin.py first.')
            return

        now_ist = datetime.now(IST).replace(tzinfo=None, second=0, microsecond=0)
        slot_start = now_ist + timedelta(minutes=20)
        slot_end = slot_start + timedelta(hours=1)

        # 2. Provider Availabilities & Portfolio Showcase Items
        portfolio_specs = [
            ('rajesh.electric@example.com', 'Modular Distribution Board Upgrade', 'Electrical', 'Replaced 8-way MCB box with RCCB protection in Kodialbail.'),
            ('rajesh.electric@example.com', '3-Phase Inverter & Surge Setup', 'Electrical', 'Installed dual-battery inverter backup and earthing.'),
            ('suresh.plumbing@example.com', 'Concealed Diverter & Mixer Install', 'Plumbing', 'Pressure-tested bathroom fittings with zero leakage.'),
            ('ibrahim.carpenter@example.com', 'Soft-Close Modular Kitchen Fitout', 'Carpentry', 'Aligned 12 cabinet hinges and replaced drawer channels.'),
            ('anil.appliances@example.com', 'Front-Load Drum Bearing Overhaul', 'Appliance Repair', 'Replaced worn bearings and tested spin cycle.'),
            ('pooja.cleaners@example.com', 'Kitchen Chimney Deep Degreasing', 'Cleaning', 'Eco-safe carbon removal and stainless steel polish.'),
            ('kavitha.painting@example.com', 'Weatherproof Exterior Coat', 'Painting', 'Crack filling, primer, and 2 coats exterior emulsion.'),
        ]
        for prov_email, title, cat, desc in portfolio_specs:
            prov = providers.get(prov_email)
            if not prov:
                continue
            if not ProviderAvailability.query.filter_by(provider_id=prov.id).first():
                db.session.add(ProviderAvailability(
                    provider_id=prov.id,
                    working_days=['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
                    daily_start_time=datetime.strptime('08:00', '%H:%M').time(),
                    daily_end_time=datetime.strptime('21:00', '%H:%M').time(),
                    slot_duration_minutes=60,
                    unavailable_dates=[],
                    is_accepting_bookings=True,
                ))
            if not ProviderPortfolio.query.filter_by(provider_id=prov.id, title=title).first():
                db.session.add(ProviderPortfolio(
                    provider_id=prov.id,
                    title=title,
                    service_category=cat,
                    description=desc,
                    before_image_url='/api/uploads/portfolio/demo_portfolio.png',
                    after_image_url='/api/uploads/portfolio/demo_portfolio.png',
                    completion_date=(now_ist - timedelta(days=18)).date(),
                    authorized_for_display=True,
                ))
        db.session.commit()

        # 3. Historical + Live Demo Bookings across statuses
        booking_specs = [
            # Completed historical bookings with reviews, payments, arrival & completion evidence
            {
                'customer': 'alice@example.com', 'provider': 'rajesh.electric@example.com',
                'title': 'Living Room Fan & Regulator Wiring', 'category': 'Electrical',
                'dt': now_ist - timedelta(days=14), 'addr': 'Kodialbail, Mangaluru',
                'lat': 12.8732, 'lon': 74.8427, 'price': 450.0, 'status': 'completed',
                'payment': 'fully_paid', 'arrival': 'verified', 'dist': 64.0,
                'review': (5, 'Arrived on time, clean wiring and explained the MCB load clearly.', 0.91, False, None),
            },
            {
                'customer': 'lesly123@gmail.com', 'provider': 'rajesh.electric@example.com',
                'title': 'Kitchen Geyser Socket Replacement', 'category': 'Electrical',
                'dt': now_ist - timedelta(days=6), 'addr': 'Bendore, Mangaluru',
                'lat': 12.8740, 'lon': 74.8431, 'price': 550.0, 'status': 'completed',
                'payment': 'fully_paid', 'arrival': 'verified', 'dist': 112.0,
                'review': (4, 'Quick and neat 16A power socket replacement.', 0.78, False, None),
            },
            {
                'customer': 'rajesh123@gmail.com', 'provider': 'suresh.plumbing@example.com',
                'title': 'Kitchen Sink P-Trap & Drain Unblock', 'category': 'Plumbing',
                'dt': now_ist - timedelta(days=10), 'addr': 'Kadri, Mangaluru',
                'lat': 12.8804, 'lon': 74.8560, 'price': 400.0, 'status': 'completed',
                'payment': 'fully_paid', 'arrival': 'verified', 'dist': 95.0,
                'review': (5, 'Fixed the leak in 30 minutes and cleaned up nicely.', 0.94, False, None),
            },
            {
                'customer': 'alice@example.com', 'provider': 'ibrahim.carpenter@example.com',
                'title': 'Main Door Mortise Lock Alignment', 'category': 'Carpentry',
                'dt': now_ist - timedelta(days=8), 'addr': 'Bunder, Mangaluru',
                'lat': 12.8622, 'lon': 74.8361, 'price': 500.0, 'status': 'completed',
                'payment': 'fully_paid', 'arrival': 'verified', 'dist': 48.0,
                'review': (5, 'Smooth lock action now, very professional carpenter.', 0.89, False, None),
            },
            {
                'customer': 'lesly123@gmail.com', 'provider': 'pooja.cleaners@example.com',
                'title': '2BHK Deep Bathroom Descaling', 'category': 'Cleaning',
                'dt': now_ist - timedelta(days=4), 'addr': 'Bejai, Mangaluru',
                'lat': 12.8887, 'lon': 74.8449, 'price': 700.0, 'status': 'completed',
                'payment': 'partially_paid', 'arrival': 'failed_distance', 'dist': 840.0,
                'review': (2, 'BEST SERVICE EVER CALL 9999999999 FOR CHEAP OFFER!!!', -0.25, True, 'Promotional spam / suspicious pattern'),
            },
            # Cancelled booking with refund
            {
                'customer': 'rajesh123@gmail.com', 'provider': 'anil.appliances@example.com',
                'title': 'Microwave Magnetron Check', 'category': 'Appliance Repair',
                'dt': now_ist - timedelta(days=3), 'addr': 'Valencia, Mangaluru',
                'lat': 12.8598, 'lon': 74.8524, 'price': 600.0, 'status': 'cancelled',
                'payment': 'refunded', 'arrival': None, 'dist': None, 'review': None,
            },
            # Overdue accepted booking for No-Show monitoring demo
            {
                'customer': 'alice@example.com', 'provider': 'kavitha.painting@example.com',
                'title': 'Balcony Damp Wall Priming', 'category': 'Painting',
                'dt': now_ist - timedelta(hours=5), 'addr': 'Kankanady, Mangaluru',
                'lat': 12.8665, 'lon': 74.8612, 'price': 650.0, 'status': 'accepted',
                'payment': 'partially_paid', 'arrival': None, 'dist': None, 'review': None,
                'no_show': ('reported', 'Provider did not arrive within scheduled slot.'),
            },
            # Live-window accepted bookings (ready for Verify Arrival right now)
            {
                'customer': 'alice@example.com', 'provider': 'rajesh.electric@example.com',
                'title': 'Live Demo: Main MCB & Switchboard Inspection', 'category': 'Electrical',
                'dt': slot_start, 'addr': 'Kodialbail, Mangaluru',
                'lat': 12.8735, 'lon': 74.8430, 'price': 450.0, 'status': 'accepted',
                'payment': 'partially_paid', 'arrival': None, 'dist': None, 'review': None,
            },
            {
                'customer': 'lesly123@gmail.com', 'provider': 'ibrahim.carpenter@example.com',
                'title': 'Live Demo: Modular Kitchen Hinge & Latch Fix', 'category': 'Carpentry',
                'dt': slot_start, 'addr': 'Bondel, Mangaluru',
                'lat': 12.8626, 'lon': 74.8365, 'price': 500.0, 'status': 'accepted',
                'payment': 'unpaid', 'arrival': None, 'dist': None, 'review': None,
            },
            # Live in-progress booking with verified arrival (ready for Completion Evidence upload)
            {
                'customer': 'lesly123@gmail.com', 'provider': 'rajesh.electric@example.com',
                'title': 'Live Demo: Ceiling Fan Capacitor Replacement', 'category': 'Electrical',
                'dt': now_ist - timedelta(minutes=30), 'addr': 'Bendore, Mangaluru',
                'lat': 12.8732, 'lon': 74.8427, 'price': 400.0, 'status': 'in_progress',
                'payment': 'partially_paid', 'arrival': 'verified', 'dist': 78.4, 'review': None,
            },
            # Pending booking for tomorrow
            {
                'customer': 'alice@example.com', 'provider': 'suresh.plumbing@example.com',
                'title': 'Live Demo: Overhead Tank Float Valve Replace', 'category': 'Plumbing',
                'dt': (now_ist + timedelta(days=1)).replace(hour=10, minute=30), 'addr': 'Kadri, Mangaluru',
                'lat': 12.8808, 'lon': 74.8564, 'price': 350.0, 'status': 'pending',
                'payment': None, 'arrival': None, 'dist': None, 'review': None,
            },
        ]

        created_bookings = 0
        for spec in booking_specs:
            cust = customers.get(spec['customer'])
            prov = providers.get(spec['provider'])
            if not cust or not prov:
                continue

            b = Booking.query.filter_by(
                customer_id=cust.id,
                provider_id=prov.id,
                service_title=spec['title'],
            ).first()
            if not b:
                b = Booking(
                    customer_id=cust.id,
                    provider_id=prov.id,
                    service_title=spec['title'],
                    service_category=spec['category'],
                    booking_date=spec['dt'].date(),
                    booking_time=spec['dt'].time(),
                    end_time=(spec['dt'] + timedelta(hours=1)).time(),
                    customer_address=spec['addr'],
                    customer_latitude=spec['lat'],
                    customer_longitude=spec['lon'],
                    agreed_price=spec['price'],
                    status=spec['status'],
                    cancellation_reason='Customer rescheduled' if spec['status'] == 'cancelled' else None,
                    cancelled_by=cust.id if spec['status'] == 'cancelled' else None,
                    created_at=spec['dt'] - timedelta(days=1),
                )
                db.session.add(b)
                db.session.flush()
                created_bookings += 1

            # Payment
            if spec['payment'] and not Payment.query.filter_by(booking_id=b.id).first():
                total = float(spec['price'])
                adv = round(total * 0.20, 2)
                bal = round(total - adv, 2)
                p_status = spec['payment']
                paid = total if p_status == 'fully_paid' else (adv if p_status in ('partially_paid', 'refunded') else 0.0)
                db.session.add(Payment(
                    booking_id=b.id,
                    total_amount=total,
                    advance_amount=adv,
                    balance_amount=bal,
                    amount_paid=paid,
                    payment_status=p_status,
                    advance_transaction_id=f'TXN-DEMO-ADV-{b.id}' if paid > 0 else None,
                    balance_transaction_id=f'TXN-DEMO-BAL-{b.id}' if p_status == 'fully_paid' else None,
                    refund_reason='Cancelled prior to service' if p_status == 'refunded' else None,
                    refund_status='processed' if p_status == 'refunded' else None,
                ))

            # Arrival Verification
            if spec['arrival'] and not ArrivalVerification.query.filter_by(booking_id=b.id).first():
                is_ver = spec['arrival'] == 'verified'
                db.session.add(ArrivalVerification(
                    booking_id=b.id,
                    provider_id=prov.id,
                    provider_latitude=spec['lat'] + (0.0005 if is_ver else 0.007),
                    provider_longitude=spec['lon'] + (0.0005 if is_ver else 0.007),
                    service_latitude=spec['lat'],
                    service_longitude=spec['lon'],
                    distance_meters=spec['dist'],
                    threshold_meters=500.0,
                    verification_status=spec['arrival'],
                    is_verified=is_ver,
                    verified_at=spec['dt'] if is_ver else None,
                    notes=f"Verified within {round(spec['dist'])}m." if is_ver else f"Provider is {round(spec['dist'])}m away.",
                ))

            # Completion Evidence & Customer Confirmation for completed bookings
            if spec['status'] == 'completed' and not BookingCompletionRecord.query.filter_by(booking_id=b.id).first():
                db.session.add(BookingCompletionRecord(
                    booking_id=b.id,
                    provider_id=prov.id,
                    customer_id=cust.id,
                    evidence_image_url='/api/uploads/completion/demo_completion.png',
                    completion_description=f'Completed {spec["title"]} and verified safety checks with customer.',
                    evidence_submitted_at=spec['dt'] + timedelta(minutes=50),
                    otp_delivery_status='delivery_unavailable',
                    otp_delivery_error='Seeded historical confirmation.',
                    customer_confirmed=True,
                    customer_confirmed_at=spec['dt'] + timedelta(minutes=55),
                    confirmed_by_customer_id=cust.id,
                ))

            # Review
            if spec['review'] and not Review.query.filter_by(booking_id=b.id).first():
                rating, txt, sent, susp, flag = spec['review']
                db.session.add(Review(
                    booking_id=b.id,
                    customer_id=cust.id,
                    provider_id=prov.id,
                    rating=rating,
                    review_text=txt,
                    sentiment_score=sent,
                    is_suspicious=susp,
                    flag_reason=flag,
                    is_approved_by_admin=not susp,
                    is_deleted=False,
                ))

            # No-show report
            if spec.get('no_show') and not ProviderNoShow.query.filter_by(booking_id=b.id).first():
                ns_status, ns_reason = spec['no_show']
                db.session.add(ProviderNoShow(
                    booking_id=b.id,
                    customer_id=cust.id,
                    provider_id=prov.id,
                    reason=ns_reason,
                    status=ns_status,
                ))

            # Sample chat message on active bookings
            if spec['status'] in ('accepted', 'in_progress') and not Message.query.filter_by(booking_id=b.id).first():
                db.session.add(Message(
                    sender_id=cust.id,
                    receiver_id=prov.id,
                    booking_id=b.id,
                    content='Hi, please call when you reach the main gate.',
                    is_read=True,
                ))

        # 4. Admin Audit Logs
        if admin and AdminAuditLog.query.count() == 0:
            db.session.add_all([
                AdminAuditLog(
                    admin_id=admin.id,
                    action='VERIFY_PROVIDER',
                    target_type='provider',
                    target_id=providers['rajesh.electric@example.com'].id,
                    details={'reason': 'Verified electrical trade license and ID documents.'},
                ),
                AdminAuditLog(
                    admin_id=admin.id,
                    action='FLAG_SUSPICIOUS_REVIEW',
                    target_type='review',
                    target_id=1,
                    details={'reason': 'Automated spam pattern held for admin moderation.'},
                ),
            ])

        db.session.commit()
        print(
            f'Full demo seed complete: new_bookings={created_bookings}, '
            f'total_bookings={Booking.query.count()}, reviews={Review.query.count()}, '
            f'payments={Payment.query.count()}, portfolios={ProviderPortfolio.query.count()}, '
            f'arrivals={ArrivalVerification.query.count()}, no_shows={ProviderNoShow.query.count()}'
        )


if __name__ == '__main__':
    seed_full_demo()
