
import atexit
import ipaddress
import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.parse
import urllib.error
import urllib.request
from django.conf import settings

logger = logging.getLogger('publisher_api.tunnel')

_lock = threading.Lock()
_tunnel_proc = None
_tunnel_url = None
_tunnel_provider = None
_last_tunnel_failure_at = None
_last_tunnel_failure_reason = ''
_added_tunnel_hosts = set()
_added_tunnel_origins = set()
_instagram_lease_lock = threading.Lock()
_instagram_tunnel_leases = set()


def reserve_instagram_tunnel_lease(job_id):
    key = str(job_id)
    with _instagram_lease_lock:
        if key in _instagram_tunnel_leases:
            return False
        _instagram_tunnel_leases.add(key)
        return True


def release_instagram_tunnel_lease(job_id):
    with _instagram_lease_lock:
        key = str(job_id)
        if key not in _instagram_tunnel_leases:
            return False
        _instagram_tunnel_leases.remove(key)
        if not _instagram_tunnel_leases:
            configured = (
                (getattr(settings, 'PUBLIC_TUNNEL_URL', '') or '')
                or os.environ.get('PUBLIC_TUNNEL_URL', '')
            ).strip()
            if not configured:
                stop_tunnel()
        return True


def _tunnel_host_file_path():
    support_root = getattr(settings, 'SUPPORT_ROOT', '')
    if not support_root:
        return None
    return os.path.join(support_root, 'Runtime', 'active_tunnel_host.txt')


def _register_tunnel_host(url):
    if not url:
        return
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname
    if host:
        if host not in settings.ALLOWED_HOSTS:
            settings.ALLOWED_HOSTS.append(host)
            _added_tunnel_hosts.add(host)
        try:
            from django.core.cache import cache
            cache.set('smpmt:active_tunnel_host', host.lower(), timeout=3600)
        except Exception:
            pass
        try:
            host_file = _tunnel_host_file_path()
            if host_file:
                os.makedirs(os.path.dirname(host_file), exist_ok=True)
                with open(host_file, 'w', encoding='utf-8') as fh:
                    fh.write(host.lower())
        except OSError:
            pass
    if parsed.scheme and parsed.netloc:
        origin = f'{parsed.scheme}://{parsed.netloc}'
        trusted = getattr(settings, 'CSRF_TRUSTED_ORIGINS', None)
        if isinstance(trusted, list) and origin not in trusted:
            trusted.append(origin)
            _added_tunnel_origins.add(origin)


def _unregister_tunnel_hosts():
    for host in list(_added_tunnel_hosts):
        if host in settings.ALLOWED_HOSTS:
            settings.ALLOWED_HOSTS.remove(host)
        _added_tunnel_hosts.discard(host)
    trusted = getattr(settings, 'CSRF_TRUSTED_ORIGINS', None)
    if isinstance(trusted, list):
        for origin in list(_added_tunnel_origins):
            if origin in trusted:
                trusted.remove(origin)
            _added_tunnel_origins.discard(origin)
    try:
        from django.core.cache import cache
        cache.delete('smpmt:active_tunnel_host')
    except Exception:
        pass
    try:
        host_file = _tunnel_host_file_path()
        if host_file and os.path.exists(host_file):
            os.remove(host_file)
    except OSError:
        pass


def _find_cloudflared_binary():
    system_binary = shutil.which('cloudflared')
    if system_binary:
        try:
            result = subprocess.run(
                [system_binary, '--version'], capture_output=True, timeout=10, check=False
            )
            if result.returncode == 0:
                return system_binary
        except (OSError, subprocess.SubprocessError):
            pass

    bin_dir = os.path.normpath(os.path.join(settings.SUPPORT_ROOT, 'Bin'))
    for candidate in ('cloudflared.exe', 'cloudflared'):
        project_bin = os.path.join(bin_dir, candidate)
        if os.path.isfile(project_bin):
            try:
                result = subprocess.run(
                    [project_bin, '--version'], capture_output=True, timeout=10, check=False
                )
                if result.returncode == 0:
                    return project_bin
            except (OSError, subprocess.SubprocessError):
                pass

    return None


def _public_https_origin_candidates():
    candidates = []
    configured = (
        (getattr(settings, 'PUBLIC_TUNNEL_URL', '') or '')
        or os.environ.get('PUBLIC_TUNNEL_URL', '')
    ).strip().rstrip('/')
    raw_hosts = []
    if configured:
        raw_hosts.append(configured)
    raw_hosts.extend(getattr(settings, 'ALLOWED_HOSTS', []))

    seen = set()
    for raw_host in raw_hosts:
        raw_host = str(raw_host or '').strip()
        if not raw_host or raw_host == '*' or raw_host.startswith('.'):
            continue
        candidate = raw_host if '://' in raw_host else f'https://{raw_host}'
        parsed = urllib.parse.urlparse(candidate)
        hostname = (parsed.hostname or '').rstrip('.').lower()
        if parsed.scheme.lower() != 'https' or not hostname:
            continue
        if hostname == 'localhost' or hostname.endswith(('.localhost', '.local', '.test', '.trycloudflare.com')):
            continue
        try:
            address = ipaddress.ip_address(hostname)
        except ValueError:
            if '.' not in hostname:
                continue
        else:
            if not address.is_global:
                continue
        origin = f'https://{parsed.netloc}'
        if origin not in seen:
            seen.add(origin)
            candidates.append((origin, hostname))
    return candidates


def _has_public_dns_answer(hostname, timeout=2):
    try:
        ipaddress.ip_address(hostname)
        return True
    except ValueError:
        pass

    for record_type in ('A', 'AAAA'):
        dns_url = (
            'https://dns.google/resolve?name='
            f'{urllib.parse.quote(hostname)}&type={record_type}'
        )
        try:
            request = urllib.request.Request(dns_url)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                payload = json.loads(response.read().decode('utf-8'))
            if payload.get('Status') != 0:
                continue
            for answer in payload.get('Answer') or []:
                try:
                    if ipaddress.ip_address(answer.get('data', '')).is_global:
                        return True
                except ValueError:
                    continue
        except Exception as exc:
            logger.debug('Public DNS check failed for %s (%s): %s', hostname, record_type, exc)
    return False


def discover_public_https_origin(timeout=3):
    for origin, hostname in _public_https_origin_candidates():
        if not _has_public_dns_answer(hostname, timeout=timeout):
            logger.info('Skipping HTTPS media origin %s: no public DNS answer.', origin)
            continue
        probe_url = f'{origin}/api/auth/status/'
        try:
            request = urllib.request.Request(probe_url, method='GET')
            with urllib.request.urlopen(request, timeout=timeout) as response:
                final_url = urllib.parse.urlparse(response.geturl())
                if (
                    200 <= response.status < 300
                    and final_url.scheme == 'https'
                    and (final_url.hostname or '').lower() == hostname
                ):
                    logger.info('Using verified public HTTPS media origin: %s', origin)
                    return origin
        except Exception as exc:
            logger.info('Skipping HTTPS media origin %s: HTTPS probe failed (%s).', origin, exc)
    return ''


def _terminate_proc(proc):
    if not proc or proc.poll() is not None:
        return
    try:
        proc.terminate()
        proc.wait(timeout=3)
    except Exception as e:
        logger.error(f"Failed to terminate tunnel process gracefully: {e}")
        try:
            proc.kill()
        except Exception as kill_err:
            logger.error(f"Failed to kill cloudflared process: {kill_err}")


def _default_tunnel_local_port():
    raw = str(os.environ.get('SMPMT_TUNNEL_LOCAL_PORT', '1028')).strip()
    try:
        port = int(raw)
        return port if 1 <= port <= 65535 else 1028
    except ValueError:
        return 1028


def _ensure_cloudflare_tunnel_url(local_port=None, timeout=20):
    global _tunnel_proc, _tunnel_url, _tunnel_provider, _last_tunnel_failure_at, _last_tunnel_failure_reason
    local_port = local_port or _default_tunnel_local_port()

    with _lock:
        if _tunnel_proc and _tunnel_proc.poll() is None and _tunnel_url:
            return _tunnel_url if _tunnel_provider == 'cloudflare' else None

        if _last_tunnel_failure_at is not None and time.time() - _last_tunnel_failure_at < 60:
            _last_tunnel_failure_reason = 'Cloudflare Quick Tunnel was skipped after a recent verification failure.'
            logger.warning(_last_tunnel_failure_reason)
            return None

        if _tunnel_proc:
            _terminate_proc(_tunnel_proc)
            _tunnel_proc = None
            _tunnel_url = None
            _tunnel_provider = None

        bin_path = _find_cloudflared_binary()
        if not bin_path:
            _last_tunnel_failure_reason = 'cloudflared executable was not found.'
            logger.warning(_last_tunnel_failure_reason)
            return None

        logger.info('Starting Cloudflare Quick Tunnel on port %s...', local_port)
        cmd = [bin_path, 'tunnel', '--url', f'http://127.0.0.1:{local_port}', '--protocol', 'http2']
        try:
            _tunnel_proc = subprocess.Popen(
                cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True,
                encoding='utf-8', errors='replace'
            )
        except Exception as exc:
            _last_tunnel_failure_reason = f'Could not start cloudflared ({type(exc).__name__}: {exc}).'
            logger.error(_last_tunnel_failure_reason)
            _tunnel_proc = None
            _tunnel_url = None
            return None

        url_pattern = re.compile(r'https://[a-zA-Z0-9-]+\.trycloudflare\.com')
        conn_pattern = re.compile(r'Registered tunnel connection')
        found_url_event = threading.Event()
        connected_event = threading.Event()
        captured = {'url': None}

        def _read_and_drain_stderr(proc):
            try:
                for line in iter(proc.stderr.readline, ''):
                    if not found_url_event.is_set():
                        match = url_pattern.search(line)
                        if match:
                            captured['url'] = match.group(0).rstrip('/')
                            found_url_event.set()
                    if conn_pattern.search(line):
                        connected_event.set()
            except Exception as exc:
                logger.error('Cloudflare stderr reader error: %s', exc)

        threading.Thread(target=_read_and_drain_stderr, args=(_tunnel_proc,), daemon=True).start()
        deadline = time.time() + timeout
        while time.time() < deadline:
            if found_url_event.is_set() and connected_event.is_set():
                break
            time.sleep(0.2)
            if _tunnel_proc.poll() is not None:
                _last_tunnel_failure_reason = f'cloudflared exited with code {_tunnel_proc.poll()} before connecting.'
                break

        captured_url = captured['url']
        if not captured_url:
            if not _last_tunnel_failure_reason:
                _last_tunnel_failure_reason = f'Cloudflare did not provide a Quick Tunnel URL within {timeout} seconds.'
            _terminate_proc(_tunnel_proc)
            _tunnel_proc = None
            _tunnel_url = None
            _tunnel_provider = None
            _last_tunnel_failure_at = time.time()
            logger.warning(_last_tunnel_failure_reason)
            return None

        _register_tunnel_host(captured_url)
        tunnel_host = urllib.parse.urlparse(captured_url).hostname or ''
        dns_url = f"https://dns.google/resolve?name={urllib.parse.quote(tunnel_host)}&type=A"
        probe_url = f"{captured_url}/api/auth/status/"
        probe_deadline = time.time() + 90
        verified = False
        failed_stage = 'public DNS lookup'
        last_probe_error = 'DNS record or HTTPS route did not become ready before timeout'
        while time.time() < probe_deadline:
            if _tunnel_proc.poll() is not None:
                failed_stage = 'Cloudflare process'
                last_probe_error = 'cloudflared exited before the public route became ready'
                break
            try:
                with urllib.request.urlopen(urllib.request.Request(dns_url), timeout=3) as d_resp:
                    d_data = json.loads(d_resp.read().decode('utf-8'))
                if d_data.get('Status') != 0 or not d_data.get('Answer'):
                    failed_stage = 'public DNS lookup'
                    last_probe_error = f"DNS response not propagated (status={d_data.get('Status')!r})"
                    time.sleep(1)
                    continue
                failed_stage = 'public HTTPS probe'
                req = urllib.request.Request(probe_url, method='GET')
                with urllib.request.urlopen(req, timeout=4) as resp:
                    if 200 <= resp.status < 500:
                        verified = True
                        break
            except urllib.error.HTTPError as exc:
                if failed_stage == 'public HTTPS probe' and 400 <= exc.code < 500:
                    verified = True
                    break
                last_probe_error = f'{failed_stage} returned HTTP {exc.code}'
                time.sleep(1)
            except Exception as exc:
                last_probe_error = f'{failed_stage} failed ({type(exc).__name__}: {exc})'
                time.sleep(1)

        if not verified:
            _last_tunnel_failure_reason = f'Cloudflare failed {failed_stage}: {last_probe_error}.'
            logger.warning(_last_tunnel_failure_reason)
            _terminate_proc(_tunnel_proc)
            _tunnel_proc = None
            _tunnel_url = None
            _tunnel_provider = None
            _unregister_tunnel_hosts()
            _last_tunnel_failure_at = time.time()
            return None

        _tunnel_url = captured_url
        _tunnel_provider = 'cloudflare'
        _last_tunnel_failure_at = None
        _last_tunnel_failure_reason = ''
        logger.info('Verified Cloudflare Quick Tunnel active at %s', _tunnel_url)
        return _tunnel_url


def _find_ssh_binary(name):
    found = shutil.which(name)
    if found and not found.lower().endswith(('ssh.bat', 'ssh.cmd')):
        return found
    if os.name == 'nt':
        candidate = os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'System32', 'OpenSSH', f'{name}.exe')
        if os.path.isfile(candidate):
            return candidate
    return None


def _verified_localhost_run_known_hosts(ssh_keyscan, ssh_keygen):
    expected = 'SHA256:pG6qrBxubYfWa1Zadu/V0NUgjEDiBds/7e2xzte/QNM'
    trust_dir = os.path.join(settings.SUPPORT_ROOT, 'Temp', 'Tunnel')
    os.makedirs(trust_dir, exist_ok=True)
    known_hosts = os.path.join(trust_dir, 'localhost-run-known-hosts')
    try:
        scan = subprocess.run(
            [ssh_keyscan, '-T', '8', '-t', 'ed25519', 'localhost.run'],
            capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=10, check=False,
        )
        if scan.returncode != 0 or not scan.stdout.strip():
            return None, f'ssh-keyscan could not retrieve localhost.run host key (exit {scan.returncode}).'
        with open(known_hosts, 'w', encoding='utf-8', newline='\n') as hosts_file:
            hosts_file.write(scan.stdout)
        fingerprint = subprocess.run(
            [ssh_keygen, '-lf', known_hosts], capture_output=True, text=True,
            encoding='utf-8', errors='replace', timeout=8, check=False,
        )
        fingerprints = re.findall(r'\bSHA256:[A-Za-z0-9+/]+', fingerprint.stdout)
        if fingerprint.returncode != 0 or fingerprints != [expected]:
            try:
                os.remove(known_hosts)
            except OSError:
                pass
            return None, 'localhost.run ED25519 host key did not match its published fingerprint.'
        return known_hosts, ''
    except Exception as exc:
        return None, f'Could not verify localhost.run SSH host identity ({type(exc).__name__}: {exc}).'


def _localhost_run_registration_url(line):
    address = None
    try:
        event = json.loads(line)
        if event.get('event') == 'run.localhost.tunnel.registered':
            address = (event.get('data') or {}).get('address')
        elif event.get('event') == 'tcpip-forward' and event.get('status') == 'success':
            address = event.get('address')
    except (json.JSONDecodeError, AttributeError, TypeError):
        pass

    if address:
        candidate = urllib.parse.urlparse(address if '://' in address else f'https://{address}')
        hostname = (candidate.hostname or '').lower()
        if candidate.scheme != 'https' or not hostname:
            return None
    else:
        if 'tunneled with tls termination' not in line.lower():
            return None
        match = re.search(r'https://([a-zA-Z0-9.-]+)', line)
        if not match:
            return None
        hostname = match.group(1).rstrip('.').lower()
        allocated = re.search(r'(?<![\w.-])([a-zA-Z0-9.-]+\.(?:lhr\.life|localhost\.run))\s+tunneled with tls termination', line, re.I)
        if allocated and allocated.group(1).lower() != hostname:
            return None

    if hostname == 'admin.localhost.run':
        return None
    if not (hostname.endswith('.lhr.life') or hostname.endswith('.localhost.run')):
        return None
    return f'https://{hostname}'


def _is_localhost_run_health_response(response, expected_hostname):
    try:
        final_url = urllib.parse.urlparse(response.geturl())
        payload = json.loads(response.read().decode('utf-8'))
        return (
            response.status == 200
            and final_url.scheme == 'https'
            and (final_url.hostname or '').lower() == expected_hostname.lower()
            and isinstance(payload, dict)
            and isinstance(payload.get('bootstrapRequired'), bool)
        )
    except (AttributeError, TypeError, ValueError, UnicodeDecodeError):
        return False


def _ensure_localhost_run_tunnel(local_port=None, timeout=20):
    global _tunnel_proc, _tunnel_url, _tunnel_provider, _last_tunnel_failure_reason
    local_port = local_port or _default_tunnel_local_port()
    with _lock:
        ssh = _find_ssh_binary('ssh')
        keyscan = _find_ssh_binary('ssh-keyscan')
        keygen = _find_ssh_binary('ssh-keygen')
        if not ssh or not keyscan or not keygen:
            _last_tunnel_failure_reason = 'OpenSSH ssh, ssh-keyscan, or ssh-keygen executable is unavailable.'
            logger.warning(_last_tunnel_failure_reason)
            return None
        known_hosts, trust_error = _verified_localhost_run_known_hosts(keyscan, keygen)
        if not known_hosts:
            _last_tunnel_failure_reason = trust_error
            logger.warning(_last_tunnel_failure_reason)
            return None

        null_hosts = 'NUL' if os.name == 'nt' else '/dev/null'
        cmd = [
            ssh, '-T', '-R', f'80:127.0.0.1:{local_port}',
            '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15',
            '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes',
            '-o', 'StrictHostKeyChecking=yes',
            '-o', f'UserKnownHostsFile={known_hosts}', '-o', f'GlobalKnownHostsFile={null_hosts}',
            'nokey@localhost.run', '--', '--output', 'json',
        ]
        try:
            _tunnel_proc = subprocess.Popen(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                encoding='utf-8', errors='replace', bufsize=1, stdin=subprocess.DEVNULL,
            )
        except Exception as exc:
            _last_tunnel_failure_reason = f'Could not start OpenSSH tunnel ({type(exc).__name__}: {exc}).'
            logger.warning(_last_tunnel_failure_reason)
            _tunnel_proc = None
            return None

        found = threading.Event()
        captured = {'url': None, 'last_line': ''}

        def _read_ssh_output(proc):
            try:
                for line in iter(proc.stdout.readline, ''):
                    captured['last_line'] = line.strip()[:400]
                    registration_url = _localhost_run_registration_url(line)
                    if registration_url and not found.is_set():
                        captured['url'] = registration_url
                        found.set()
            except Exception as exc:
                logger.warning('OpenSSH tunnel output reader failed: %s', exc)

        threading.Thread(target=_read_ssh_output, args=(_tunnel_proc,), daemon=True).start()
        deadline = time.time() + max(timeout, 20)
        while time.time() < deadline and not found.is_set():
            if _tunnel_proc.poll() is not None:
                break
            time.sleep(0.2)
        tunnel_url = captured['url']
        if not tunnel_url:
            code = _tunnel_proc.poll()
            _last_tunnel_failure_reason = (
                f'OpenSSH did not provide a localhost.run HTTPS URL within {max(timeout, 20)} seconds '
                f'(exit={code}, last output={captured["last_line"] or "none"}).'
            )
            _terminate_proc(_tunnel_proc)
            _tunnel_proc = None
            logger.warning(_last_tunnel_failure_reason)
            return None

        _register_tunnel_host(tunnel_url)
        parsed = urllib.parse.urlparse(tunnel_url)
        probe_deadline = time.time() + 35
        last_error = 'public DNS or HTTPS route did not become ready before timeout'
        while time.time() < probe_deadline:
            if _tunnel_proc.poll() is not None:
                last_error = f'OpenSSH exited with code {_tunnel_proc.poll()} before verification.'
                break
            try:
                if not _has_public_dns_answer(parsed.hostname or '', timeout=3):
                    last_error = 'localhost.run hostname has no public DNS answer yet'
                    time.sleep(1)
                    continue
                request = urllib.request.Request(f'{tunnel_url}/api/auth/status/', method='GET')
                with urllib.request.urlopen(request, timeout=4) as response:
                    if _is_localhost_run_health_response(response, parsed.hostname or ''):
                        _tunnel_url = tunnel_url
                        _tunnel_provider = 'localhost.run'
                        _last_tunnel_failure_reason = ''
                        logger.info('Verified localhost.run OpenSSH tunnel active at %s', _tunnel_url)
                        return _tunnel_url
            except urllib.error.HTTPError as exc:
                last_error = f'HTTPS probe returned HTTP {exc.code}'
            except Exception as exc:
                last_error = f'HTTPS verification failed ({type(exc).__name__}: {exc})'
            time.sleep(1)

        _last_tunnel_failure_reason = f'OpenSSH tunnel failed public DNS/HTTPS verification: {last_error}.'
        logger.warning(_last_tunnel_failure_reason)
        _terminate_proc(_tunnel_proc)
        _tunnel_proc = None
        _tunnel_url = None
        _tunnel_provider = None
        _unregister_tunnel_hosts()
        return None


def ensure_tunnel_url(local_port=None, timeout=20, allow_configured=True):
    global _last_tunnel_failure_reason
    local_port = local_port or _default_tunnel_local_port()
    configured = (getattr(settings, 'PUBLIC_TUNNEL_URL', '') or '').strip()
    if allow_configured and configured:
        return configured.rstrip('/')
    with _lock:
        if _tunnel_proc and _tunnel_proc.poll() is None and _tunnel_url:
            return _tunnel_url
    _last_tunnel_failure_reason = ''
    cloudflare_url = _ensure_cloudflare_tunnel_url(local_port=local_port, timeout=timeout)
    if cloudflare_url:
        return cloudflare_url
    cloudflare_reason = _last_tunnel_failure_reason or 'Cloudflare Quick Tunnel was unavailable.'
    logger.info('Cloudflare tunnel unavailable; trying OpenSSH localhost.run fallback.')
    ssh_url = _ensure_localhost_run_tunnel(local_port=local_port, timeout=timeout)
    if ssh_url:
        return ssh_url
    _last_tunnel_failure_reason = f'Cloudflare: {cloudflare_reason} OpenSSH: {_last_tunnel_failure_reason or "unavailable."}'
    logger.warning('Both Instagram tunnel providers failed. %s', _last_tunnel_failure_reason)
    return None


def get_last_tunnel_failure_reason():
    return _last_tunnel_failure_reason


def stop_tunnel():
    global _tunnel_proc, _tunnel_url, _tunnel_provider, _last_tunnel_failure_at, _last_tunnel_failure_reason
    with _lock:
        _terminate_proc(_tunnel_proc)
        _tunnel_proc = None
        _tunnel_url = None
        _tunnel_provider = None
        _last_tunnel_failure_at = None
        _last_tunnel_failure_reason = ''
        _unregister_tunnel_hosts()


def get_tunnel_status():
    with _lock:
        if _tunnel_proc and _tunnel_proc.poll() is None and _tunnel_url:
            return {'active': True, 'tunnelUrl': _tunnel_url, 'managed': True, 'provider': _tunnel_provider}
    configured = (getattr(settings, 'PUBLIC_TUNNEL_URL', '') or os.environ.get('PUBLIC_TUNNEL_URL', '') or '').strip().rstrip('/')
    if configured:
        return {'active': True, 'tunnelUrl': configured, 'managed': False}
    return {'active': False, 'tunnelUrl': None, 'managed': False}


def start_https_tunnel(local_port=None, timeout=20):
    local_port = local_port or _default_tunnel_local_port()
    url = ensure_tunnel_url(local_port=local_port, timeout=timeout)
    if url:
        with _lock:
            _register_tunnel_host(url)
        os.environ['PUBLIC_TUNNEL_URL'] = url
        settings.PUBLIC_TUNNEL_URL = url
    return url


def stop_https_tunnel():
    stop_tunnel()
    with _lock:
        _unregister_tunnel_hosts()
    os.environ.pop('PUBLIC_TUNNEL_URL', None)
    settings.PUBLIC_TUNNEL_URL = ''


atexit.register(stop_tunnel)
