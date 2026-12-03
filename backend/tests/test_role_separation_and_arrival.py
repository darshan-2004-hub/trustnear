"""
Tests for Role Separation, Provider Arrival Verification, and Admin Arrival Monitoring.
Uses an isolated in-memory SQLite database so live MySQL records are never touched.
"""
import os
import sys
import io
import unittest
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from flask import Flask
from config import Config
from models.schema_models import db, User, ProviderProfile, Booking, ArrivalVerification, Payment, PriceRevision
from routes.auth_routes import auth_bp
from routes.provider_routes import provider_bp
from routes.booking_routes import booking_bp
from routes.admin_routes import admin_bp
from routes.payment_routes import payment_bp
from werkzeug.security import generate_password_hash

IST = timezone(timedelta(hours=5, minutes=30))


class RoleSeparationAndArrivalTestCase(unittest.TestCase):
    def setUp(self):
        self.app = Flask(__name__)
        self.app.config.from_object(Config)
        self.app.config['SQLALCHEMY_DATABASE_URI'] = 'sqlite:///:memory:'
        self.app.config['TESTING'] = True
        self.app.config['ARRIVAL_VERIFICATION_THRESHOLD_METERS'] = 500.0

        db.init_app(self.app)
        self.app.register_blueprint(auth_bp, url_prefix='/api/auth')
        self.app.register_blueprint(provider_bp, url_prefix='/api/providers')
        self.app.register_blueprint(booking_bp, url_prefix='/api/bookings')
        self.app.register_blueprint(admin_bp, url_prefix='/api/admin')
        self.app.register_blueprint(payment_bp, url_prefix='/api/payments')

        with self.app.app_context():
            db.create_all()
            pw = generate_password_hash('TestPass123!')

            self.customer = User(full_name='Test Customer', email='cust@test.local', phone='9000000001', password_hash=pw, role='customer')
            self.provider1 = User(full_name='Provider One', email='prov1@test.local', phone='9000000002', password_hash=pw, role='provider')
            self.provider2 = User(full_name='Provider Two', email='prov2@test.local', phone='9000000003', password_hash=pw, role='provider')
            self.admin = User(full_name='Admin User', email='admin@test.local', phone='9000000004', password_hash=pw, role='admin')
            db.session.add_all([self.customer, self.provider1, self.provider2, self.admin])
            db.session.flush()

            db.session.add_all([
                ProviderProfile(user_id=self.provider1.id, service_category='Electrician', experience_years=5, verification_status='verified', is_available=True),
                ProviderProfile(user_id=self.provider2.id, service_category='Plumber', experience_years=4, verification_status='verified', is_available=True),
            ])

            now_ist = datetime.now(IST).replace(tzinfo=None)
            soon_dt = now_ist + timedelta(minutes=30)
            future_dt = now_ist + timedelta(days=3)

            self.booking_active = Booking(
                customer_id=self.customer.id,
                provider_id=self.provider1.id,
                service_title='Switchboard Repair',
                service_category='Electrician',
                booking_date=soon_dt.date(),
                booking_time=soon_dt.time(),
                customer_address='Kadri, Mangaluru',
                customer_latitude=12.8850,
                customer_longitude=74.8560,
                agreed_price=500.0,
                status='accepted'
            )
            self.booking_early = Booking(
                customer_id=self.customer.id,
                provider_id=self.provider1.id,
                service_title='Future Fan Install',
                service_category='Electrician',
                booking_date=future_dt.date(),
                booking_time=future_dt.time(),
                customer_address='Bejai, Mangaluru',
                customer_latitude=12.8900,
                customer_longitude=74.8450,
                agreed_price=400.0,
                status='accepted'
            )
            self.booking_no_gps = Booking(
                customer_id=self.customer.id,
                provider_id=self.provider1.id,
                service_title='No GPS Booking',
                service_category='Electrician',
                booking_date=soon_dt.date(),
                booking_time=soon_dt.time(),
                customer_address='Hampankatta, Mangaluru',
                customer_latitude=None,
                customer_longitude=None,
                agreed_price=300.0,
                status='accepted'
            )
            db.session.add_all([self.booking_active, self.booking_early, self.booking_no_gps])
            db.session.commit()

            self.ids = {
                'active': self.booking_active.id,
                'early': self.booking_early.id,
                'no_gps': self.booking_no_gps.id,
                'prov1': self.provider1.id,
            }

        self.client = self.app.test_client()
        self.cust_token = self._login('cust@test.local', 'TestPass123!')
        self.prov1_token = self._login('prov1@test.local', 'TestPass123!')
        self.prov2_token = self._login('prov2@test.local', 'TestPass123!')
        self.admin_token = self._login('admin@test.local', 'TestPass123!')

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()

    def _login(self, email, password):
        res = self.client.post('/api/auth/login', json={'email': email, 'password': password})
        self.assertEqual(res.status_code, 200)
        return res.get_json()['token']

    def _hdr(self, token):
        return {'Authorization': f'Bearer {token}'}

    def test_strict_role_separation(self):
        # Customer blocked from provider analytics & admin endpoints
        self.assertEqual(self.client.get('/api/providers/dashboard/analytics', headers=self._hdr(self.cust_token)).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/stats', headers=self._hdr(self.cust_token)).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/arrivals', headers=self._hdr(self.cust_token)).status_code, 403)

        # Provider blocked from customer booking creation & admin endpoints
        self.assertEqual(self.client.post('/api/bookings', json={}, headers=self._hdr(self.prov1_token)).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/stats', headers=self._hdr(self.prov1_token)).status_code, 403)
        self.assertEqual(self.client.get('/api/admin/arrivals', headers=self._hdr(self.prov1_token)).status_code, 403)

        # Admin blocked from personal customer/provider booking & analytics routes
        self.assertEqual(self.client.get('/api/bookings', headers=self._hdr(self.admin_token)).status_code, 403)
        self.assertEqual(self.client.post('/api/bookings', json={}, headers=self._hdr(self.admin_token)).status_code, 403)
        self.assertEqual(self.client.get('/api/providers/dashboard/analytics', headers=self._hdr(self.admin_token)).status_code, 403)

    def test_arrival_verification_authorization_and_validation(self):
        bid = self.ids['active']

        # Customer cannot verify arrival
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 12.8850, 'longitude': 74.8560}, headers=self._hdr(self.cust_token))
        self.assertEqual(res.status_code, 403)

        # Different provider cannot verify arrival
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 12.8850, 'longitude': 74.8560}, headers=self._hdr(self.prov2_token))
        self.assertEqual(res.status_code, 403)

        # Invalid coordinates rejected
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 0.0, 'longitude': 0.0}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 400)

        # Too early booking rejected
        res = self.client.post(f'/api/bookings/{self.ids["early"]}/verify-arrival', json={'latitude': 12.8900, 'longitude': 74.8450}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 400)

        # Missing service GPS handled safely
        res = self.client.post(f'/api/bookings/{self.ids["no_gps"]}/verify-arrival', json={'latitude': 12.8850, 'longitude': 74.8560}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.get_json()['arrival_verification']['verification_status'], 'location_unavailable')

        # Out-of-range distance rejected (~11 km away)
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 12.9850, 'longitude': 74.8560}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 400)
        self.assertFalse(res.get_json()['verified'])
        self.assertEqual(res.get_json()['arrival_verification']['verification_status'], 'failed_distance')

        # Within threshold (~110m away) succeeds
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 12.8860, 'longitude': 74.8560}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 200)
        data = res.get_json()
        self.assertTrue(data['verified'])
        self.assertEqual(data['arrival_verification']['verification_status'], 'verified')

        # Duplicate verification blocked (409 Conflict)
        res = self.client.post(f'/api/bookings/{bid}/verify-arrival', json={'latitude': 12.8850, 'longitude': 74.8560}, headers=self._hdr(self.prov1_token))
        self.assertEqual(res.status_code, 409)

        # Admin arrival monitoring shows both verified and unverified bookings
        admin_res = self.client.get('/api/admin/arrivals', headers=self._hdr(self.admin_token))
        self.assertEqual(admin_res.status_code, 200)
        admin_data = admin_res.get_json()
        self.assertEqual(admin_data['stats']['verified_count'], 1)
        self.assertEqual(admin_data['stats']['unverified_count'], 2)

    def test_price_revision_and_payment_sync(self):
        bid = self.ids['active']

        # 1. Customer pays 20% advance on ₹500 (= ₹100) while booking is accepted
        adv_res = self.client.post(f'/api/payments/booking/{bid}/advance', json={'simulate': 'success'}, headers=self._hdr(self.cust_token))
        self.assertEqual(adv_res.status_code, 200)
        self.assertEqual(adv_res.get_json()['payment']['advance_amount'], 100.0)

        # 2. Transition booking to in_progress
        st_res = self.client.patch(f'/api/bookings/{bid}/status', json={'status': 'in_progress'}, headers=self._hdr(self.prov1_token))
        self.assertEqual(st_res.status_code, 200)

        # 3. Customer cannot request a price revision (403)
        self.assertEqual(
            self.client.post(f'/api/bookings/{bid}/price-revision', json={'additional_amount': 300, 'reason': 'New MCB'}, headers=self._hdr(self.cust_token)).status_code,
            403
        )

        # 4a. Provider price revision without proof image must be rejected (400)
        no_proof_res = self.client.post(
            f'/api/bookings/{bid}/price-revision',
            json={'additional_amount': 300, 'reason': 'Replaced 16A MCB + 2m wire'},
            headers=self._hdr(self.prov1_token)
        )
        self.assertEqual(no_proof_res.status_code, 400)

        # 4b. Provider requests +₹300 for extra parts with required proof image
        buf = io.BytesIO(b'\x89PNG\r\n\x1a\n' + b'\x00' * 32)
        rev_res = self.client.post(
            f'/api/bookings/{bid}/price-revision',
            data={
                'additional_amount': '300',
                'reason': 'Replaced 16A MCB + 2m wire',
                'proof_image': (buf, 'mcb_proof.png')
            },
            content_type='multipart/form-data',
            headers=self._hdr(self.prov1_token)
        )
        self.assertEqual(rev_res.status_code, 201)
        rev_payload = rev_res.get_json()['price_revision']
        rev_id = rev_payload['id']
        self.assertEqual(rev_payload['proposed_total'], 800.0)
        self.assertTrue(rev_payload.get('proof_image_url', '').startswith('/api/uploads/price_revisions/'))

        # 5. Duplicate pending request blocked (409)
        self.assertEqual(
            self.client.post(f'/api/bookings/{bid}/price-revision', json={'additional_amount': 50, 'reason': 'Another'}, headers=self._hdr(self.prov1_token)).status_code,
            409
        )

        # 6. Provider cannot approve own revision (403)
        self.assertEqual(
            self.client.patch(f'/api/bookings/{bid}/price-revision/{rev_id}', json={'decision': 'approved'}, headers=self._hdr(self.prov1_token)).status_code,
            403
        )

        # 7. Customer approves revision -> agreed_price becomes 800, balance becomes 700 (800 - 100 paid)
        app_res = self.client.patch(
            f'/api/bookings/{bid}/price-revision/{rev_id}',
            json={'decision': 'approved'},
            headers=self._hdr(self.cust_token)
        )
        self.assertEqual(app_res.status_code, 200)
        app_data = app_res.get_json()
        self.assertEqual(app_data['agreed_price'], 800.0)
        self.assertEqual(app_data['payment']['total_amount'], 800.0)
        self.assertEqual(app_data['payment']['balance_amount'], 700.0)

        # 8. Customer GET /api/bookings returns initial_agreed_price=500, agreed_price=800, and approved_extras
        list_res = self.client.get('/api/bookings', headers=self._hdr(self.cust_token))
        self.assertEqual(list_res.status_code, 200)
        b_item = next(b for b in list_res.get_json()['bookings'] if b['id'] == bid)
        self.assertEqual(b_item['initial_agreed_price'], 500.0)
        self.assertEqual(b_item['agreed_price'], 800.0)
        self.assertEqual(len(b_item['approved_extras']), 1)


if __name__ == '__main__':
    unittest.main()
