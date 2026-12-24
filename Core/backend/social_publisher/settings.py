import os
import secrets
import urllib.parse
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
CORE_ROOT = BASE_DIR.parent.resolve()
if CORE_ROOT.parent.parent.name == 'Distribution':
    _default_project_root = CORE_ROOT.parents[2]
else:
    _default_project_root = CORE_ROOT.parent
PROJECT_ROOT = Path(os.environ.get('SMPMT_PROJECT_ROOT', _default_project_root)).resolve()

try:
    from dotenv import load_dotenv
    load_dotenv(PROJECT_ROOT / '.env')
except ImportError:
    pass

PROJECT_ROOT = Path(os.environ.get('SMPMT_PROJECT_ROOT', PROJECT_ROOT)).resolve()
SUPPORT_ROOT = Path(os.environ.get('SMPMT_SUPPORT_ROOT', PROJECT_ROOT / 'Support')).resolve()
FRONTEND_DIST_DIR = Path(os.environ.get(
    'SMPMT_FRONTEND_DIST', SUPPORT_ROOT / 'Runtime' / 'frontend-dist'
)).resolve()
DATA_ROOT = SUPPORT_ROOT / 'Data'
DATA_ROOT.mkdir(parents=True, exist_ok=True)
(SUPPORT_ROOT / 'Logs' / 'backend').mkdir(parents=True, exist_ok=True)
SECRET_KEY_FILE = Path(os.environ.get('SMPMT_SECRET_KEY_FILE', DATA_ROOT / 'secret_key')).resolve()
SECRET_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)

try:
    from dotenv import load_dotenv
    load_dotenv(SUPPORT_ROOT / 'Config' / 'app.env')
except ImportError:
    pass

SMPMT_ENV = os.environ.get('SMPMT_ENV', 'production').strip().lower()
IS_LOCAL_ENV = SMPMT_ENV in ('development', 'dev', 'test')
DEBUG = os.environ.get('DEBUG', '0') == '1'
SECRET_KEY = os.environ.get('SECRET_KEY')
if not SECRET_KEY:
    try:
        SECRET_KEY = SECRET_KEY_FILE.read_text(encoding='utf-8').strip()
    except FileNotFoundError:
        candidate = secrets.token_urlsafe(64)
        try:
            with SECRET_KEY_FILE.open('x', encoding='utf-8') as key_file:
                key_file.write(candidate)
            SECRET_KEY = candidate
        except FileExistsError:
            SECRET_KEY = SECRET_KEY_FILE.read_text(encoding='utf-8').strip()

PUBLIC_TUNNEL_URL = os.environ.get('PUBLIC_TUNNEL_URL', '').strip()
META_LOGIN_CONFIG_ID = os.environ.get('META_LOGIN_CONFIG_ID', '').strip()

SMPMT_ALLOW_LAN = os.environ.get('SMPMT_ALLOW_LAN', '').strip().lower() in ('1', 'true', 'yes', 'on')
_default_allowed_hosts = ['127.0.0.1', 'localhost']
_smpmt_lan_bind_ip = os.environ.get('SMPMT_LAN_BIND_IP', '').strip()
if _smpmt_lan_bind_ip and _smpmt_lan_bind_ip not in _default_allowed_hosts:
    _default_allowed_hosts.append(_smpmt_lan_bind_ip)
_tunnel_hostname = urllib.parse.urlparse(PUBLIC_TUNNEL_URL).hostname if PUBLIC_TUNNEL_URL else None
if _tunnel_hostname and _tunnel_hostname not in _default_allowed_hosts:
    _default_allowed_hosts.append(_tunnel_hostname)
_env_allowed_hosts = [
    host.strip()
    for host in os.environ.get('ALLOWED_HOSTS', '').split(',')
    if host.strip()
]
SMPMT_EXPLICIT_ALLOWED_HOSTS = list(dict.fromkeys([*_default_allowed_hosts, *_env_allowed_hosts]))
ALLOWED_HOSTS = ['*'] if SMPMT_ALLOW_LAN else SMPMT_EXPLICIT_ALLOWED_HOSTS

INSTALLED_APPS = [
    'django.contrib.admin',
    'django.contrib.auth',
    'django.contrib.contenttypes',
    'django.contrib.sessions',
    'django.contrib.messages',
    'django.contrib.staticfiles',
    'rest_framework',
    'corsheaders',
    'publisher_api',
]

MIDDLEWARE = [
    'social_publisher.middleware.LanHostGuardMiddleware',
    'corsheaders.middleware.CorsMiddleware',
    'django.middleware.security.SecurityMiddleware',
    'django.contrib.sessions.middleware.SessionMiddleware',
    'django.middleware.common.CommonMiddleware',
    'social_publisher.middleware.LanAwareCsrfViewMiddleware',
    'django.contrib.auth.middleware.AuthenticationMiddleware',
    'django.contrib.messages.middleware.MessageMiddleware',
    'django.middleware.clickjacking.XFrameOptionsMiddleware',
    'social_publisher.middleware.SecurityHeadersMiddleware',
]

ROOT_URLCONF = 'social_publisher.urls'

TEMPLATES = [
    {
        'BACKEND': 'django.template.backends.django.DjangoTemplates',
        'DIRS': [],
        'APP_DIRS': True,
        'OPTIONS': {
            'context_processors': [
                'django.template.context_processors.debug',
                'django.template.context_processors.request',
                'django.contrib.auth.context_processors.auth',
                'django.contrib.messages.context_processors.messages',
            ],
        },
    },
]

WSGI_APPLICATION = 'social_publisher.wsgi.application'

DATABASE_URL = os.environ.get('DATABASE_URL')
USE_POSTGRES = os.environ.get('USE_POSTGRES', '').lower() in ('1', 'true', 'yes')
USE_SQLITE = os.environ.get('USE_SQLITE', '').lower() in ('1', 'true', 'yes')

if DATABASE_URL:
    url = urllib.parse.urlparse(DATABASE_URL)
    if url.scheme not in ('postgres', 'postgresql'):
        raise ValueError('DATABASE_URL must use the postgres:// or postgresql:// scheme.')
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.postgresql',
            'NAME': url.path[1:],
            'USER': url.username or 'postgres',
            'PASSWORD': url.password or '',
            'HOST': url.hostname or '127.0.0.1',
            'PORT': str(url.port or 5432),
            'CONN_MAX_AGE': 0,
        }
    }
elif USE_POSTGRES or not (IS_LOCAL_ENV or USE_SQLITE):
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.postgresql',
            'NAME': os.environ.get('POSTGRES_DB', 'social_publisher_db'),
            'USER': os.environ.get('POSTGRES_USER', 'postgres'),
            'PASSWORD': os.environ.get('POSTGRES_PASSWORD', ''),
            'HOST': os.environ.get('POSTGRES_HOST', '127.0.0.1'),
            'PORT': os.environ.get('POSTGRES_PORT', '5432'),
            'CONN_MAX_AGE': 0,
        }
    }
else:
    DATABASES = {
        'default': {
            'ENGINE': 'django.db.backends.sqlite3',
            'NAME': os.environ.get('SQLITE_DATABASE_PATH', DATA_ROOT / 'database.sqlite3'),
            'CONN_MAX_AGE': 0,
            'OPTIONS': {
                'timeout': 30,
                'transaction_mode': 'IMMEDIATE',
                'init_command': 'PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL',
            },
        }
    }

AUTH_PASSWORD_VALIDATORS = [
    {'NAME': 'django.contrib.auth.password_validation.UserAttributeSimilarityValidator'},
    {'NAME': 'django.contrib.auth.password_validation.MinimumLengthValidator', 'OPTIONS': {'min_length': 10}},
    {'NAME': 'django.contrib.auth.password_validation.CommonPasswordValidator'},
    {'NAME': 'django.contrib.auth.password_validation.NumericPasswordValidator'},
]

LANGUAGE_CODE = 'en-us'
TIME_ZONE = 'Asia/Dhaka'
USE_I18N = True
USE_TZ = True

STATIC_URL = 'static/'
STATIC_ROOT = SUPPORT_ROOT / 'Runtime' / 'backend-static'

MEDIA_URL = 'media/'
MEDIA_ROOT = DATA_ROOT / 'media'
MEDIA_ROOT.mkdir(parents=True, exist_ok=True)

DEFAULT_AUTO_FIELD = 'django.db.models.BigAutoField'

DEFAULT_CELERY_BROKER_URL = '' if IS_LOCAL_ENV else 'redis://127.0.0.1:6379/0'
CELERY_BROKER_URL = os.environ.get('CELERY_BROKER_URL', '').strip() or DEFAULT_CELERY_BROKER_URL
if CELERY_BROKER_URL:
    default_result_backend = 'redis://127.0.0.1:6379/1' if CELERY_BROKER_URL.startswith('redis') else CELERY_BROKER_URL
    CELERY_RESULT_BACKEND = os.environ.get('CELERY_RESULT_BACKEND', '').strip() or default_result_backend
    CELERY_TASK_ALWAYS_EAGER = False
else:
    CELERY_TASK_ALWAYS_EAGER = True
    CELERY_TASK_EAGER_PROPAGATES = True

RATE_LIMIT_CACHE_URL = os.environ.get('RATE_LIMIT_CACHE_URL', '').strip()
if not RATE_LIMIT_CACHE_URL and CELERY_BROKER_URL.startswith(('redis://', 'rediss://')):
    RATE_LIMIT_CACHE_URL = CELERY_BROKER_URL

if RATE_LIMIT_CACHE_URL:
    if not RATE_LIMIT_CACHE_URL.startswith(('redis://', 'rediss://')):
        raise ValueError('RATE_LIMIT_CACHE_URL must use redis:// or rediss://.')
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.redis.RedisCache',
            'LOCATION': RATE_LIMIT_CACHE_URL,
            'KEY_PREFIX': 'smpmt',
        }
    }
elif IS_LOCAL_ENV:
    CACHES = {
        'default': {
            'BACKEND': 'django.core.cache.backends.locmem.LocMemCache',
            'OPTIONS': {
                'MAX_ENTRIES': 150,
                'CULL_FREQUENCY': 4,
            },
        }
    }
else:
    raise ValueError(
        'Production requires Redis-backed shared rate limiting. '
        'Set RATE_LIMIT_CACHE_URL when CELERY_BROKER_URL is not Redis.'
    )

CELERY_ACCEPT_CONTENT = ['json']
CELERY_TASK_SERIALIZER = 'json'
CELERY_RESULT_SERIALIZER = 'json'
CELERY_TIMEZONE = TIME_ZONE
CELERY_TASK_DEFAULT_QUEUE = 'smpmt'
CELERY_TASK_ROUTES = {
    'publisher_api.tasks.process_media_variant': {'queue': 'media'},
}
CELERY_BROKER_CONNECTION_RETRY_ON_STARTUP = True
CELERY_WORKER_PREFETCH_MULTIPLIER = 1
CELERY_TASK_ACKS_LATE = True
CELERY_TASK_REJECT_ON_WORKER_LOST = True
CELERY_TASK_TRACK_STARTED = True

REST_FRAMEWORK = {
    'EXCEPTION_HANDLER': 'publisher_api.errors.api_exception_handler',
    'DEFAULT_AUTHENTICATION_CLASSES': [
        'publisher_api.authentication.SessionMemberAuthentication',
    ],
    'DEFAULT_PERMISSION_CLASSES': [
        'publisher_api.permissions.IsSignedInMember',
    ],
    'DEFAULT_RENDERER_CLASSES': [
        'rest_framework.renderers.JSONRenderer',
    ],
    'DEFAULT_THROTTLE_RATES': {
        'login': '10/minute',
        'bootstrap': '5/hour',
    },
    'DEFAULT_PAGINATION_CLASS': 'rest_framework.pagination.PageNumberPagination',
    'PAGE_SIZE': 25,
}

LOGGING = {
    'version': 1,
    'disable_existing_loggers': False,
    'formatters': {
        'api_error': {'format': '%(asctime)s %(levelname)s %(message)s'},
    },
    'handlers': {
        'api_error_file': {
            'class': 'logging.handlers.RotatingFileHandler',
            'filename': SUPPORT_ROOT / 'Logs' / 'backend' / 'api-errors.log',
            'encoding': 'utf-8',
            'formatter': 'api_error',
            'maxBytes': 5 * 1024 * 1024,
            'backupCount': 3,
        },
    },
    'loggers': {
        'publisher_api.errors': {
            'handlers': ['api_error_file'],
            'level': 'ERROR',
            'propagate': False,
        },
    },
}

default_trusted = [
    'http://localhost:1028',
    'http://127.0.0.1:1028',
    'http://127.0.0.1:3000',
    'http://localhost:3000',
]
if _smpmt_lan_bind_ip:
    default_trusted.append(f'http://{_smpmt_lan_bind_ip}:1028')
if PUBLIC_TUNNEL_URL:
    _tunnel_parsed = urllib.parse.urlparse(PUBLIC_TUNNEL_URL)
    if _tunnel_parsed.scheme and _tunnel_parsed.netloc:
        default_trusted.append(f'{_tunnel_parsed.scheme}://{_tunnel_parsed.netloc}')
env_trusted = [origin.strip() for origin in os.environ.get('CSRF_TRUSTED_ORIGINS', '').split(',') if origin.strip()]
CSRF_TRUSTED_ORIGINS = list(dict.fromkeys([*env_trusted, *default_trusted]))
CORS_ALLOWED_ORIGINS = list(dict.fromkeys([
    origin.strip() for origin in os.environ.get(
        'CORS_ALLOWED_ORIGINS', 'http://127.0.0.1:3000,http://localhost:3000'
    ).split(',') if origin.strip()
]))
CORS_ALLOW_ALL_ORIGINS = False
CORS_ALLOW_CREDENTIALS = True
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = 'Lax'
SESSION_COOKIE_AGE = 28800
SESSION_SAVE_EVERY_REQUEST = True
CSRF_COOKIE_SAMESITE = 'Lax'
SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = 'DENY'
SECURE_REFERRER_POLICY = 'strict-origin-when-cross-origin'
SECURE_CROSS_ORIGIN_OPENER_POLICY = 'same-origin-allow-popups'
_RUNTIME_TMP_DIR = SUPPORT_ROOT / 'Runtime' / 'tmp'
_RUNTIME_TMP_DIR.mkdir(parents=True, exist_ok=True)
FILE_UPLOAD_TEMP_DIR = str(_RUNTIME_TMP_DIR)
FILE_UPLOAD_MAX_MEMORY_SIZE = 2621440
_max_upload_mb = int(os.environ.get('MAX_UPLOAD_SIZE_MB', '2048'))
DATA_UPLOAD_MAX_MEMORY_SIZE = None if _max_upload_mb <= 0 else _max_upload_mb * 1024 * 1024

def env_bool(name, default):
    return os.environ.get(name, '1' if default else '0').strip().lower() in ('1', 'true', 'yes', 'on')


SECURE_SSL_REDIRECT = env_bool('SECURE_SSL_REDIRECT', not IS_LOCAL_ENV)
SECURE_HSTS_SECONDS = int(os.environ.get('SECURE_HSTS_SECONDS', '31536000' if not IS_LOCAL_ENV else '0'))
SECURE_HSTS_INCLUDE_SUBDOMAINS = env_bool('SECURE_HSTS_INCLUDE_SUBDOMAINS', False)
SECURE_HSTS_PRELOAD = env_bool('SECURE_HSTS_PRELOAD', False)
SESSION_COOKIE_SECURE = env_bool('SESSION_COOKIE_SECURE', not IS_LOCAL_ENV)
CSRF_COOKIE_SECURE = env_bool('CSRF_COOKIE_SECURE', not IS_LOCAL_ENV)
if env_bool('TRUST_PROXY_SSL_HEADER', IS_LOCAL_ENV):
    SECURE_PROXY_SSL_HEADER = ('HTTP_X_FORWARDED_PROTO', 'https')
USE_X_FORWARDED_HOST = os.environ.get('USE_X_FORWARDED_HOST') == '1'
