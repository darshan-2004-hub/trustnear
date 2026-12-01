"""Shared secure image upload validation and storage helper."""
import os
import uuid

ALLOWED_IMAGE_EXTENSIONS = {'jpg', 'jpeg', 'png', 'webp'}
ALLOWED_MIMETYPES = {'image/jpeg', 'image/jpg', 'image/png', 'image/webp'}
MAX_UPLOAD_SIZE = 5 * 1024 * 1024  # 5MB


def validate_and_save_image(file_storage, upload_dir, url_prefix):
    """
    Validate an uploaded image (extension, <=5MB, MIME, binary magic bytes)
    and save it with a UUID filename under upload_dir.

    Returns:
        tuple: (success: bool, result_or_error: dict, status_code: int)
    """
    if not file_storage or file_storage.filename == '':
        return False, {'success': False, 'message': 'Selected file is empty.'}, 400

    ext = file_storage.filename.rsplit('.', 1)[-1].lower() if '.' in file_storage.filename else ''
    if ext not in ALLOWED_IMAGE_EXTENSIONS:
        return False, {
            'success': False,
            'message': f'Unsupported file type. Allowed formats: {", ".join(sorted(ALLOWED_IMAGE_EXTENSIONS))}.'
        }, 400

    file_bytes = file_storage.read()
    if len(file_bytes) > MAX_UPLOAD_SIZE:
        return False, {'success': False, 'message': 'File size exceeds maximum limit of 5MB.'}, 400

    content_type = file_storage.content_type or ''
    if content_type and content_type.lower() not in ALLOWED_MIMETYPES:
        return False, {'success': False, 'message': f'Invalid image format {content_type}.'}, 400

    is_valid_signature = False
    if len(file_bytes) >= 12:
        if ext in ('jpg', 'jpeg') and file_bytes[:3] == b'\xff\xd8\xff':
            is_valid_signature = True
        elif ext == 'png' and file_bytes[:8] == b'\x89PNG\r\n\x1a\n':
            is_valid_signature = True
        elif ext == 'webp' and file_bytes[:4] == b'RIFF' and file_bytes[8:12] == b'WEBP':
            is_valid_signature = True

    if not is_valid_signature:
        return False, {
            'success': False,
            'message': 'Invalid file content: Binary signature does not match a valid JPEG, PNG, or WEBP image.'
        }, 400

    os.makedirs(upload_dir, exist_ok=True)
    filename = f"{uuid.uuid4().hex}.{ext}"
    abs_upload_dir = os.path.abspath(upload_dir)
    dest_path = os.path.abspath(os.path.join(abs_upload_dir, filename))
    if not dest_path.startswith(abs_upload_dir):
        return False, {'success': False, 'message': 'Invalid upload path destination.'}, 400

    with open(dest_path, 'wb') as f:
        f.write(file_bytes)

    return True, {
        'image_url': f"{url_prefix.rstrip('/')}/{filename}",
        'filename': filename,
    }, 201
