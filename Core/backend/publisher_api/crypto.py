import base64
import hashlib
import json

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings


def _fernet():
    key = base64.urlsafe_b64encode(hashlib.sha256(settings.SECRET_KEY.encode('utf-8')).digest())
    return Fernet(key)


def encrypt_text(value):
    if not value:
        return ''
    return _fernet().encrypt(value.encode('utf-8')).decode('ascii')


def decrypt_text(value):
    if not value:
        return ''
    try:
        return _fernet().decrypt(value.encode('ascii')).decode('utf-8')
    except (InvalidToken, ValueError):
        return ''


def load_encrypted_json(encrypted_value):
    if not encrypted_value:
        return {}
    decrypted = decrypt_text(encrypted_value)
    if not decrypted:
        return {}
    try:
        data = json.loads(decrypted)
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}
