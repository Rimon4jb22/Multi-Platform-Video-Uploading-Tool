import ipaddress
import os
import urllib.parse

from django.conf import settings
from django.http import HttpResponseBadRequest
from django.middleware.csrf import CsrfViewMiddleware


def _is_private_or_loopback_ip(hostname: str) -> bool:
    if not hostname:
        return False
    try:
        addr = ipaddress.ip_address(hostname.strip('[]'))
    except ValueError:
        return False
    return addr.is_loopback or addr.is_private


def _extract_hostname(host_header: str) -> str:
    raw = (host_header or '').strip()
    if not raw:
        return ''
    if raw.startswith('['):
        end = raw.find(']')
        return raw[1:end] if end != -1 else ''
    return raw.split(':', 1)[0].strip().lower()


def _host_matches_allowed(hostname: str, allowed_hosts: list[str]) -> bool:
    if not hostname:
        return False
    for pattern in allowed_hosts:
        candidate = pattern.strip().lower()
        if not candidate:
            continue
        if candidate == '*':
            return True
        if candidate.startswith('.'):
            if hostname == candidate[1:] or hostname.endswith(candidate):
                return True
        elif hostname == candidate:
            return True
    return False


def _get_active_tunnel_hosts() -> list[str]:
    hosts: list[str] = []
    try:
        from publisher_api import tunnel as _tunnel_mod
        proc = getattr(_tunnel_mod, '_tunnel_proc', None)
        if proc is not None and proc.poll() is None:
            hosts.extend(['.trycloudflare.com', '.lhr.life'])
        active_url = getattr(_tunnel_mod, '_tunnel_url', None)
        if active_url:
            h = urllib.parse.urlparse(active_url).hostname
            if h:
                hosts.append(h.lower())
    except Exception:
        pass
    try:
        from django.core.cache import cache
        cached_host = cache.get('smpmt:active_tunnel_host')
        if isinstance(cached_host, str) and cached_host.strip():
            hosts.append(cached_host.strip().lower())
    except Exception:
        pass
    try:
        support_root = getattr(settings, 'SUPPORT_ROOT', '')
        if support_root:
            host_file = os.path.join(support_root, 'Runtime', 'active_tunnel_host.txt')
            if os.path.isfile(host_file):
                with open(host_file, 'r', encoding='utf-8') as fh:
                    file_host = fh.read().strip().lower()
                if file_host:
                    hosts.append(file_host)
    except Exception:
        pass
    return hosts


class LanHostGuardMiddleware:

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if getattr(settings, 'SMPMT_ALLOW_LAN', False):
            hostname = _extract_hostname(request.META.get('HTTP_HOST', ''))
            explicit = list(getattr(settings, 'SMPMT_EXPLICIT_ALLOWED_HOSTS', []))
            explicit.extend(_get_active_tunnel_hosts())
            if not (_host_matches_allowed(hostname, explicit) or _is_private_or_loopback_ip(hostname)):
                return HttpResponseBadRequest('Disallowed Host')
        return self.get_response(request)


class LanAwareCsrfViewMiddleware(CsrfViewMiddleware):

    def _origin_verified(self, request):
        if super()._origin_verified(request):
            return True
        if not getattr(settings, 'SMPMT_ALLOW_LAN', False):
            return False
        origin = request.META.get('HTTP_ORIGIN', '')
        if not origin:
            return False
        parsed = urllib.parse.urlparse(origin)
        if parsed.scheme != 'http' or not parsed.hostname or not parsed.netloc:
            return False
        if not _is_private_or_loopback_ip(parsed.hostname):
            return False
        try:
            request_host = request.get_host()
        except Exception:
            return False
        return parsed.netloc.lower() == request_host.lower()


class SecurityHeadersMiddleware:

    CSP_POLICY = (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com data:; "
        "img-src 'self' data: blob: https:; "
        "media-src 'self' blob:; "
        "connect-src 'self'; "
        "object-src 'none'; "
        "base-uri 'none'; "
        "frame-ancestors 'none'; "
        "form-action 'self'"
    )
    PERMISSIONS_POLICY = 'camera=(), geolocation=(), microphone=()'

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        response.setdefault('Content-Security-Policy', self.CSP_POLICY)
        response.setdefault('Permissions-Policy', self.PERMISSIONS_POLICY)
        is_signed_media = request.path.startswith('/media/') and bool(request.GET.get('sig'))
        if not is_signed_media:
            response.setdefault('Cross-Origin-Resource-Policy', 'same-origin')
        return response
