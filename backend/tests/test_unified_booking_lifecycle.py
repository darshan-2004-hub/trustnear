import io
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

sys.path.append(os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from werkzeug.security import generate_password_hash
from app import create_app
from models.schema_models import (
    db, User, ProviderProfile, TrustMetric, Booking,
    ProviderPortfolio, BookingCompletionRecord
)
from routes.auth_routes import generate_jwt

IST = timezone(timedelta(hours=5, minutes=30))
VALID_PNG = b'\x89PNG\r\n\x1a\n' + b'\x00' * 32


class UnifiedBookingLifecycleTestCase(unittest.TestCase):
    def setUp(self):
        self.app, _ = create_app({
            'TESTING': True,
            'SQLALCHEMY_DATABASE_URI': 'sqlite:///:memory:',
            'ARRIVAL_VERIFICATION_THRESHOLD_METERS': 500.0,
        })
        self.client = self.app.test_client()

        with self.app.app_context():
            db.create_all()

            cust = User(full_name='Alice Cust', email='alice@test.local', password_hash=generate_password_hash('Pass123!'), role='customer')
            other_cust = User(full_name='Bob Cust', email='bob@test.local', password_hash=generate_password_hash('Pass123!'), role='customer')
            prov = User(full_name='Rajesh Prov', email='rajesh@test.local', password_hash=generate_password_hash('Pass123!'), role='provider')
            admin = User(full_name='Admin User', email='admin@test.local', password_hash=generate_password_hash('Pass123!'), role='admin')
            db.session.add_all([cust, other_cust, prov, admin])
            db.session.flush()

            db.session.add(ProviderProfile(
                user_id=prov.id,
                service_category='Electrical',
                experience_years=6,
                hourly_rate=400.0,
                service_address='Kodialbail, Mangaluru',
                latitude=12.8732,
                longitude=74.8427,
                verification_status='verified'
            ))
            db.session.add(TrustMetric(provider_id=prov.id, trust_score=78.5, completed_jobs=10))
            db.session.add(ProviderPortfolio(
                provider_id=prov.id,
                title='Past Villa Rewiring',
                service_category='Electrical',
                description='Previous showcase job.',
                after_image_url='/api/uploads/portfolio/sample.png',
                completion_date=(datetime.utcnow() - timedelta(days=30)).date(),
                authorized_for_display=True,
            ))
            db.session.commit()

            self.cust_id = cust.id
            self.other_cust_id = other_cust.id
            self.prov_id = prov.id
            self.admin_id = admin.id

            self.cust_token = generate_jwt(self.cust_id, 'customer')
            self.other_cust_token = generate_jwt(self.other_cust_id, 'customer')
            self.prov_token = generate_jwt(self.prov_id, 'provider')
            self.admin_token = generate_jwt(self.admin_id, 'admin')

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()

    def _hdr(self, token):
        return {'Authorization': f'Bearer {token}'}

    def _create_in_progress_booking(self):
        now_ist = datetime.now(IST).replace(tzinfo=None)
        slot_dt = now_ist + timedelta(minutes=30)
        with self.app.app_context():
            b = Booking(
                customer_id=self.cust_id,
                provider_id=self.prov_id,
                service_title='Switchboard Repair',
                service_category='Electrical',
                booking_date=slot_dt.date(),
                booking_time=slot_dt.time(),
                end_time=(slot_dt + timedelta(hours=1)).time(),
                customer_address='Kodialbail, Mangaluru',
                customer_latitude=12.8732,
                customer_longitude=74.8427,
                agreed_price=500.00,
                status='accepted',
            )
            db.session.add(b)
            db.session.commit()
            return b.id

    def test_full_unified_lifecycle_and_security(self):
        bid = self._create_in_progress_booking()

        # 1. Advance 20% payment
        adv_res = self.client.post(f'/api/payments/booking/{bid}/advance', json={'simulate': 'success'}, headers=self._hdr(self.cust_token))
        self.assertEqual(adv_res.status_code, 200)

        # 2. GPS Arrival Verification
        arr_res = self.client.post(
            f'/api/bookings/{bid}/verify-arrival',
            json={'latitude': 12.8735, 'longitude': 74.8430},
            headers=self._hdr(self.prov_token),
        )
        self.assertEqual(arr_res.status_code, 200)
        self.assertTrue(arr_res.get_json()['verified'])

        # Arrival verification must NOT modify ML trust score
        with self.app.app_context():
            self.assertEqual(float(TrustMetric.query.filter_by(provider_id=self.prov_id).first().trust_score), 78.5)

        # 3. Start job -> in_progress
        start_res = self.client.patch(f'/api/bookings/{bid}/status', json={'status': 'in_progress'}, headers=self._hdr(self.prov_token))
        self.assertEqual(start_res.status_code, 200)

        # Provider cannot bypass evidence+OTP via PATCH /status=completed
        skip_res = self.client.patch(f'/api/bookings/{bid}/status', json={'status': 'completed'}, headers=self._hdr(self.prov_token))
        self.assertEqual(skip_res.status_code, 400)

        # 4. Submit completion evidence (capture generated OTP via email helper mock, while verifying unconfigured SMTP behavior too)
        captured = {}

        def fake_send(email, name, booking, otp):
            captured['otp'] = otp
            return {'delivered': False, 'status': 'delivery_unavailable', 'message': 'Real email delivery service is not configured.'}

        with patch('routes.booking_routes.send_completion_otp_email', side_effect=fake_send):
            ev_res = self.client.post(
                f'/api/bookings/{bid}/completion-evidence',
                data={
                    'description': 'Replaced faulty MCB and tested all circuits.',
                    'image': (io.BytesIO(VALID_PNG), 'after.png', 'image/png'),
                },
                content_type='multipart/form-data',
                headers=self._hdr(self.prov_token),
            )
        self.assertEqual(ev_res.status_code, 201)
        ev_data = ev_res.get_json()
        self.assertEqual(ev_data['status'], 'in_progress')
        self.assertFalse(ev_data['otp_delivery']['delivered'])
        self.assertEqual(ev_data['otp_delivery']['status'], 'delivery_unavailable')
        self.assertNotIn('otp_hash', ev_data['completion_evidence'])
        self.assertEqual(len(captured['otp']), 6)

        # Duplicate evidence submission blocked
        dup_res = self.client.post(
            f'/api/bookings/{bid}/completion-evidence',
            data={'description': 'Duplicate attempt', 'image': (io.BytesIO(VALID_PNG), 'after2.png', 'image/png')},
            content_type='multipart/form-data',
            headers=self._hdr(self.prov_token),
        )
        self.assertEqual(dup_res.status_code, 409)

        # Trust score still untouched after evidence submission
        with self.app.app_context():
            self.assertEqual(float(TrustMetric.query.filter_by(provider_id=self.prov_id).first().trust_score), 78.5)

        # 5. Customer sees in-app OTP in lifecycle; Provider and Admin do NOT
        cust_life = self.client.get(f'/api/bookings/{bid}/lifecycle', headers=self._hdr(self.cust_token)).get_json()
        self.assertEqual(cust_life['completion_evidence'].get('in_app_otp'), captured['otp'])
        prov_life = self.client.get(f'/api/bookings/{bid}/lifecycle', headers=self._hdr(self.prov_token)).get_json()
        self.assertNotIn('in_app_otp', prov_life['completion_evidence'])
        adm_pre_life = self.client.get(f'/api/bookings/{bid}/lifecycle', headers=self._hdr(self.admin_token)).get_json()
        self.assertNotIn('in_app_otp', adm_pre_life['completion_evidence'])

        # Unauthorized OTP confirmation attempts (other customer, provider, admin)
        self.assertEqual(self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.other_cust_token)).status_code, 403)
        self.assertEqual(self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.prov_token)).status_code, 403)
        self.assertEqual(self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.admin_token)).status_code, 403)

        # Wrong OTP increments attempts
        bad_otp = '000000' if captured['otp'] != '000000' else '111111'
        bad_res = self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': bad_otp}, headers=self._hdr(self.cust_token))
        self.assertEqual(bad_res.status_code, 400)
        self.assertEqual(bad_res.get_json()['completion_evidence']['otp_attempts'], 1)

        # 6. Valid OTP confirms completion -> booking becomes 'completed'
        ok_res = self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.cust_token))
        self.assertEqual(ok_res.status_code, 200)
        self.assertEqual(ok_res.get_json()['status'], 'completed')
        self.assertTrue(ok_res.get_json()['completion_evidence']['customer_confirmed'])

        # Single-use protection
        reuse_res = self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.cust_token))
        self.assertEqual(reuse_res.status_code, 409)

        # 7. Existing 80% balance payment & review workflows
        bal_res = self.client.post(f'/api/payments/booking/{bid}/balance', json={'simulate': 'success'}, headers=self._hdr(self.cust_token))
        self.assertEqual(bal_res.status_code, 200)
        self.assertEqual(bal_res.get_json()['payment']['payment_status'], 'fully_paid')

        rev_res = self.client.post('/api/reviews', json={'booking_id': bid, 'rating': 5, 'review_text': 'Clean work and verified arrival.'}, headers=self._hdr(self.cust_token))
        self.assertEqual(rev_res.status_code, 201)

        # 8. Unified lifecycle endpoint (authorized vs unauthorized)
        self.assertEqual(self.client.get(f'/api/bookings/{bid}/lifecycle', headers=self._hdr(self.other_cust_token)).status_code, 403)
        life_res = self.client.get(f'/api/bookings/{bid}/lifecycle', headers=self._hdr(self.cust_token))
        self.assertEqual(life_res.status_code, 200)
        life = life_res.get_json()
        self.assertTrue(life['arrival_verification']['is_verified'])
        self.assertTrue(life['completion_evidence']['customer_confirmed'])
        self.assertEqual(len(life['provider_portfolio']), 1)
        self.assertEqual(life['payment']['payment_status'], 'fully_paid')
        self.assertEqual(life['review']['rating'], 5)

        # 9. Admin unified booking detail
        adm_res = self.client.get(f'/api/admin/bookings/{bid}', headers=self._hdr(self.admin_token))
        self.assertEqual(adm_res.status_code, 200)
        adm = adm_res.get_json()
        self.assertTrue(adm['arrival_verification']['is_verified'])
        self.assertTrue(adm['completion_evidence']['customer_confirmed'])
        self.assertEqual(len(adm['provider_portfolio']), 1)
        self.assertEqual(adm['payment']['payment_status'], 'fully_paid')

    def test_otp_expiry_and_attempt_limits(self):
        bid = self._create_in_progress_booking()
        self.client.patch(f'/api/bookings/{bid}/status', json={'status': 'in_progress'}, headers=self._hdr(self.prov_token))

        captured = {}
        with patch('routes.booking_routes.send_completion_otp_email', side_effect=lambda e, n, b, o: captured.update({'otp': o}) or {'delivered': False, 'status': 'delivery_unavailable', 'message': 'No SMTP'}):
            self.client.post(
                f'/api/bookings/{bid}/completion-evidence',
                data={'description': 'Completed wiring check.', 'image': (io.BytesIO(VALID_PNG), 'ev.png', 'image/png')},
                content_type='multipart/form-data',
                headers=self._hdr(self.prov_token),
            )

        # Expire OTP
        with self.app.app_context():
            rec = BookingCompletionRecord.query.filter_by(booking_id=bid).first()
            rec.otp_expires_at = datetime.utcnow() - timedelta(minutes=1)
            db.session.commit()

        exp_res = self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.cust_token))
        self.assertEqual(exp_res.status_code, 400)
        self.assertIn('expired', exp_res.get_json()['message'].lower())

        # Attempt limit enforcement
        with self.app.app_context():
            rec = BookingCompletionRecord.query.filter_by(booking_id=bid).first()
            rec.otp_expires_at = datetime.utcnow() + timedelta(minutes=5)
            rec.otp_attempts = 5
            db.session.commit()

        lim_res = self.client.post(f'/api/bookings/{bid}/confirm-completion', json={'otp': captured['otp']}, headers=self._hdr(self.cust_token))
        self.assertEqual(lim_res.status_code, 429)


if __name__ == '__main__':
    unittest.main()
