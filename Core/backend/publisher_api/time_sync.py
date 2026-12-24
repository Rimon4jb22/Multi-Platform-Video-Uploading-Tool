
from __future__ import annotations

import datetime
import email.utils
import logging
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

logger = logging.getLogger("publisher_api.time_sync")

NTP_HOSTS = ("time.google.com", "time.cloudflare.com", "pool.ntp.org")
HTTP_TIME_URLS = ("https://www.google.com", "https://1.1.1.1")
NTP_UNIX_EPOCH_DELTA = 2208988800
CACHE_KEY = "smpmt:clock_sync:v1"
CACHE_TTL_SECONDS = 600
REFRESH_INTERVAL_SECONDS = 300
ANCHOR_MAX_AGE_SECONDS = 1800
DRIFT_WARNING_THRESHOLD_SECONDS = 60.0
ACTIVE_OFFSET_THRESHOLD_SECONDS = 5.0

_lock = threading.Lock()
_anchor: dict | None = None


def _os_utc_now() -> datetime.datetime:
    try:
        from django.utils import timezone as dj_timezone
        return dj_timezone.now()
    except Exception:
        return datetime.datetime.now(datetime.timezone.utc)


def _django_cache():
    try:
        from django.conf import settings as dj_settings
        if not dj_settings.configured:
            return None
        from django.core.cache import cache
        return cache
    except Exception:
        return None


def _query_sntp(host: str, timeout: float = 2.0) -> datetime.datetime | None:
    packet = b"\x1b" + 47 * b"\x00"
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.settimeout(timeout)
    try:
        sock.sendto(packet, (host, 123))
        data, _ = sock.recvfrom(48)
        if len(data) < 48:
            return None
        tx_seconds = struct.unpack("!12I", data[:48])[10]
        if tx_seconds <= NTP_UNIX_EPOCH_DELTA:
            return None
        unix_ts = tx_seconds - NTP_UNIX_EPOCH_DELTA
        return datetime.datetime.fromtimestamp(unix_ts, tz=datetime.timezone.utc)
    except OSError:
        return None
    finally:
        sock.close()


def _query_http_date(url: str, timeout: float = 2.5) -> datetime.datetime | None:
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "MPVUT-ClockCheck/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            date_hdr = resp.headers.get("Date")
            if not date_hdr:
                return None
            parsed = email.utils.parsedate_to_datetime(date_hdr)
            if parsed.tzinfo is None:
                parsed = parsed.replace(tzinfo=datetime.timezone.utc)
            return parsed.astimezone(datetime.timezone.utc)
    except (OSError, urllib.error.URLError, ValueError, TypeError):
        return None


def fetch_network_utc(timeout: float = 2.0) -> tuple[datetime.datetime | None, str | None]:
    for host in NTP_HOSTS:
        dt = _query_sntp(host, timeout=timeout)
        if dt is not None:
            return dt, f"ntp:{host}"
    for url in HTTP_TIME_URLS:
        dt = _query_http_date(url, timeout=timeout + 0.5)
        if dt is not None:
            return dt, f"https:{url}"
    return None, None


def sync_network_time(force: bool = False, timeout: float = 2.0) -> dict | None:
    global _anchor
    now_mono = time.monotonic()

    with _lock:
        if not force and _anchor is not None and (now_mono - _anchor["mono_ts"]) < REFRESH_INTERVAL_SECONDS:
            return dict(_anchor)

        cache = _django_cache()
        if not force and cache is not None:
            try:
                cached = cache.get(CACHE_KEY)
            except Exception:
                cached = None
            if isinstance(cached, dict) and "offset_seconds" in cached:
                os_now = _os_utc_now()
                net_ts = os_now.timestamp() + float(cached["offset_seconds"])
                _anchor = {
                    "net_utc_ts": net_ts,
                    "mono_ts": now_mono,
                    "offset_seconds": float(cached["offset_seconds"]),
                    "source": cached.get("source") or "cache",
                    "synced_at_utc": cached.get("synced_at_utc") or os_now.isoformat(),
                }
                return dict(_anchor)

    net_utc, source = fetch_network_utc(timeout=timeout)
    if net_utc is None:
        return dict(_anchor) if _anchor is not None else None

    os_now = _os_utc_now()
    offset_seconds = round(net_utc.timestamp() - os_now.timestamp(), 3)
    mono_after = time.monotonic()
    anchor = {
        "net_utc_ts": net_utc.timestamp(),
        "mono_ts": mono_after,
        "offset_seconds": offset_seconds,
        "source": source,
        "synced_at_utc": net_utc.isoformat(),
    }

    with _lock:
        _anchor = anchor

    cache = _django_cache()
    if cache is not None:
        try:
            cache.set(
                CACHE_KEY,
                {
                    "offset_seconds": offset_seconds,
                    "source": source,
                    "synced_at_utc": net_utc.isoformat(),
                },
                timeout=CACHE_TTL_SECONDS,
            )
        except Exception:
            pass

    return dict(anchor)


def effective_utc_now() -> datetime.datetime:
    os_now = _os_utc_now()
    anchor = _anchor
    now_mono = time.monotonic()

    if anchor is None or (now_mono - anchor["mono_ts"]) >= ANCHOR_MAX_AGE_SECONDS:
        cache = _django_cache()
        if cache is not None:
            try:
                cached = cache.get(CACHE_KEY)
            except Exception:
                cached = None
            if isinstance(cached, dict) and "offset_seconds" in cached:
                offset = float(cached["offset_seconds"])
                if abs(offset) > ACTIVE_OFFSET_THRESHOLD_SECONDS:
                    return os_now + datetime.timedelta(seconds=offset)
                return os_now
        return os_now

    offset = float(anchor.get("offset_seconds", 0.0))
    if abs(offset) <= ACTIVE_OFFSET_THRESHOLD_SECONDS:
        return os_now
    elapsed = max(0.0, now_mono - float(anchor["mono_ts"]))
    return datetime.datetime.fromtimestamp(float(anchor["net_utc_ts"]) + elapsed, tz=datetime.timezone.utc)


def get_clock_status(refresh_if_missing: bool = False) -> dict:
    if refresh_if_missing and _anchor is None:
        sync_network_time(force=False, timeout=1.5)

    os_now = _os_utc_now()
    soft_now = effective_utc_now()
    anchor = _anchor
    drift_seconds = round(soft_now.timestamp() - os_now.timestamp(), 1)
    synced = anchor is not None
    if synced and abs(drift_seconds) <= ACTIVE_OFFSET_THRESHOLD_SECONDS:
        drift_seconds = round(float(anchor.get("offset_seconds", 0.0)), 1)

    return {
        "serverUtcNow": os_now.isoformat(),
        "softwareUtcNow": soft_now.isoformat(),
        "driftSeconds": drift_seconds,
        "drifted": abs(drift_seconds) > DRIFT_WARNING_THRESHOLD_SECONDS,
        "synced": synced,
        "source": anchor.get("source") if anchor else None,
        "usingSoftwareClock": synced and abs(drift_seconds) > ACTIVE_OFFSET_THRESHOLD_SECONDS,
    }


def reset_clock_sync_state() -> None:
    global _anchor
    with _lock:
        _anchor = None
    cache = _django_cache()
    if cache is not None:
        try:
            cache.delete(CACHE_KEY)
        except Exception:
            pass


def _try_sync_host_clock(net_utc: datetime.datetime) -> bool:
    if sys.platform.startswith("win"):
        return False
    formatted = net_utc.strftime("%Y-%m-%d %H:%M:%S")
    try:
        res = subprocess.run(
            ["date", "-u", "-s", formatted],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        return res.returncode == 0
    except OSError:
        return False


def _run_startup_check(sync_host: bool = False) -> int:
    net_utc, source = fetch_network_utc(timeout=2.5)
    os_now = datetime.datetime.now(datetime.timezone.utc)
    if net_utc is None:
        print("[MPVUT] Clock check: offline or NTP/HTTPS unreachable; using host OS clock.")
        return 0
    drift = round(net_utc.timestamp() - os_now.timestamp(), 1)
    if abs(drift) > DRIFT_WARNING_THRESHOLD_SECONDS:
        hours = round(drift / 3600.0, 2)
        print(
            f"[MPVUT] WARNING: Host OS clock drift detected ({drift:+.1f}s / {hours:+.2f}h) "
            f"via {source}. Host={os_now.strftime('%Y-%m-%d %H:%M:%S UTC')}, "
            f"Network={net_utc.strftime('%Y-%m-%d %H:%M:%S UTC')}."
        )
        if sync_host and _try_sync_host_clock(net_utc):
            print(f"[MPVUT] Host OS clock synchronized to {net_utc.strftime('%Y-%m-%d %H:%M:%S UTC')}.")
            return 0
        if sync_host:
            print("[MPVUT] Host OS clock could not be adjusted (no SYS_TIME permission); software network-synced UTC clock will be used.")
        else:
            print("[MPVUT] Software network-synced UTC clock will be used for scheduling.")
    else:
        print(f"[MPVUT] Clock check: OK (drift {drift:+.1f}s via {source}).")
    return 0


if __name__ == "__main__":
    if "--startup-check" in sys.argv:
        raise SystemExit(_run_startup_check(sync_host="--sync-host" in sys.argv))
