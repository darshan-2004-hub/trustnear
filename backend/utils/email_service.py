"""Real email delivery helper for booking completion OTPs."""
import os
import smtplib
from email.message import EmailMessage


def send_completion_otp_email(recipient_email, customer_name, booking, otp_code):
    """
    Deliver a 6-digit completion OTP via SMTP if real email credentials are configured.
    Never fakes or simulates delivery when SMTP configuration is absent.
    """
    smtp_host = os.getenv('SMTP_HOST', '').strip()
    smtp_port = int(os.getenv('SMTP_PORT', '587'))
    smtp_user = os.getenv('SMTP_USER', '').strip()
    smtp_password = os.getenv('SMTP_PASSWORD', '').strip()
    smtp_from = os.getenv('SMTP_FROM', smtp_user or 'noreply@trustnear.local').strip()
    use_tls_env = os.getenv('SMTP_USE_TLS', '').strip().lower()
    use_tls = (smtp_port != 1025) if not use_tls_env else (use_tls_env in ('1', 'true', 'yes'))

    is_local_relay = smtp_host in ('localhost', '127.0.0.1')
    if not smtp_host or (not is_local_relay and (not smtp_user or not smtp_password)):
        return {
            'delivered': False,
            'status': 'delivery_unavailable',
            'message': (
                'Real email delivery service is not configured '
                '(missing SMTP_HOST, SMTP_USER, or SMTP_PASSWORD).'
            ),
        }

    msg = EmailMessage()
    msg['Subject'] = f'TrustNear Completion OTP for Booking #{booking.id}'
    msg['From'] = smtp_from
    msg['To'] = recipient_email
    msg.set_content(
        f"Hello {customer_name},\n\n"
        f"Your service provider has submitted completion evidence for Booking #{booking.id} "
        f"({booking.service_title}).\n\n"
        f"Your 6-digit completion confirmation OTP is: {otp_code}\n"
        f"This code expires in 5 minutes and can only be used once.\n\n"
        f"If you did not expect this message, please do not share this code.\n"
    )

    try:
        with smtplib.SMTP(smtp_host, smtp_port, timeout=10) as server:
            if use_tls:
                server.starttls()
            if smtp_user and smtp_password:
                server.login(smtp_user, smtp_password)
            server.send_message(msg)
        return {
            'delivered': True,
            'status': 'sent',
            'message': f'Completion OTP sent to {recipient_email}.',
        }
    except Exception as exc:
        return {
            'delivered': False,
            'status': 'failed',
            'message': f'Email delivery failed: {str(exc)}',
        }
