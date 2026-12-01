"""Symmetric encryption helper for customer-only in-app OTP display."""
import base64
import hashlib
from cryptography.fernet import Fernet, InvalidToken


def _get_fernet(secret_key):
    digest = hashlib.sha256((secret_key or 'trustnear-dev-secret').encode('utf-8')).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_otp(otp_code, secret_key):
    return _get_fernet(secret_key).encrypt(otp_code.encode('utf-8')).decode('utf-8')


def decrypt_otp(token, secret_key):
    if not token:
        return None
    try:
        return _get_fernet(secret_key).decrypt(token.encode('utf-8')).decode('utf-8')
    except (InvalidToken, Exception):
        return None
