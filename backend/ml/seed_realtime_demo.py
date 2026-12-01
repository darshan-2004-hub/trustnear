"""Seed real-time demo bookings with valid GPS coordinates and active IST time windows."""
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from app import create_app
from models.schema_models import db, User, Booking, ProviderProfile, ArrivalVerification

IST = timezone(timedelta(hours=5, minutes=30))


def seed_realtime_demo():
    app, _ = create_app()
    with app.app_context():
        now_ist = datetime.now(IST).replace(tzinfo=None, second=0, microsecond=0)
        slot_start = now_ist + timedelta(minutes=20)
        slot_end = slot_start + timedelta(hours=1)
        tomorrow = (now_ist + timedelta(days=1)).date()

        customers = {
            u.email: u
            for u in User.query.filter(User.role == 'customer').all()
        }
        providers = {
            u.email: u
            for u in User.query.filter(User.role == 'provider').all()
        }

        if not customers or not providers:
            print('Missing customer or provider accounts; run seed_data.py first.')
            return

        # Backfill missing GPS coordinates on existing accepted/in_progress bookings
        updated_coords = 0
        for booking in Booking.query.filter(
            Booking.status.in_(['accepted', 'in_progress', 'pending']),
            (Booking.customer_latitude.is_(None)) | (Booking.customer_longitude.is_(None)),
        ).all():
            profile = ProviderProfile.query.filter_by(user_id=booking.provider_id).first()
            booking.customer_latitude = float(profile.latitude) if profile and profile.latitude else 12.8732
            booking.customer_longitude = float(profile.longitude) if profile and profile.longitude else 74.8427
            updated_coords += 1

        demo_specs = [
            # Live accepted bookings inside the 2h-before / 4h-after arrival verification window
            {
                'customer_email': 'alice@example.com',
                'provider_email': 'rajesh.electric@example.com',
                'title': 'Live Demo: Main MCB & Switchboard Inspection',
                'category': 'Electrical',
                'date': slot_start.date(),
                'start': slot_start.time(),
                'end': slot_end.time(),
                'address': 'Kodialbail, Mangaluru',
                'lat': 12.8735,
                'lon': 74.8430,
                'price': 450.00,
                'status': 'accepted',
                'verified_arrival': False,
            },
            {
                'customer_email': 'lesly123@gmail.com',
                'provider_email': 'ibrahim.carpenter@example.com',
                'title': 'Live Demo: Modular Kitchen Hinge & Latch Fix',
                'category': 'Carpentry',
                'date': slot_start.date(),
                'start': slot_start.time(),
                'end': slot_end.time(),
                'address': 'Bondel, Mangaluru',
                'lat': 12.8626,
                'lon': 74.8365,
                'price': 500.00,
                'status': 'accepted',
                'verified_arrival': False,
            },
            {
                'customer_email': 'rajesh123@gmail.com',
                'provider_email': 'suresh.plumbing@example.com',
                'title': 'Live Demo: Bathroom Mixer Tap Leak Repair',
                'category': 'Plumbing',
                'date': slot_start.date(),
                'start': slot_start.time(),
                'end': slot_end.time(),
                'address': 'Kadri, Mangaluru',
                'lat': 12.8808,
                'lon': 74.8564,
                'price': 350.00,
                'status': 'accepted',
                'verified_arrival': False,
            },
            {
                'customer_email': 'alice@example.com',
                'provider_email': 'rohan465@gmail.com',
                'title': 'Live Demo: Inverter Battery & Wiring Check',
                'category': 'Electrical',
                'date': slot_start.date(),
                'start': slot_start.time(),
                'end': slot_end.time(),
                'address': 'Bejai, Mangaluru',
                'lat': 12.8707,
                'lon': 74.8439,
                'price': 400.00,
                'status': 'accepted',
                'verified_arrival': False,
            },
            # Live in-progress booking with verified GPS arrival for admin/provider demo
            {
                'customer_email': 'lesly123@gmail.com',
                'provider_email': 'rajesh.electric@example.com',
                'title': 'Live Demo: Ceiling Fan Capacitor Replacement',
                'category': 'Electrical',
                'date': now_ist.date(),
                'start': (now_ist - timedelta(minutes=30)).time(),
                'end': (now_ist + timedelta(minutes=30)).time(),
                'address': 'Bendore, Mangaluru',
                'lat': 12.8732,
                'lon': 74.8427,
                'price': 400.00,
                'status': 'in_progress',
                'verified_arrival': True,
            },
            # Upcoming pending booking for Accept/Decline testing
            {
                'customer_email': 'alice@example.com',
                'provider_email': 'ibrahim.carpenter@example.com',
                'title': 'Live Demo: Wardrobe Sliding Door Alignment',
                'category': 'Carpentry',
                'date': tomorrow,
                'start': datetime.strptime('11:00', '%H:%M').time(),
                'end': datetime.strptime('12:00', '%H:%M').time(),
                'address': 'Hampankatta, Mangaluru',
                'lat': 12.8698,
                'lon': 74.8430,
                'price': 450.00,
                'status': 'pending',
                'verified_arrival': False,
            },
        ]

        created = 0
        for spec in demo_specs:
            cust = customers.get(spec['customer_email'])
            prov = providers.get(spec['provider_email'])
            if not cust or not prov:
                continue

            existing = Booking.query.filter_by(
                customer_id=cust.id,
                provider_id=prov.id,
                service_title=spec['title'],
            ).first()
            if existing:
                # Refresh date/time so re-running always keeps the demo booking in the live window
                existing.booking_date = spec['date']
                existing.booking_time = spec['start']
                existing.end_time = spec['end']
                existing.customer_latitude = spec['lat']
                existing.customer_longitude = spec['lon']
                existing.status = spec['status']
                booking = existing
            else:
                booking = Booking(
                    customer_id=cust.id,
                    provider_id=prov.id,
                    service_title=spec['title'],
                    service_category=spec['category'],
                    booking_date=spec['date'],
                    booking_time=spec['start'],
                    end_time=spec['end'],
                    customer_address=spec['address'],
                    customer_latitude=spec['lat'],
                    customer_longitude=spec['lon'],
                    agreed_price=spec['price'],
                    status=spec['status'],
                )
                db.session.add(booking)
                db.session.flush()
                created += 1

            if spec['verified_arrival']:
                av = ArrivalVerification.query.filter_by(booking_id=booking.id).first()
                if not av:
                    av = ArrivalVerification(
                        booking_id=booking.id,
                        provider_id=prov.id,
                        provider_latitude=spec['lat'] + 0.0005,
                        provider_longitude=spec['lon'] + 0.0005,
                        service_latitude=spec['lat'],
                        service_longitude=spec['lon'],
                        distance_meters=78.4,
                        threshold_meters=500.0,
                        is_verified=True,
                        verification_status='verified',
                        verified_at=now_ist,
                        notes='Verified within 78m of service location.',
                    )
                    db.session.add(av)

        db.session.commit()
        print(
            f'Done: created={created}, backfilled_gps={updated_coords}, '
            f'live_window_slot={slot_start.strftime("%Y-%m-%d %H:%M")} IST'
        )


if __name__ == '__main__':
    seed_realtime_demo()
