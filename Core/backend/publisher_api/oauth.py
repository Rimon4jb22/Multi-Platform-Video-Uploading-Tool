import json
import logging
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

logger = logging.getLogger('publisher_api.oauth')


class OAuthProviderError(Exception):
    pass


def log_debug(msg):
    try:
        from django.conf import settings
        if not settings.configured or not getattr(settings, 'DEBUG', False):
            return
        log_file = settings.SUPPORT_ROOT / 'Temp' / 'oauth_debug.log'
        log_file.parent.mkdir(parents=True, exist_ok=True)
        with open(log_file, 'a', encoding='utf-8') as f:
            f.write(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}\n")
    except Exception as e:
        logger.error(f"Failed to write OAuth debug log: {e}")


def call_json(url, *, method='GET', params=None, data=None, headers=None):
    if params:
        url += ('&' if '?' in url else '?') + urlencode(params)
    body = urlencode(data).encode('utf-8') if data is not None else None
    request_headers = {'Accept': 'application/json', **(headers or {})}
    if data is not None:
        request_headers['Content-Type'] = 'application/x-www-form-urlencoded'
    request = Request(url, data=body, headers=request_headers, method=method)
    try:
        with urlopen(request, timeout=20) as response:
            payload = json.loads(response.read().decode('utf-8'))
    except HTTPError as exc:
        raw_error = ''
        try:
            raw_error = exc.read().decode('utf-8')
        except Exception as e:
            logger.error(f"Failed to read OAuth HTTP {exc.code} error body: {e}")
        raise OAuthProviderError(f'Platform error ({exc.code}): {raw_error or exc.reason}') from exc
    except (URLError, TimeoutError, ValueError) as exc:
        raise OAuthProviderError(f'Connection error: {exc}') from exc
    if not isinstance(payload, dict):
        raise OAuthProviderError('Invalid response payload from platform.')
    err = payload.get('error')
    if err and err != 'ok' and not (isinstance(err, dict) and err.get('code') in ('ok', 0, '0', None)):
        raise OAuthProviderError(f'Platform rejected authorization: {err}')
    return payload


def refresh_tiktok_token(asset):
    from .crypto import encrypt_text, load_encrypted_json
    from .models import PlatformApiConfig

    credentials = load_encrypted_json(asset.encrypted_credentials)

    refresh_token = credentials.get('refreshToken')
    access_token = credentials.get('accessToken')

    if not refresh_token:
        return access_token

    config = PlatformApiConfig.objects.filter(platform='TikTok').first()
    if not config or not config.client_id:
        return access_token

    try:
        secrets = load_encrypted_json(config.encrypted_secrets)
        client_secret = secrets.get('clientSecret', '')
        if not client_secret:
            return access_token

        token_data = call_json(
            'https://open.tiktokapis.com/v2/oauth/token/',
            method='POST',
            data={
                'client_key': config.client_id,
                'client_secret': client_secret,
                'grant_type': 'refresh_token',
                'refresh_token': refresh_token,
            },
        )
        data_block = token_data.get('data', {}) if isinstance(token_data.get('data'), dict) else {}
        new_access = data_block.get('access_token') or token_data.get('access_token')
        new_refresh = data_block.get('refresh_token') or token_data.get('refresh_token')

        if new_access:
            credentials['accessToken'] = new_access
            if new_refresh:
                credentials['refreshToken'] = new_refresh
            asset.encrypted_credentials = encrypt_text(json.dumps(credentials))
            asset.save(update_fields=['encrypted_credentials', 'updated_at'])
            return new_access
    except Exception as e:
        logger.error(f"Could not refresh TikTok token for asset {asset.pk}: {e}")

    return access_token


def instagram_graph_base(credentials=None):
    login_method = (credentials or {}).get('loginMethod', 'facebook_login')
    host = 'graph.instagram.com' if login_method == 'instagram_login' else 'graph.facebook.com'
    return f'https://{host}/v26.0'


def refresh_instagram_token(asset):
    from .crypto import encrypt_text, load_encrypted_json
    credentials = load_encrypted_json(asset.encrypted_credentials)
    token = credentials.get('accessToken') or credentials.get('token')
    if credentials.get('loginMethod') != 'instagram_login' or not token:
        return token

    try:
        expires_at = float(credentials.get('expiresAt') or 0)
    except (TypeError, ValueError):
        return token
    if not expires_at or expires_at - time.time() > 7 * 24 * 60 * 60:
        return token
    if expires_at - time.time() < 24 * 60 * 60:
        logger.warning('Instagram long-lived token is too close to expiry to refresh safely for asset %s', asset.pk)
        return token

    try:
        refreshed = call_json(
            'https://graph.instagram.com/refresh_access_token',
            params={'grant_type': 'ig_refresh_token', 'access_token': token},
        )
        new_token = refreshed.get('access_token')
        if not new_token:
            return token
        credentials['accessToken'] = new_token
        credentials['expiresAt'] = time.time() + float(refreshed.get('expires_in') or 0)
        asset.encrypted_credentials = encrypt_text(json.dumps(credentials))
        asset.save(update_fields=['encrypted_credentials', 'updated_at'])
        return new_token
    except Exception as exc:
        logger.warning('Instagram token refresh failed for asset %s: %s', asset.pk, exc)
        return token


def account_identity(platform, token, auth_method='facebook_login'):
    if platform == 'Facebook':
        data = call_json('https://graph.facebook.com/v26.0/me/accounts', params={
            'fields': 'id,name,access_token', 'access_token': token,
        })
        return data.get('data', [])
    if platform == 'YouTube':
        data = call_json('https://www.googleapis.com/youtube/v3/channels', params={
            'part': 'snippet', 'mine': 'true',
        }, headers={'Authorization': f'Bearer {token}'})
        return data.get('items', [])
    if platform == 'TikTok':
        try:
            data = call_json('https://open.tiktokapis.com/v2/user/info/', params={
                'fields': 'open_id,display_name,avatar_url',
            }, headers={'Authorization': f'Bearer {token}'})
            data_block = data.get('data', {}) if isinstance(data.get('data'), dict) else {}
            user = data_block.get('user', {}) if isinstance(data_block.get('user'), dict) else data_block
            return [user] if user else []
        except Exception as e:
            logger.error(f"Failed to fetch TikTok user identity: {e}")
            return []
    if platform == 'Instagram':
        if auth_method == 'unified_login':
            business = call_json('https://graph.facebook.com/v26.0/me', params={
                'fields': 'client_business_id', 'access_token': token,
            })
            data = call_json('https://graph.facebook.com/v26.0/me/assigned_instagram_accounts', params={
                'fields': 'id,username', 'access_token': token,
            })
            business_id = str(business.get('client_business_id') or '')
            return [
                {
                    'id': str(item.get('id') or ''),
                    'username': item.get('username', ''),
                    'access_token': token,
                    'client_business_id': business_id,
                }
                for item in data.get('data', [])
                if item.get('id')
            ]
        if auth_method == 'instagram_login':
            data = call_json('https://graph.instagram.com/v26.0/me', params={
                'fields': 'user_id,username,name,account_type',
                'access_token': token,
            })
            if isinstance(data.get('data'), list) and data['data']:
                data = data['data'][0]
            user_id = data.get('user_id') or data.get('id')
            return [{
                'id': str(user_id or ''),
                'username': data.get('username', ''),
                'name': data.get('name', ''),
                'account_type': data.get('account_type', ''),
                'access_token': token,
            }] if user_id else []
        data = call_json('https://graph.facebook.com/v26.0/me/accounts', params={
            'fields': 'id,name,access_token,instagram_business_account{id,username,name},connected_instagram_account{id,username,name}',
            'access_token': token,
        })
        pages = data.get('data', [])
        identities = []
        for item in pages:
            ig = item.get('instagram_business_account') or item.get('connected_instagram_account')
            if ig and ig.get('id'):
                identities.append({
                    'id': str(ig['id']),
                    'username': ig.get('username', ''),
                    'name': ig.get('name') or item.get('name', ''),
                    'access_token': item.get('access_token') or token,
                    'page_id': item.get('id'),
                })
        if not identities:
            page_summary = [
                {'id': p.get('id'), 'name': p.get('name'), 'keys': sorted(p.keys())}
                for p in pages if isinstance(p, dict)
            ]
            logger.warning(f"Instagram /me/accounts returned {len(pages)} pages with 0 IG accounts: {page_summary}")
        return identities
    data = call_json('https://graph.facebook.com/v26.0/me', params={
        'fields': 'id,name',
        'access_token': token,
    })
    return [data]
