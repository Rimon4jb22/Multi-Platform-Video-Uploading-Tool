import base64
import datetime
import hashlib
import io
import json
import logging
import os
import secrets
import subprocess
import sys
import tempfile
import time
from html import escape
from pathlib import Path
from urllib.parse import parse_qs, quote, urlencode, urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import django
from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
from django.core.cache import cache
from django.core.files.storage import default_storage
from django.db import connections, transaction
from django.db.models import F, Q
from django.http import FileResponse, Http404, HttpResponse
from django.middleware.csrf import CsrfViewMiddleware, get_token
from django.shortcuts import redirect
from django.urls import reverse
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action, api_view, authentication_classes, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from .authentication import SessionMemberAuthentication
from .time_sync import effective_utc_now, get_clock_status
from .permissions import (
    IsAnalystOrAbove,
    IsExecutiveOrAbove,
    IsManagerOrAbove,
    IsSignedInMember,
    IsSuperAdmin,
    has_min_role,
)
from .models import (
    SocialAsset, TeamMember, ContentItem, ContentMediaVariant, PublishingJob,
    WorkspaceSetting, PlatformApiConfig, OAuthCallbackConfig,
)
from .analytics import _safe_int
from .crypto import encrypt_text, load_encrypted_json
from .oauth import call_json, account_identity, OAuthProviderError, log_debug
from .publisher import DUMMY_CAPTIONS, _content_state_tuple, advance_due_jobs, trigger_publishing_async
from .serializers import (
    SocialAssetSerializer,
    TeamMemberSerializer,
    ContentItemSerializer,
    PublishingJobSerializer,
    WorkspaceSettingSerializer,
    OAuthCallbackBaseUrlSerializer,
)

logger = logging.getLogger('publisher_api.views')
DUMMY_PASSWORD_HASH = make_password(secrets.token_urlsafe(32))


class LoginRateThrottle(AnonRateThrottle):
    scope = 'login'


class BootstrapRateThrottle(AnonRateThrottle):
    scope = 'bootstrap'


def require_csrf(request):
    rejection = CsrfViewMiddleware(lambda req: None).process_view(
        request._request, lambda req: None, (), {}
    )
    return rejection


def lock_workspace_row():
    WorkspaceSetting.objects.get_or_create(pk=1)
    if connections['default'].vendor == 'sqlite':
        WorkspaceSetting.objects.filter(pk=1).update(auto_publish=F('auto_publish'))
    return WorkspaceSetting.objects.select_for_update().get(pk=1)


def media_storage_display_path(media_dir):
    try:
        return Path(media_dir).resolve().relative_to(settings.PROJECT_ROOT.resolve()).as_posix()
    except ValueError:
        return 'Custom storage location'


@api_view(['GET'])
@authentication_classes([])
@permission_classes([AllowAny])
def auth_status(request):
    get_token(request._request)
    setting = WorkspaceSetting.objects.first()
    brand_name = (setting.workspace_name or '').strip() if setting else ''
    return Response({
        'bootstrapRequired': not TeamMember.objects.exists(),
        'brandName': brand_name or 'MPVUT',
    })


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSignedInMember])
def system_info(request):
    engine = connections['default'].settings_dict['ENGINE']
    database = 'PostgreSQL' if engine.endswith('postgresql') else 'SQLite' if engine.endswith('sqlite3') else 'Other'
    try:
        version = subprocess.run(
            ['git', 'describe', '--tags', '--abbrev=0'],
            cwd=settings.PROJECT_ROOT,
            check=True, capture_output=True, text=True, timeout=2,
        ).stdout.strip()
        build = subprocess.run(
            ['git', 'rev-parse', '--short', 'HEAD'],
            cwd=settings.PROJECT_ROOT,
            check=True, capture_output=True, text=True, timeout=2,
        ).stdout.strip()
        dirty = subprocess.run(
            ['git', 'status', '--porcelain', '--untracked-files=no'],
            cwd=settings.PROJECT_ROOT,
            check=True, capture_output=True, text=True, timeout=2,
        ).stdout.strip()
        if dirty:
            build += '-dirty'
    except (OSError, subprocess.SubprocessError):
        try:
            version = (settings.CORE_ROOT / 'build-version.txt').read_text(encoding='utf-8').strip()
        except OSError:
            version = os.environ.get('SMPMT_VERSION', 'A-unknown')
        build = ''

    media_dir = str(getattr(settings, 'MEDIA_ROOT', ''))
    media_size_bytes = 0
    if media_dir and os.path.isdir(media_dir):
        for root, _, files in os.walk(media_dir):
            for f in files:
                try:
                    media_size_bytes += os.path.getsize(os.path.join(root, f))
                except OSError as exc:
                    logger.warning(f"Failed to stat media file {f}: {exc}")

    return Response({
        'database': database,
        'version': version or os.environ.get('SMPMT_VERSION', 'A-unknown'),
        'build': build or os.environ.get('SMPMT_BUILD', 'unknown'),
        'pythonVersion': sys.version.split()[0],
        'djangoVersion': django.get_version(),
        'mediaStorageBytes': media_size_bytes,
        'mediaStoragePath': media_storage_display_path(media_dir),
        'serverTime': timezone.now().isoformat(),
        'clockStatus': get_clock_status(refresh_if_missing=True),
        'celeryEager': getattr(settings, 'CELERY_TASK_ALWAYS_EAGER', False),
        'counts': {
            'contents': ContentItem.objects.count(),
            'assets': SocialAsset.objects.count(),
            'members': TeamMember.objects.count(),
            'jobs': PublishingJob.objects.count(),
            'failedJobs': PublishingJob.objects.filter(status='Failed').count(),
            'scheduledJobs': PublishingJob.objects.filter(status__in=['Scheduled', 'Ready']).count(),
            'publishedJobs': PublishingJob.objects.filter(status='Published').count(),
        }
    })


def _write_json_array_stream(out, key, queryset, serializer_cls, chunk_size=200):
    out.write(f'  "{key}": [\n')
    first = True
    for obj in queryset.iterator(chunk_size=chunk_size):
        if not first:
            out.write(',\n')
        first = False
        out.write('    ')
        json.dump(serializer_cls(obj).data, out)
    out.write('\n  ]')


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def export_workspace_backup(request):
    tmp_dir = settings.SUPPORT_ROOT / 'Runtime' / 'tmp'
    os.makedirs(tmp_dir, exist_ok=True)
    tmp_file = tempfile.TemporaryFile(mode='w+b', dir=str(tmp_dir), prefix='smpmt_backup_', suffix='.json')
    try:
        text_out = io.TextIOWrapper(tmp_file, encoding='utf-8')
        setting = WorkspaceSetting.objects.first()
        try:
            backup_version = (settings.CORE_ROOT / 'build-version.txt').read_text(encoding='utf-8').strip()
        except OSError:
            backup_version = os.environ.get('SMPMT_VERSION', 'a001')
        text_out.write('{\n')
        text_out.write(f'  "exportedAt": {json.dumps(timezone.now().isoformat())},\n')
        text_out.write(f'  "version": {json.dumps(backup_version or "a001")},\n')
        text_out.write('  "workspace": ')
        json.dump(WorkspaceSettingSerializer(setting).data if setting else {}, text_out)
        text_out.write(',\n')
        _write_json_array_stream(
            text_out,
            'members',
            TeamMember.objects.prefetch_related('assigned_assets').order_by('id'),
            TeamMemberSerializer,
            chunk_size=200,
        )
        text_out.write(',\n')
        _write_json_array_stream(
            text_out,
            'assets',
            SocialAsset.objects.order_by('id'),
            SocialAssetSerializer,
            chunk_size=200,
        )
        text_out.write(',\n')
        _write_json_array_stream(
            text_out,
            'contents',
            ContentItem.objects.select_related('created_by').prefetch_related('media_variants', 'jobs').order_by('id'),
            ContentItemSerializer,
            chunk_size=200,
        )
        text_out.write(',\n')
        _write_json_array_stream(
            text_out,
            'jobs',
            PublishingJob.objects.select_related('asset', 'content', 'video_variant', 'thumbnail_variant').order_by('id'),
            PublishingJobSerializer,
            chunk_size=200,
        )
        text_out.write('\n}\n')
        text_out.flush()
        text_out.detach()
        tmp_file.seek(0)
    except Exception:
        tmp_file.close()
        raise

    filename = f'smpmt_backup_{timezone.now().strftime("%Y%m%d_%H%M%S")}.json'
    response = FileResponse(tmp_file, as_attachment=True, filename=filename, content_type='application/json')
    response['Cache-Control'] = 'no-store, private'
    return response


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def restore_workspace_backup(request):
    max_upload_bytes = 25 * 1024 * 1024
    raw_data = None
    if 'file' in request.FILES:
        uploaded = request.FILES['file']
        if uploaded.size is not None and uploaded.size > max_upload_bytes:
            return Response({'detail': 'Backup file exceeds the 25 MB size limit.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            raw_bytes = uploaded.read(max_upload_bytes + 1)
            if len(raw_bytes) > max_upload_bytes:
                return Response({'detail': 'Backup file exceeds the 25 MB size limit.'}, status=status.HTTP_400_BAD_REQUEST)
            raw_data = json.loads(raw_bytes.decode('utf-8'))
        except Exception as exc:
            return Response({'detail': f'Invalid JSON backup file: {exc}'}, status=status.HTTP_400_BAD_REQUEST)
    else:
        raw_data = request.data
        if isinstance(raw_data, str):
            try:
                raw_data = json.loads(raw_data)
            except Exception:
                pass

    if not isinstance(raw_data, dict):
        return Response({'detail': 'Expected a valid Studio backup JSON object.'}, status=status.HTTP_400_BAD_REQUEST)

    has_workspace = isinstance(raw_data.get('workspace'), dict) and bool(raw_data.get('workspace'))
    has_members = isinstance(raw_data.get('members'), list)
    has_assets = isinstance(raw_data.get('assets'), list)
    has_contents = isinstance(raw_data.get('contents'), list)
    has_jobs = isinstance(raw_data.get('jobs'), list)
    if not any([has_workspace, has_members, has_assets, has_contents, has_jobs]):
        return Response(
            {'detail': 'No restorable studio sections (workspace, members, assets, contents, jobs) found in this JSON file.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    is_super_admin = has_min_role(request.user, 'Super Admin')
    valid_roles = {'Uploader', 'Analyst', 'Executive', 'Manager', 'Super Admin'}
    valid_asset_statuses = {'Connected', 'Reconnect', 'Disconnected'}
    valid_job_statuses = {'Ready', 'Scheduled', 'Publishing', 'Published', 'Failed', 'Draft'}

    restored_workspace = False
    restored_assets = 0
    restored_members = 0
    skipped_members = 0
    restored_contents = 0
    restored_jobs = 0

    asset_id_map = {}
    content_id_map = {}

    with transaction.atomic():
        if has_workspace:
            ws_data = dict(raw_data['workspace'])
            setting = WorkspaceSetting.objects.first() or WorkspaceSetting.objects.create(workspace_name='MPVUT')
            if not is_super_admin:
                ws_data.pop('workspaceName', None)
            ws_serializer = WorkspaceSettingSerializer(setting, data=ws_data, partial=True)
            if not ws_serializer.is_valid():
                return Response(
                    {'detail': 'Invalid workspace settings in backup.', 'errors': ws_serializer.errors},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            setting = ws_serializer.save()
            if 'requireReview' in ws_data and isinstance(ws_data['requireReview'], bool):
                setting.require_review = ws_data['requireReview']
                setting.save(update_fields=['require_review'])
            restored_workspace = True

        if has_assets:
            for item in raw_data['assets']:
                if not isinstance(item, dict):
                    continue
                platform = normalize_platform(item.get('platform'))
                name = str(item.get('name') or '').strip()
                if not platform or not name:
                    continue
                handle = str(item.get('handle') or '').strip()
                followers = str(item.get('followers') if item.get('followers') is not None else (item.get('followersCount') or '')).strip()
                raw_status = str(item.get('status') or 'Disconnected').strip()
                asset_status = raw_status if raw_status in valid_asset_statuses else 'Disconnected'

                asset = SocialAsset.objects.filter(platform=platform, name=name).first()
                if asset is None:
                    asset = SocialAsset.objects.create(
                        platform=platform,
                        name=name,
                        handle=handle,
                        status=asset_status,
                        followers_count=followers,
                    )
                else:
                    if handle:
                        asset.handle = handle
                    if followers:
                        asset.followers_count = followers
                    if not asset.encrypted_credentials:
                        asset.status = asset_status
                    asset.save(update_fields=['handle', 'followers_count', 'status', 'updated_at'])

                old_id = item.get('id')
                if old_id is not None:
                    asset_id_map[str(old_id)] = asset
                restored_assets += 1

        if has_members:
            for item in raw_data['members']:
                if not isinstance(item, dict):
                    continue
                username = str(item.get('username') or '').strip().lower()
                name = str(item.get('name') or '').strip()
                if not username or not name:
                    continue
                role = str(item.get('role') or 'Uploader').strip()
                if role not in valid_roles:
                    role = 'Uploader'

                email = str(item.get('email') or '').strip().lower() or None
                phone = str(item.get('phone') or '').strip() or 'N/A'
                emp_id = str(item.get('empId') or item.get('emp_id') or '').strip()
                module_access = item.get('moduleAccess') if isinstance(item.get('moduleAccess'), list) else []
                is_active = str(item.get('status') or 'Active').strip().lower() != 'inactive'

                member = TeamMember.objects.filter(username__iexact=username).first()
                if member is None and email:
                    member = TeamMember.objects.filter(email__iexact=email).first()

                if not is_super_admin and (role == 'Super Admin' or (member is not None and member.role == 'Super Admin')):
                    skipped_members += 1
                    continue

                if member is None:
                    member = TeamMember.objects.create(
                        name=name,
                        username=username,
                        email=email,
                        phone=phone,
                        emp_id=emp_id,
                        password=make_password(None),
                        role=role,
                        module_access=[str(m).strip().lower() for m in module_access if isinstance(m, str) and m.strip()][:50],
                        is_active=is_active,
                    )
                else:
                    member.name = name
                    member.phone = phone
                    member.emp_id = emp_id
                    member.module_access = [str(m).strip().lower() for m in module_access if isinstance(m, str) and m.strip()][:50]
                    if member.pk != request.user.pk:
                        member.role = role
                        member.is_active = is_active
                    if email and not TeamMember.objects.filter(email__iexact=email).exclude(pk=member.pk).exists():
                        member.email = email
                    member.save()

                raw_assigned = item.get('assignedAssetIds') or []
                if isinstance(raw_assigned, list):
                    mapped_assets = []
                    for aid in raw_assigned:
                        aid_str = str(aid)
                        if aid_str in asset_id_map:
                            mapped_assets.append(asset_id_map[aid_str])
                        elif aid_str.isdigit():
                            existing_asset = SocialAsset.objects.filter(pk=int(aid_str)).first()
                            if existing_asset:
                                mapped_assets.append(existing_asset)
                    member.assigned_assets.set(mapped_assets)

                restored_members += 1

        if has_contents:
            for item in raw_data['contents']:
                if not isinstance(item, dict):
                    continue
                title = str(item.get('title') or '').strip()
                if not title:
                    continue
                category = str(item.get('category') or 'News Media').strip() or 'News Media'
                source_type = str(item.get('sourceType') or 'local').strip() or 'local'
                source_info = str(item.get('sourceInfo') or '').strip()
                content_status = str(item.get('status') or 'Draft').strip() or 'Draft'
                date_display = str(item.get('dateDisplay') or '').strip()
                platforms_val = item.get('platforms') if isinstance(item.get('platforms'), list) else []
                yt_metadata = item.get('ytMetadata') if isinstance(item.get('ytMetadata'), dict) else {}

                raw_selected = item.get('selectedAssetIds') if isinstance(item.get('selectedAssetIds'), list) else []
                mapped_selected = []
                for aid in raw_selected:
                    aid_str = str(aid)
                    if aid_str in asset_id_map:
                        mapped_selected.append(str(asset_id_map[aid_str].pk))
                    elif aid_str.isdigit() and SocialAsset.objects.filter(pk=int(aid_str)).exists():
                        mapped_selected.append(aid_str)

                def _remap_asset_dict(raw_dict):
                    if not isinstance(raw_dict, dict):
                        return {}
                    remapped = {}
                    for k, v in raw_dict.items():
                        k_str = str(k)
                        if k_str in asset_id_map:
                            remapped[str(asset_id_map[k_str].pk)] = v
                        else:
                            remapped[k_str] = v
                    return remapped

                asset_captions = _remap_asset_dict(item.get('assetCaptions'))
                asset_first_comments = _remap_asset_dict(item.get('assetFirstComments'))

                created_by_name = str(item.get('createdBy') or '').strip()
                created_by = TeamMember.objects.filter(name=created_by_name).first() if created_by_name else None

                parsed_created_at = parse_datetime(str(item.get('createdAt') or ''))
                if parsed_created_at and timezone.is_naive(parsed_created_at):
                    parsed_created_at = timezone.make_aware(parsed_created_at)

                content_obj = None
                if parsed_created_at:
                    content_obj = ContentItem.objects.filter(title=title, created_at=parsed_created_at).first()
                elif date_display:
                    content_obj = ContentItem.objects.filter(title=title, category=category, date_display=date_display).first()

                if content_obj is None:
                    content_obj = ContentItem.objects.create(
                        title=title,
                        category=category,
                        source_type=source_type,
                        source_info=source_info,
                        created_by=created_by,
                        asset_captions=asset_captions,
                        asset_first_comments=asset_first_comments,
                        yt_metadata=yt_metadata,
                        selected_asset_ids=mapped_selected,
                        platforms=platforms_val,
                        status=content_status,
                        date_display=date_display,
                    )
                    if parsed_created_at:
                        ContentItem.objects.filter(pk=content_obj.pk).update(created_at=parsed_created_at)
                        content_obj.created_at = parsed_created_at
                else:
                    content_obj.category = category
                    content_obj.source_type = source_type
                    content_obj.source_info = source_info
                    if created_by is not None:
                        content_obj.created_by = created_by
                    content_obj.asset_captions = asset_captions
                    content_obj.asset_first_comments = asset_first_comments
                    content_obj.yt_metadata = yt_metadata
                    content_obj.selected_asset_ids = mapped_selected
                    content_obj.platforms = platforms_val
                    content_obj.status = content_status
                    content_obj.date_display = date_display
                    content_obj.save()

                old_cid = item.get('id')
                if old_cid is not None:
                    content_id_map[str(old_cid)] = content_obj
                restored_contents += 1

        if has_jobs:
            for item in raw_data['jobs']:
                if not isinstance(item, dict):
                    continue
                old_cid = str(item.get('contentId') or '')
                content_obj = content_id_map.get(old_cid)
                if content_obj is None and item.get('contentTitle'):
                    content_obj = ContentItem.objects.filter(title=str(item.get('contentTitle')).strip()).first()
                if content_obj is None:
                    continue

                old_aid = str(item.get('assetId') or '')
                asset_obj = asset_id_map.get(old_aid)
                if asset_obj is None and item.get('assetName'):
                    norm_plat = normalize_platform(item.get('platform'))
                    qs = SocialAsset.objects.filter(name=str(item.get('assetName')).strip())
                    if norm_plat:
                        qs = qs.filter(platform=norm_plat)
                    asset_obj = qs.first()
                if asset_obj is None:
                    continue

                platform = normalize_platform(item.get('platform')) or asset_obj.platform
                raw_status = str(item.get('status') or 'Draft').strip()
                job_status = raw_status if raw_status in valid_job_statuses else 'Draft'
                if job_status == 'Publishing':
                    job_status = 'Ready'

                parsed_sched = parse_datetime(str(item.get('scheduledTime') or ''))
                if parsed_sched and timezone.is_naive(parsed_sched):
                    parsed_sched = timezone.make_aware(parsed_sched)

                job_defaults = {
                    'caption': str(item.get('caption') or ''),
                    'scheduled_time': parsed_sched,
                    'status': job_status,
                    'progress': _safe_int(item.get('progress'), 0),
                    'attempt': _safe_int(item.get('attempt'), 0),
                    'max_attempts': max(1, _safe_int(item.get('maxAttempts'), 3)),
                    'last_error': item.get('lastError') if item.get('lastError') else None,
                    'worker_thread': str(item.get('workerThread') or ''),
                    'execution_logs': item.get('executionLogs') if isinstance(item.get('executionLogs'), list) else [],
                    'remote_post_url': item.get('publishedUrl') if item.get('publishedUrl') else None,
                    'video_aspect_ratio': str(item.get('videoAspectRatio') or ''),
                }

                job_obj = PublishingJob.objects.filter(content=content_obj, asset=asset_obj, platform=platform).first()
                if job_obj is None:
                    PublishingJob.objects.create(content=content_obj, asset=asset_obj, platform=platform, **job_defaults)
                else:
                    for field, val in job_defaults.items():
                        setattr(job_obj, field, val)
                    job_obj.save()
                restored_jobs += 1

    parts = []
    if restored_workspace:
        parts.append('workspace settings')
    if restored_members:
        parts.append(f'{restored_members} team member(s)')
    if restored_assets:
        parts.append(f'{restored_assets} social asset(s)')
    if restored_contents:
        parts.append(f'{restored_contents} content item(s)')
    if restored_jobs:
        parts.append(f'{restored_jobs} publishing job(s)')
    detail = f'Successfully restored {", ".join(parts)}.' if parts else 'Backup processed with no matching items to restore.'
    if skipped_members:
        detail += f' Skipped {skipped_members} Super Admin account(s) (requires Super Admin role).'

    return Response({
        'status': 'success',
        'detail': detail,
        'counts': {
            'workspace': restored_workspace,
            'members': restored_members,
            'assets': restored_assets,
            'contents': restored_contents,
            'jobs': restored_jobs,
        },
        'skippedMembers': skipped_members,
    })


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def purge_media_cache(request):
    cleaned_bytes = 0
    cleaned_files = 0
    tmp_dir = os.path.join(settings.SUPPORT_ROOT, 'Runtime', 'tmp')
    if os.path.isdir(tmp_dir):
        for root, _, files in os.walk(tmp_dir):
            for f in files:
                try:
                    fpath = os.path.join(root, f)
                    cleaned_bytes += os.path.getsize(fpath)
                    os.remove(fpath)
                    cleaned_files += 1
                except OSError as exc:
                    logger.warning(f"Failed to remove temp file {fpath}: {exc}")
    return Response({
        'status': 'success',
        'cleanedFiles': cleaned_files,
        'cleanedBytes': cleaned_bytes,
        'message': f'Cleared {cleaned_files} temporary files ({round(cleaned_bytes / (1024 * 1024), 2)} MB).'
    })


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSignedInMember])
def auth_me(request):
    return Response(TeamMemberSerializer(request.user).data)


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([BootstrapRateThrottle])
def bootstrap_admin(request):
    if require_csrf(request):
        return Response({'detail': 'CSRF verification failed.'}, status=status.HTTP_403_FORBIDDEN)
    if os.environ.get('ALLOW_REMOTE_BOOTSTRAP') != '1':
        remote_addr = (request.META.get('REMOTE_ADDR') or '').strip()
        forwarded_for = (request.META.get('HTTP_X_FORWARDED_FOR') or '').strip()
        if forwarded_for or remote_addr not in ('127.0.0.1', '::1'):
            return Response(
                {'detail': 'Initial admin bootstrap is restricted to localhost.'},
                status=status.HTTP_403_FORBIDDEN,
            )
    username = str(request.data.get('username', '')).strip().lower()
    name = str(request.data.get('name', '')).strip() or username
    phone = str(request.data.get('phone', '')).strip()
    email = str(request.data.get('email', '')).strip().lower() or None
    password = request.data.get('password', '')
    if not username or not phone or not isinstance(password, str) or not password.strip() or len(password) < 10:
        return Response({'detail': 'Username, phone number, and a password of at least 10 characters are required.'}, status=status.HTTP_400_BAD_REQUEST)
    try:
        validate_password(password)
    except DjangoValidationError as exc:
        return Response({'detail': ' '.join(exc.messages)}, status=status.HTTP_400_BAD_REQUEST)
    with transaction.atomic():
        lock_workspace_row()
        if TeamMember.objects.exists():
            return Response({'detail': 'Initial setup is already complete.'}, status=status.HTTP_409_CONFLICT)
        if email and ('@' not in email or TeamMember.objects.filter(email__iexact=email).exists()):
            return Response({'detail': 'Enter a valid email address that is not already assigned to another user.'}, status=status.HTTP_400_BAD_REQUEST)
        if TeamMember.objects.filter(username__iexact=username).exists():
            return Response({'detail': 'That username is already in use.'}, status=status.HTTP_400_BAD_REQUEST)
        member = TeamMember.objects.create(
            name=name, username=username, email=email, phone=phone, role='Super Admin', is_active=True,
            password=make_password(password)
        )
    request.session.cycle_key()
    request.session['workspace_member_id'] = member.pk
    return Response(TeamMemberSerializer(member).data, status=status.HTTP_201_CREATED)


@api_view(['POST'])
@authentication_classes([])
@permission_classes([AllowAny])
@throttle_classes([LoginRateThrottle])
def auth_login(request):
    if require_csrf(request):
        return Response({'detail': 'CSRF verification failed.'}, status=status.HTTP_403_FORBIDDEN)
    username = str(request.data.get('username', '')).strip().lower()
    password = str(request.data.get('password', ''))
    member = TeamMember.objects.filter(
        Q(username__iexact=username) | Q(email__iexact=username),
        is_active=True
    ).first()
    password_ok = (
        check_password(password, member.password)
        if (member and member.password)
        else check_password(password, DUMMY_PASSWORD_HASH)
    )
    if not member or not member.password or not password_ok:
        return Response({'detail': 'Username or password is incorrect.'}, status=status.HTTP_400_BAD_REQUEST)
    if member.role == 'Super Admin' and member.second_password:
        second_password = str(request.data.get('secondPassword') or request.data.get('second_password') or '')
        if not second_password:
            return Response(
                {
                    'secondPasswordRequired': True,
                    'detail': 'Second password is required for this Super Admin account.',
                },
                status=status.HTTP_200_OK,
            )
        if not check_password(second_password, member.second_password):
            return Response({'detail': 'Username or password is incorrect.'}, status=status.HTTP_400_BAD_REQUEST)
    request.session.cycle_key()
    request.session['workspace_member_id'] = member.pk
    return Response(TeamMemberSerializer(member).data)


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSignedInMember])
def auth_logout(request):
    request.session.flush()
    response = Response(status=status.HTTP_204_NO_CONTENT)
    response['Clear-Site-Data'] = '"storage", "cache"'
    return response


PLATFORM_SECRET_FIELDS = {
    'Facebook': ('clientSecret',),
    'YouTube': ('clientSecret', 'apiKey'),
    'TikTok': ('clientSecret',),
    'Instagram': ('clientSecret', 'instagramLoginClientSecret'),
}


def normalize_platform(value):
    return {name.lower(): name for name in PLATFORM_SECRET_FIELDS}.get(str(value).lower())


def platform_config_payload(config, request=None):
    secrets_map = load_encrypted_json(config.encrypted_secrets)
    legacy_configured = bool(config.client_id and secrets_map.get('clientSecret'))
    instagram_login_configured = bool(
        config.platform == 'Instagram'
        and secrets_map.get('instagramLoginClientId')
        and secrets_map.get('instagramLoginClientSecret')
    )
    unified_login_config_id = secrets_map.get('unifiedLoginConfigId', '') if config.platform == 'Instagram' else ''
    payload = {
        'platform': config.platform,
        'clientId': config.client_id,
        'configured': legacy_configured or instagram_login_configured,
        'hasApiKey': bool(secrets_map.get('apiKey')),
        'updatedAt': config.updated_at,
        'callbackUrl': oauth_callback_uri(request, config.platform) if request else '',
    }
    if config.platform == 'Instagram':
        payload.update({
            'instagramLoginClientId': secrets_map.get('instagramLoginClientId', ''),
            'instagramLoginConfigured': bool(
                secrets_map.get('instagramLoginClientId')
                and secrets_map.get('instagramLoginClientSecret')
            ),
            'unifiedLoginConfigId': unified_login_config_id,
            'unifiedLoginConfigured': bool(legacy_configured and unified_login_config_id),
        })
    return payload


def _serialize_platform_configs(request):
    platforms = ('Facebook', 'YouTube', 'TikTok', 'Instagram')
    saved = {item.platform: item for item in PlatformApiConfig.objects.all()}
    return [
        platform_config_payload(saved[platform], request) if platform in saved else {
            'platform': platform, 'clientId': '', 'configured': False,
            'hasApiKey': False, 'updatedAt': None,
            'callbackUrl': oauth_callback_uri(request, platform),
            **({'unifiedLoginConfigId': '', 'unifiedLoginConfigured': False} if platform == 'Instagram' else {}),
        }
        for platform in platforms
    ]


@api_view(['GET', 'PUT'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def platform_api_configs(request):
    if request.method == 'GET':
        return Response(_serialize_platform_configs(request))
    if not has_min_role(request.user, 'Super Admin'):
        return Response(
            {'detail': 'Only a Super Admin can create or modify OAuth Gateway secrets.'},
            status=status.HTTP_403_FORBIDDEN,
        )

    platform = request.data.get('platform')
    if not isinstance(platform, str) or platform not in PLATFORM_SECRET_FIELDS:
        return Response({'platform': 'Choose a supported platform.'}, status=status.HTTP_400_BAD_REQUEST)
    client_id = str(request.data.get('clientId', '')).strip()
    instagram_login_client_id = str(request.data.get('instagramLoginClientId', '')).strip()
    unified_login_config_id = str(request.data.get('unifiedLoginConfigId', '')).strip()
    secret_fields = PLATFORM_SECRET_FIELDS[platform]
    supplied = {field: str(request.data.get(field, '')).strip() for field in secret_fields}
    if platform != 'Instagram' and not client_id:
        return Response({'clientId': 'An app/client ID is required.'}, status=status.HTTP_400_BAD_REQUEST)
    if platform == 'Instagram' and unified_login_config_id and not unified_login_config_id.isdigit():
        return Response(
            {'unifiedLoginConfigId': 'Meta configuration IDs contain digits only.'},
            status=status.HTTP_400_BAD_REQUEST,
        )

    config, _ = PlatformApiConfig.objects.get_or_create(platform=platform)
    current = load_encrypted_json(config.encrypted_secrets)
    if platform == 'Instagram' and instagram_login_client_id:
        current['instagramLoginClientId'] = instagram_login_client_id
    if platform == 'Instagram' and unified_login_config_id:
        current['unifiedLoginConfigId'] = unified_login_config_id
    for field, value in supplied.items():
        if value:
            current[field] = value
    if platform == 'Instagram':
        if (supplied.get('instagramLoginClientSecret') and not (instagram_login_client_id or current.get('instagramLoginClientId'))) or (
            instagram_login_client_id and not (supplied.get('instagramLoginClientSecret') or current.get('instagramLoginClientSecret'))
        ):
            return Response(
                {'instagramLoginClientId': 'Instagram Login App ID and App Secret must be configured together.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
        legacy_ready = bool((client_id or config.client_id) and current.get('clientSecret'))
        instagram_login_ready = bool(
            current.get('instagramLoginClientId')
            and current.get('instagramLoginClientSecret')
        )
        if not legacy_ready and not instagram_login_ready:
            return Response(
                {'clientSecret': 'Configure either the Facebook Login app credentials or Instagram Login credentials.'},
                status=status.HTTP_400_BAD_REQUEST,
            )
    elif 'clientSecret' not in current:
        return Response({'clientSecret': 'A client/app secret is required the first time.'}, status=status.HTTP_400_BAD_REQUEST)
    if client_id:
        config.client_id = client_id
    config.encrypted_secrets = encrypt_text(json.dumps(current))
    config.save(update_fields=['client_id', 'encrypted_secrets', 'updated_at'])
    return Response(platform_config_payload(config, request))


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSuperAdmin])
def export_platform_api_configs(request):
    configs_data = {}
    for item in PlatformApiConfig.objects.all():
        secrets_dict = load_encrypted_json(item.encrypted_secrets)
        config_entry = {
            'clientId': item.client_id,
            'clientSecret': secrets_dict.get('clientSecret', ''),
        }
        if item.platform == 'Instagram':
            config_entry.update({
                'instagramLoginClientId': secrets_dict.get('instagramLoginClientId', ''),
                'instagramLoginClientSecret': secrets_dict.get('instagramLoginClientSecret', ''),
                'unifiedLoginConfigId': secrets_dict.get('unifiedLoginConfigId', ''),
            })
        configs_data[item.platform] = config_entry
        if secrets_dict.get('apiKey'):
            configs_data[item.platform]['apiKey'] = secrets_dict['apiKey']

    callback_config = OAuthCallbackConfig.objects.filter(pk=1).first()
    callback_base_url = (
        callback_config.callback_base_url
        if callback_config is not None and callback_config.callback_base_url is not None
        else ''
    )

    payload = {
        'exportType': 'smpmt_platform_oauth_gateway',
        'version': '1.0',
        'exportedAt': timezone.now().isoformat(),
        'platforms': configs_data,
        'callbackBaseUrl': callback_base_url,
        'socialAssets': [
            {
                'platform': asset.platform,
                'name': asset.name,
                'handle': asset.handle,
                'status': asset.status,
                'followersCount': asset.followers_count,
                'credentials': load_encrypted_json(asset.encrypted_credentials),
            }
            for asset in SocialAsset.objects.all()
        ],
    }

    response = HttpResponse(json.dumps(payload, indent=2), content_type='application/json')
    filename = f"smpmt_oauth_gateway_backup_{timezone.now().strftime('%Y%m%d_%H%M%S')}.json"
    response['Content-Disposition'] = f'attachment; filename="{filename}"'
    response['Cache-Control'] = 'no-store, private'
    return response


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def import_platform_api_configs(request):
    max_upload_bytes = 5 * 1024 * 1024
    raw_data = None
    if 'file' in request.FILES:
        uploaded = request.FILES['file']
        if uploaded.size is not None and uploaded.size > max_upload_bytes:
            return Response({'detail': 'Backup file exceeds the 5 MB size limit.'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            raw_bytes = uploaded.read(max_upload_bytes + 1)
            if len(raw_bytes) > max_upload_bytes:
                return Response({'detail': 'Backup file exceeds the 5 MB size limit.'}, status=status.HTTP_400_BAD_REQUEST)
            raw_data = json.loads(raw_bytes.decode('utf-8'))
        except Exception as exc:
            return Response({'detail': f'Invalid JSON backup file: {exc}'}, status=status.HTTP_400_BAD_REQUEST)
    else:
        raw_data = request.data
        if isinstance(raw_data, str):
            try:
                raw_data = json.loads(raw_data)
            except Exception:
                pass

    if not isinstance(raw_data, dict):
        return Response({'detail': 'Expected a valid JSON object.'}, status=status.HTTP_400_BAD_REQUEST)

    callback_base_present = 'callbackBaseUrl' in raw_data
    callback_base_url = ''
    if callback_base_present:
        callback_serializer = OAuthCallbackBaseUrlSerializer(data={
            'callbackBaseUrl': raw_data['callbackBaseUrl'],
        })
        if not callback_serializer.is_valid():
            return Response(
                {'detail': 'Invalid callback base URL in backup.', 'callbackBaseUrl': callback_serializer.errors.get('callbackBaseUrl')},
                status=status.HTTP_400_BAD_REQUEST,
            )
        callback_base_url = callback_serializer.validated_data['callbackBaseUrl']

    platforms_dict = raw_data.get('platforms')
    if not isinstance(platforms_dict, dict):
        platforms_dict = {
            k: v for k, v in raw_data.items()
            if isinstance(v, dict) and (k in PLATFORM_SECRET_FIELDS or k.capitalize() in PLATFORM_SECRET_FIELDS)
        }

    assets_list = raw_data.get('socialAssets') or raw_data.get('assets')
    has_social_asset_entries = isinstance(assets_list, list) and bool(assets_list)
    if not platforms_dict and not callback_base_present and not has_social_asset_entries:
        return Response({'detail': 'No valid platform credentials found in the backup file.'}, status=status.HTTP_400_BAD_REQUEST)

    imported_count = 0
    updated_platforms = []

    with transaction.atomic():
        if callback_base_present:
            callback_config, _ = OAuthCallbackConfig.objects.get_or_create(pk=1)
            callback_config.callback_base_url = callback_base_url
            callback_config.save(update_fields=['callback_base_url', 'updated_at'])

        for raw_name, data in platforms_dict.items():
            platform_name = normalize_platform(raw_name) or raw_name
            if platform_name not in PLATFORM_SECRET_FIELDS or not isinstance(data, dict):
                continue

            client_id = str(data.get('clientId') or data.get('client_id') or '').strip()
            client_secret = str(data.get('clientSecret') or data.get('client_secret') or '').strip()
            api_key = str(data.get('apiKey') or data.get('api_key') or '').strip()
            instagram_login_client_id = str(data.get('instagramLoginClientId') or '').strip()
            instagram_login_client_secret = str(data.get('instagramLoginClientSecret') or '').strip()
            unified_login_config_id = str(data.get('unifiedLoginConfigId') or '').strip()

            if platform_name == 'Instagram':
                has_legacy = bool(client_id and client_secret)
                has_instagram_login = bool(instagram_login_client_id and instagram_login_client_secret)
                if not has_legacy and not has_instagram_login and not unified_login_config_id:
                    continue
            elif not client_id or not client_secret:
                continue

            config, _ = PlatformApiConfig.objects.get_or_create(platform=platform_name)
            secrets_data = load_encrypted_json(config.encrypted_secrets) if platform_name == 'Instagram' else {}
            if client_secret:
                secrets_data['clientSecret'] = client_secret
            if instagram_login_client_id:
                secrets_data['instagramLoginClientId'] = instagram_login_client_id
            if instagram_login_client_secret:
                secrets_data['instagramLoginClientSecret'] = instagram_login_client_secret
            if unified_login_config_id:
                secrets_data['unifiedLoginConfigId'] = unified_login_config_id
            if api_key:
                secrets_data['apiKey'] = api_key

            if client_id:
                config.client_id = client_id
            config.encrypted_secrets = encrypt_text(json.dumps(secrets_data))
            config.save(update_fields=['client_id', 'encrypted_secrets', 'updated_at'])
            imported_count += 1
            updated_platforms.append(platform_name)

        imported_assets_count = 0
        if isinstance(assets_list, list):
            allowed_statuses = {'Connected', 'Reconnect', 'Disconnected'}
            for a_data in assets_list:
                if not isinstance(a_data, dict):
                    continue
                platform = normalize_platform(a_data.get('platform'))
                name = str(a_data.get('name') or '').strip()
                if not platform or not name:
                    continue
                raw_status = str(a_data.get('status') or 'Connected').strip()
                asset_status = raw_status if raw_status in allowed_statuses else 'Connected'
                asset, _ = SocialAsset.objects.get_or_create(platform=platform, name=name)
                asset.handle = str(a_data.get('handle') or asset.handle or '').strip()
                asset.status = asset_status
                asset.followers_count = str(a_data.get('followersCount') or asset.followers_count or '').strip()
                creds = a_data.get('credentials')
                if isinstance(creds, dict) and creds:
                    asset.encrypted_credentials = encrypt_text(json.dumps(creds))
                asset.save()
                imported_assets_count += 1

    if imported_count == 0 and imported_assets_count == 0 and not callback_base_present:
        return Response(
            {'detail': 'No valid credentials could be imported. Please verify clientId and clientSecret are present.'},
            status=status.HTTP_400_BAD_REQUEST
        )

    platforms = ('Facebook', 'YouTube', 'TikTok', 'Instagram')
    saved = {item.platform: item for item in PlatformApiConfig.objects.all()}
    callback_config = OAuthCallbackConfig.objects.filter(pk=1).first()
    restored_callback_base = (
        callback_config.callback_base_url
        if callback_config is not None and callback_config.callback_base_url is not None
        else ''
    )
    callback_base_source = 'custom' if restored_callback_base else 'automatic'
    restored_items = []
    if imported_count:
        restored_items.append(f'{imported_count} developer gateway(s)')
    if imported_assets_count:
        restored_items.append(f'{imported_assets_count} connected social channel(s)')
    if callback_base_present:
        restored_items.append('OAuth callback base settings')
    msg = 'Successfully restored ' + ', '.join(restored_items)
    if updated_platforms:
        msg += f' ({", ".join(updated_platforms)})'
    msg += '.'
    return Response({
        'detail': msg,
        'importedCount': imported_count,
        'importedAssetsCount': imported_assets_count,
        'updatedPlatforms': updated_platforms,
        'callbackBaseUrl': restored_callback_base,
        'callbackBaseSource': callback_base_source,
        'configs': [
            platform_config_payload(saved[p], request) if p in saved else {
                'platform': p, 'clientId': '', 'configured': False,
                'hasApiKey': False, 'updatedAt': None,
                'callbackUrl': oauth_callback_uri(request, p),
            }
            for p in platforms
        ]
    })


def _local_server_port(request):
    raw_port = str(request.META.get('SERVER_PORT') or os.environ.get('PORT') or '1028').strip()
    try:
        port = int(raw_port)
        if 1 <= port <= 65535:
            return port
    except ValueError:
        pass
    return 1028


@api_view(['GET', 'POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def https_tunnel_control(request):
    from .tunnel import get_tunnel_status, start_https_tunnel, stop_https_tunnel

    port = _local_server_port(request)
    local_url = f"http://127.0.0.1:{port}"

    if request.method == 'GET':
        state = get_tunnel_status()
        return Response({
            **state,
            'localUrl': local_url,
            'configs': _serialize_platform_configs(request),
        })

    action_name = str(request.data.get('action') or 'start').strip().lower()
    if action_name == 'stop':
        stop_https_tunnel()
        return Response({
            'active': False,
            'tunnelUrl': None,
            'managed': False,
            'localUrl': local_url,
            'configs': _serialize_platform_configs(request),
        })

    if action_name != 'start':
        return Response({'detail': 'Invalid tunnel action. Use "start" or "stop".'}, status=status.HTTP_400_BAD_REQUEST)

    tunnel_url = start_https_tunnel(local_port=port, timeout=25)
    if not tunnel_url:
        return Response(
            {
                'detail': (
                    'Could not start a verified temporary HTTPS tunnel. Check the internet connection '
                    'and the Cloudflare/OpenSSH tunnel diagnostics in the application log.'
                )
            },
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    return Response({
        'active': True,
        'tunnelUrl': tunnel_url,
        'managed': True,
        'localUrl': local_url,
        'configs': _serialize_platform_configs(request),
    })


@api_view(['GET', 'PUT'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSignedInMember])
def oauth_callback_base_config(request):
    if request.method == 'PUT':
        if not has_min_role(request.user, 'Manager'):
            return Response(
                {'detail': 'Only a Manager or Super Admin can change the OAuth callback base URL.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = OAuthCallbackBaseUrlSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        config, _ = OAuthCallbackConfig.objects.get_or_create(pk=1)
        config.callback_base_url = serializer.validated_data['callbackBaseUrl']
        config.save(update_fields=['callback_base_url', 'updated_at'])

    config = OAuthCallbackConfig.objects.filter(pk=1).first()
    if config is not None and config.callback_base_url is not None:
        callback_base = config.callback_base_url
        source = 'custom' if callback_base else 'automatic'
    else:
        callback_base = ''
        source = 'automatic'
    return Response({
        'callbackBaseUrl': callback_base,
        'source': source,
        'configs': _serialize_platform_configs(request),
    })


def _resolve_oauth_caller_origin(request):
    candidates = []
    raw_origin = (request.headers.get('Origin') or '').strip()
    if raw_origin and raw_origin.lower() != 'null':
        candidates.append(raw_origin)
    raw_referer = (request.headers.get('Referer') or '').strip()
    if raw_referer:
        candidates.append(raw_referer)
    try:
        host = request.get_host()
    except Exception:
        host = ''
    if host:
        candidates.append(f'{request.scheme}://{host}')
    for candidate in candidates:
        parsed = urlparse(candidate)
        if parsed.scheme in ('http', 'https') and parsed.netloc:
            return f'{parsed.scheme}://{parsed.netloc}'
    return ''


def oauth_callback_uri(request, platform):
    path = reverse('platform-oauth-callback', kwargs={'platform': platform.lower()})
    relay_base = _oauth_callback_base_url()
    if relay_base:
        return f"{relay_base}{path}"
    uri = request.build_absolute_uri(path)
    if not uri.startswith('https://'):
        tunnel = getattr(settings, 'PUBLIC_TUNNEL_URL', '') or os.environ.get('PUBLIC_TUNNEL_URL', '')
        if tunnel:
            return f"{tunnel.rstrip('/')}{path}"
    return uri


def _oauth_callback_base_url():
    config = OAuthCallbackConfig.objects.filter(pk=1).first()
    if config is not None and config.callback_base_url is not None:
        return config.callback_base_url.strip().rstrip('/')
    return ''


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsManagerOrAbove])
def start_platform_oauth(request, platform):
    platform = normalize_platform(platform)
    if not platform:
        return Response({'detail': 'Unsupported platform.'}, status=status.HTTP_404_NOT_FOUND)
    asset = SocialAsset.objects.filter(pk=request.data.get('assetId'), platform=platform).first()
    if not asset:
        return Response({'detail': 'Save a destination for this platform before connecting it.'}, status=status.HTTP_400_BAD_REQUEST)
    config = PlatformApiConfig.objects.filter(platform=platform).first()
    if not config:
        return Response({'detail': f'Save {platform} developer app credentials under Settings first.'}, status=status.HTTP_400_BAD_REQUEST)
    app_secrets = load_encrypted_json(config.encrypted_secrets)
    auth_method = 'facebook_login'
    auth_client_id = config.client_id
    auth_client_secret = app_secrets.get('clientSecret', '')
    if platform == 'Instagram':
        auth_method = request.data.get('authMethod', 'facebook_login')
        if auth_method not in ('facebook_login', 'instagram_login', 'unified_login'):
            return Response({'detail': 'Choose Facebook Login or Unified Login.'}, status=status.HTTP_400_BAD_REQUEST)
        if auth_method == 'instagram_login':
            auth_client_id = app_secrets.get('instagramLoginClientId', '')
            auth_client_secret = app_secrets.get('instagramLoginClientSecret', '')
        if auth_method == 'unified_login' and not app_secrets.get('unifiedLoginConfigId'):
            return Response({'detail': 'Save the Instagram Unified Login configuration ID under Settings first.'}, status=status.HTTP_400_BAD_REQUEST)
    if not auth_client_id or not auth_client_secret:
        return Response({'detail': f'Save {platform} developer app credentials under Settings first.'}, status=status.HTTP_400_BAD_REQUEST)

    mode = request.data.get('mode', 'redirect')
    token = secrets.token_urlsafe(32)
    caller_origin = _resolve_oauth_caller_origin(request)
    if caller_origin:
        encoded_origin = base64.urlsafe_b64encode(caller_origin.encode('utf-8')).decode('ascii').rstrip('=')
        state = f'{encoded_origin}.{token}'
    else:
        state = token
    callback = oauth_callback_uri(request, platform)
    pending = request.session.get('platform_oauth_pending', {})
    flow_info = {
        'platform': platform, 'assetId': asset.pk, 'callback': callback,
        'createdAt': time.time(), 'mode': mode,
    }
    if platform == 'Instagram':
        flow_info['authMethod'] = auth_method
        if auth_method == 'unified_login':
            flow_info['configId'] = app_secrets['unifiedLoginConfigId']
    common = {'response_type': 'code', 'redirect_uri': callback, 'state': state}
    meta_config_id = getattr(settings, 'META_LOGIN_CONFIG_ID', '').strip()
    if platform == 'Facebook':
        params = {**common, 'client_id': config.client_id, 'scope': 'pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement,publish_video,read_insights'}
        if meta_config_id:
            params['config_id'] = meta_config_id
            params.pop('scope', None)
        auth_url = 'https://www.facebook.com/v26.0/dialog/oauth?' + urlencode(params)
    elif platform == 'Instagram':
        if auth_method == 'unified_login':
            params = {
                **common,
                'client_id': auth_client_id,
                'config_id': app_secrets['unifiedLoginConfigId'],
                'prompt': 'login',
            }
            auth_url = 'https://www.facebook.com/v26.0/dialog/oauth?' + urlencode(params)
        elif auth_method == 'instagram_login':
            params = {
                **common,
                'client_id': auth_client_id,
                'scope': ','.join((
                    'instagram_business_basic',
                    'instagram_business_content_publish',
                    'instagram_business_manage_comments',
                    'instagram_business_manage_insights',
                )),
                'enable_fb_login': 'false',
            }
            auth_url = 'https://www.instagram.com/oauth/authorize?' + urlencode(params)
        else:
            params = {**common, 'client_id': auth_client_id, 'scope': 'pages_show_list,pages_read_engagement,pages_manage_posts,publish_video,instagram_basic,instagram_content_publish,instagram_manage_comments,instagram_manage_insights'}
            if meta_config_id:
                params['config_id'] = meta_config_id
                params.pop('scope', None)
            auth_url = 'https://www.facebook.com/v26.0/dialog/oauth?' + urlencode(params)
    elif platform == 'YouTube':
        params = {**common, 'client_id': config.client_id,
                  'scope': 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube.force-ssl https://www.googleapis.com/auth/yt-analytics.readonly',
                  'access_type': 'offline', 'prompt': 'consent', 'include_granted_scopes': 'true'}
        auth_url = 'https://accounts.google.com/o/oauth2/v2/auth?' + urlencode(params)
    else:
        code_verifier = secrets.token_urlsafe(64)
        hashed = hashlib.sha256(code_verifier.encode('ascii')).digest()
        code_challenge = base64.urlsafe_b64encode(hashed).decode('ascii').rstrip('=')
        flow_info['code_verifier'] = code_verifier
        params = {
            **common,
            'client_key': config.client_id,
            'scope': 'user.info.basic,user.info.stats,video.publish,video.list',
            'code_challenge': code_challenge,
            'code_challenge_method': 'S256',
        }
        auth_url = 'https://www.tiktok.com/v2/auth/authorize/?' + urlencode(params)
    cache.set(f'platform_oauth_{state}', flow_info, timeout=900)
    pending[state] = flow_info
    request.session['platform_oauth_pending'] = pending
    request.session.modified = True
    return Response({'authorizationUrl': auth_url})


def oauth_identity_matches(asset, platform, identity):
    name = asset.name.strip().casefold()
    handle = asset.handle.strip().casefold().rstrip('/').split('/')[-1].lstrip('@')
    if platform == 'YouTube':
        profile_name = identity.get('snippet', {}).get('title', '').casefold()
        profile_id = str(identity.get('id', '')).casefold()
        custom_url = str(identity.get('snippet', {}).get('customUrl', '')).casefold().lstrip('@')
        if custom_url and custom_url == handle:
            return True
        if profile_name and profile_name == name:
            return True
        if profile_id and profile_id == handle:
            return True
        return False
    elif platform == 'TikTok':
        profile_name = identity.get('display_name', '').casefold()
        profile_id = str(identity.get('open_id', '')).casefold()
        username = str(identity.get('username', '')).casefold().lstrip('@')
        if username and username == handle:
            return True
    elif platform == 'Instagram':
        ig_username = str(identity.get('username', '')).casefold().lstrip('@')
        ig_id = str(identity.get('id', '')).casefold()
        ig_name = str(identity.get('name', '')).casefold()
        return bool(
            (ig_username and ig_username == handle)
            or (ig_id and ig_id == handle)
            or (ig_name and ig_name == name)
        )
    elif platform == 'Facebook':
        page_name = str(identity.get('name', '')).strip().casefold()
        page_id = str(identity.get('id', '')).strip().casefold()
        facebook_handle = asset.handle.strip()
        if facebook_handle and '://' not in facebook_handle:
            facebook_handle = f'https://www.facebook.com/{facebook_handle.lstrip("/")}'
        parsed_handle = urlparse(facebook_handle)
        handle_page_ids = {
            value.casefold()
            for value in parse_qs(parsed_handle.query).get('id', [])
            if value
        }
        path_handle = parsed_handle.path.rstrip('/').split('/')[-1].casefold().lstrip('@')
        if path_handle and path_handle not in {'profile.php', 'pages', ''}:
            handle = path_handle
        return bool(
            (page_id and page_id == handle)
            or (page_id and page_id in handle_page_ids)
            or (page_name and page_name == name)
        )
    else:
        profile_name = str(identity.get('name', '')).casefold()
        profile_id = str(identity.get('id', '')).casefold()
    return bool((profile_name and profile_name == name) or (profile_id and profile_id == handle))


def _oauth_response(is_popup, success, detail='', platform='', asset_pk=None):
    log_debug(f"[_oauth_response] success={success}, platform={platform}, asset_pk={asset_pk}, detail={detail}")
    if is_popup:
        if success:
            payload = json.dumps({'oauth': 'connected', 'platform': platform, 'assetId': asset_pk})
        else:
            payload = json.dumps({'oauth': 'failed', 'reason': detail})
        payload = payload.replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
        safe_message = 'Authorization complete.' if success else f'Authorization failed: {escape(detail)}'
        html = f'''<!DOCTYPE html><html><head><title>{'Authorized' if success else 'Authorization failed'}</title></head><body>
<script>
  try {{
    window.opener && window.opener.postMessage({payload}, window.location.origin);
  }} catch(e) {{}}
  window.close();
</script>
<p style="font-family:sans-serif;text-align:center;padding:2rem;">
  {safe_message}
  You can close this window.
</p>
</body></html>'''
        return HttpResponse(html, content_type='text/html')
    if success:
        return redirect('/?oauth=connected')
    return redirect(f'/?oauth=failed&reason={quote(detail)}')


def _normalize_oauth_token_response(payload):
    if not isinstance(payload, dict):
        return {}
    data = payload.get('data')
    if isinstance(data, list) and data and isinstance(data[0], dict):
        return {**payload, **data[0]}
    return payload


def _sync_meta_sibling_assets(platform, auth_method, target_asset, identities):
    if platform not in ('Facebook', 'Instagram'):
        return []
    if platform == 'Instagram' and auth_method != 'facebook_login':
        return []

    omitted = []
    for sibling in SocialAsset.objects.filter(platform=platform).exclude(pk=target_asset.pk):
        saved = load_encrypted_json(sibling.encrypted_credentials)
        if platform == 'Instagram' and saved.get('loginMethod', 'facebook_login') != 'facebook_login':
            continue

        saved_id = str(saved.get('pageId' if platform == 'Facebook' else 'accountId') or '')
        match = None
        for item in identities:
            if not isinstance(item, dict):
                continue
            item_id = str(item.get('id') or '')
            if (saved_id and item_id == saved_id) or oauth_identity_matches(sibling, platform, item):
                match = item
                break

        if match:
            updated_fields = []
            if platform == 'Facebook' and match.get('access_token'):
                saved['pageId'] = str(match.get('id') or saved_id)
                saved['token'] = match['access_token']
                sibling.encrypted_credentials = encrypt_text(json.dumps(saved))
                updated_fields.append('encrypted_credentials')
            elif platform == 'Instagram' and (match.get('access_token') or match.get('id')):
                if match.get('id'):
                    saved['accountId'] = str(match['id'])
                if match.get('access_token'):
                    saved['accessToken'] = match['access_token']
                if match.get('page_id'):
                    saved['pageId'] = str(match['page_id'])
                sibling.encrypted_credentials = encrypt_text(json.dumps(saved))
                updated_fields.append('encrypted_credentials')
            if sibling.status == 'Reconnect':
                sibling.status = 'Connected'
                updated_fields.append('status')
            if updated_fields:
                updated_fields.append('updated_at')
                sibling.save(update_fields=updated_fields)
        elif sibling.status == 'Connected' and (
            saved.get('token') or saved.get('accessToken') or saved_id
        ):
            sibling.status = 'Reconnect'
            sibling.save(update_fields=['status', 'updated_at'])
            omitted.append(sibling.name)

    if omitted:
        logger.warning(
            "Meta OAuth for %s omitted previously connected %s destination(s): %s",
            target_asset.name,
            platform,
            ", ".join(omitted),
        )
    return omitted


@api_view(['GET'])
@authentication_classes([])
@permission_classes([AllowAny])
def platform_oauth_callback(request, platform):
    platform = normalize_platform(platform)
    if not platform:
        return redirect('/?oauth=failed&reason=unsupported_platform')
    state = request.query_params.get('state', '')
    flow = None
    if state:
        flow = cache.get(f'platform_oauth_{state}')
    if not flow:
        pending = request.session.get('platform_oauth_pending', {})
        flow = pending.get(state) if state else None
    is_popup = flow.get('mode') == 'popup' if flow else False
    if (not flow or flow.get('platform') != platform
            or time.time() - flow.get('createdAt', 0) > 900
            or request.query_params.get('error')):
        error_param = request.query_params.get('error', '')
        error_desc = request.query_params.get('error_description', '')
        detail = f"{error_param}: {error_desc}".strip(': ') if error_param else 'Session authorization expired or invalid.'
        return _oauth_response(is_popup, False, detail, platform=platform)

    if state:
        cache.delete(f'platform_oauth_{state}')
        pending = request.session.get('platform_oauth_pending', {})
        if isinstance(pending, dict) and state in pending:
            pending.pop(state, None)
            request.session['platform_oauth_pending'] = pending

    config = PlatformApiConfig.objects.filter(platform=platform).first()
    asset = SocialAsset.objects.filter(pk=flow.get('assetId'), platform=platform).first()
    if not config or not asset:
        return _oauth_response(is_popup, False, 'Config or destination not found.', platform=platform)
    try:
        app_secrets = load_encrypted_json(config.encrypted_secrets)
        auth_method = flow.get('authMethod', 'facebook_login')
        client_id = config.client_id
        client_secret = app_secrets.get('clientSecret', '')
        if platform == 'Instagram' and auth_method == 'instagram_login':
            client_id = app_secrets.get('instagramLoginClientId', '')
            client_secret = app_secrets.get('instagramLoginClientSecret', '')
        code = request.query_params.get('code', '')
        if not code or not client_id or not client_secret:
            raise OAuthProviderError('Authorization code was not returned.')
        if platform == 'YouTube':
            token_data = call_json('https://oauth2.googleapis.com/token', method='POST', data={
                'code': code, 'client_id': config.client_id, 'client_secret': client_secret,
                'redirect_uri': flow['callback'], 'grant_type': 'authorization_code',
            })
        elif platform == 'TikTok':
            data = {
                'client_key': config.client_id, 'client_secret': client_secret,
                'code': code, 'grant_type': 'authorization_code', 'redirect_uri': flow['callback'],
            }
            if flow.get('code_verifier'):
                data['code_verifier'] = flow['code_verifier']
            token_data = call_json('https://open.tiktokapis.com/v2/oauth/token/', method='POST', data=data)
        elif platform == 'Instagram' and auth_method == 'instagram_login':
            short_lived = _normalize_oauth_token_response(call_json('https://api.instagram.com/oauth/access_token', method='POST', data={
                'client_id': client_id,
                'client_secret': client_secret,
                'grant_type': 'authorization_code',
                'redirect_uri': flow['callback'],
                'code': code,
            }))
            short_token = short_lived.get('access_token')
            if not short_token:
                raise OAuthProviderError('Instagram did not return an access token.')
            token_data = _normalize_oauth_token_response(call_json('https://graph.instagram.com/access_token', params={
                'grant_type': 'ig_exchange_token',
                'client_secret': client_secret,
                'access_token': short_token,
            }))
            token_data.setdefault('token_type', short_lived.get('token_type', 'bearer'))
        else:
            token_data = call_json('https://graph.facebook.com/v26.0/oauth/access_token', params={
                'client_id': client_id, 'client_secret': client_secret,
                'redirect_uri': flow['callback'], 'code': code,
            })

        if platform == 'TikTok':
            data_block = token_data.get('data', {}) if isinstance(token_data.get('data'), dict) else {}
            token = data_block.get('access_token') or token_data.get('access_token')
            refresh_token = data_block.get('refresh_token') or token_data.get('refresh_token', '')
            open_id = data_block.get('open_id') or token_data.get('open_id', '')
        else:
            token = token_data.get('access_token')
            refresh_token = token_data.get('refresh_token', '')
            open_id = ''
        if not token:
            raise OAuthProviderError('The platform did not return an access token.')
        identities = account_identity(platform, token, auth_method=auth_method)
        identity = next((item for item in identities if oauth_identity_matches(asset, platform, item)), None)
        if not identity and len(identities) == 1 and not (
            platform == 'Instagram' and auth_method in ('instagram_login', 'unified_login')
        ):
            identity = identities[0]
        if not identity and platform == 'TikTok':
            identity = {'open_id': open_id, 'username': asset.handle.lstrip('@')}
        if not identity and platform == 'Instagram' and auth_method == 'facebook_login' and identities:
            identity = identities[0]
        if not identity:
            safe_ids = [
                {k: item.get(k) for k in ('id', 'name', 'username', 'page_id') if item.get(k)}
                for item in identities
                if isinstance(item, dict)
            ]
            logger.warning(
                f"OAuth identity mismatch for {platform} asset {asset.pk} "
                f"(name={asset.name!r}, handle={asset.handle!r}): "
                f"returned {len(identities)} identities={safe_ids}"
            )
            raise OAuthProviderError('The authorized account did not match this destination name or handle.')

        if platform == 'Facebook':
            account_tokens = {'pageId': identity['id'], 'token': identity['access_token']}
            asset.handle = identity['id']
        elif platform == 'YouTube':
            custom_url = identity.get('snippet', {}).get('customUrl', '')
            handle_val = custom_url if custom_url else identity['id']
            if not handle_val.startswith('@') and custom_url:
                handle_val = '@' + handle_val
            account_tokens = {
                'channelId': identity['id'],
                'channelTitle': identity.get('snippet', {}).get('title', ''),
                'accessToken': token,
                'refreshToken': token_data.get('refresh_token', '')
            }
            asset.handle = handle_val
        elif platform == 'TikTok':
            user = identity or {}
            user_open_id = user.get('open_id') or open_id
            account_tokens = {
                'openId': user_open_id,
                'accessToken': token,
                'refreshToken': refresh_token
            }
            if user.get('username'):
                asset.handle = '@' + user['username']
            elif user.get('display_name') and not asset.handle:
                asset.handle = user['display_name']
        elif platform == 'Instagram':
            account_tokens = {
                'accountId': str(identity.get('user_id') or identity.get('id', '')),
                'accessToken': identity.get('access_token') or token,
                'pageId': str(identity.get('page_id', '')),
                'loginMethod': auth_method,
            }
            if auth_method == 'unified_login':
                account_tokens['clientBusinessId'] = str(identity.get('client_business_id', ''))
                account_tokens['configId'] = flow.get('configId', '')
            if auth_method == 'instagram_login' and token_data.get('expires_in'):
                account_tokens['expiresAt'] = time.time() + float(token_data['expires_in'])
            asset.handle = '@' + identity['username'] if identity.get('username') else str(identity.get('id', ''))
        else:
            account_tokens = {'accountId': str(identity.get('user_id') or identity.get('id')),
                              'accessToken': token}
            asset.handle = '@' + identity.get('username', '') if identity.get('username') else account_tokens['accountId']

        saved = load_encrypted_json(asset.encrypted_credentials)
        saved.update({key: value for key, value in account_tokens.items() if value})
        asset.encrypted_credentials = encrypt_text(json.dumps(saved))
        asset.status = 'Connected'
        asset.save(update_fields=['encrypted_credentials', 'status', 'handle', 'updated_at'])
        _sync_meta_sibling_assets(platform, auth_method, asset, identities)
        return _oauth_response(is_popup, True, platform=platform, asset_pk=asset.pk)
    except Exception as exc:
        logger.error(f"[oauth_callback] {platform} error: {type(exc).__name__}: {exc}", exc_info=True)
        if isinstance(exc, OAuthProviderError):
            return _oauth_response(is_popup, False, str(exc), platform=platform)
        return _oauth_response(is_popup, False, 'Authorization failed due to a server error. Please try again.', platform=platform)


class SocialAssetViewSet(viewsets.ModelViewSet):
    serializer_class = SocialAssetSerializer
    authentication_classes = [SessionMemberAuthentication]

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [IsSignedInMember()]
        return [IsManagerOrAbove()]

    def get_queryset(self):
        user = self.request.user
        queryset = SocialAsset.objects.all()
        if not has_min_role(user, 'Manager'):
            queryset = queryset.filter(pk__in=user.assigned_assets.values_list('pk', flat=True))
        return queryset.order_by('-created_at')

    @transaction.atomic
    def perform_destroy(self, instance):
        asset_id = str(instance.pk)
        instance.delete()
        changed = []
        remaining_asset_ids = set()
        for content in ContentItem.objects.only('id', 'selected_asset_ids', 'status').iterator(chunk_size=200):
            current_ids = [str(value) for value in (content.selected_asset_ids or [])]
            selected = [value for value in current_ids if value != asset_id]
            if selected != current_ids:
                content.selected_asset_ids = selected
                remaining_asset_ids.update(selected)
                changed.append(content)
        if not changed:
            return
        platform_by_asset = {
            str(pk): platform
            for pk, platform in SocialAsset.objects.filter(pk__in=remaining_asset_ids).values_list('pk', 'platform')
        }
        queued_content_ids = set(PublishingJob.objects.filter(
            content_id__in=[content.pk for content in changed]
        ).values_list('content_id', flat=True).distinct())
        for content in changed:
            content.platforms = sorted({platform_by_asset[value] for value in content.selected_asset_ids if value in platform_by_asset})
            if content.pk not in queued_content_ids and content.status != 'Draft':
                content.status = 'Draft'
                content.date_display = 'No destinations selected'
        ContentItem.objects.bulk_update(
            changed, ['selected_asset_ids', 'platforms', 'status', 'date_display'], batch_size=500
        )


class TeamMemberViewSet(viewsets.ModelViewSet):
    serializer_class = TeamMemberSerializer
    authentication_classes = [SessionMemberAuthentication]

    def get_permissions(self):
        if self.action in ('list', 'retrieve', 'update', 'partial_update'):
            return [IsExecutiveOrAbove()]
        return [IsManagerOrAbove()]

    def get_queryset(self):
        return TeamMember.objects.all().order_by('id')

    def perform_create(self, serializer):
        requested_role = serializer.validated_data.get('role', 'Uploader')
        if not has_min_role(self.request.user, 'Super Admin') and requested_role == 'Super Admin':
            raise serializers.ValidationError({'role': 'Only a Super Admin can create a Super Admin account.'})
        serializer.save()

    def update(self, request, *args, **kwargs):
        if request.user.role == 'Executive':
            member = self.get_object()
            if member.role not in ('Uploader', 'Analyst'):
                return Response(
                    {'detail': 'Executives can only manage assigned assets or passwords for Uploader and Analyst roles.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            allowed_keys = {'assignedAssetIds', 'password'}
            extra_keys = set(request.data.keys()) - allowed_keys
            if extra_keys or not (set(request.data.keys()) & allowed_keys):
                return Response(
                    {'detail': 'Executives can only update assignedAssetIds or password for Uploader and Analyst members.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
            exec_asset_ids = {str(pk) for pk in request.user.assigned_assets.values_list('pk', flat=True)}
            member_asset_ids_before = {str(pk) for pk in member.assigned_assets.values_list('pk', flat=True)}
            if 'assignedAssetIds' in request.data:
                requested_ids = {str(v) for v in (request.data.get('assignedAssetIds') or [])}
                if not requested_ids.issubset(exec_asset_ids):
                    return Response(
                        {'detail': 'You can only assign assets that are allocated to your own account.'},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                existing_outside = set(
                    str(pk) for pk in member.assigned_assets.exclude(pk__in=exec_asset_ids).values_list('pk', flat=True)
                )
                member.assigned_assets.set(list(existing_outside | requested_ids))
            if 'password' in request.data:
                member_asset_ids_after = {str(pk) for pk in member.assigned_assets.values_list('pk', flat=True)}
                if not (exec_asset_ids & (member_asset_ids_before | member_asset_ids_after)):
                    return Response(
                        {'detail': 'You can only reset passwords for members sharing at least one assigned asset.'},
                        status=status.HTTP_403_FORBIDDEN,
                    )
                raw_password = request.data.get('password')
                if not isinstance(raw_password, str) or not raw_password.strip():
                    raise serializers.ValidationError({'password': ['Password cannot be empty or whitespace.']})
                if len(raw_password) < 10:
                    raise serializers.ValidationError({'password': ['Use at least 10 characters.']})
                try:
                    validate_password(raw_password)
                except DjangoValidationError as exc:
                    raise serializers.ValidationError({'password': list(exc.messages)})
                member.password = make_password(raw_password)
                member.save(update_fields=['password'])
            return Response(self.get_serializer(member).data)
        if request.user.role == 'Manager':
            member = self.get_object()
            if member.role == 'Super Admin':
                return Response(
                    {'detail': 'Only a Super Admin can modify a Super Admin account.'},
                    status=status.HTTP_403_FORBIDDEN,
                )
        return super().update(request, *args, **kwargs)

    def perform_update(self, serializer):
        with transaction.atomic():
            lock_workspace_row()
            active_super_ids = list(
                TeamMember.objects.filter(role='Super Admin', is_active=True).order_by('pk').values_list('pk', flat=True)
            )
            member = TeamMember.objects.select_for_update().get(pk=serializer.instance.pk)
            next_role = serializer.validated_data.get('role', member.role)
            if not has_min_role(self.request.user, 'Super Admin') and (
                member.role == 'Super Admin' or next_role == 'Super Admin'
            ):
                raise serializers.ValidationError({'role': 'Only a Super Admin can modify or assign the Super Admin role.'})
            if (member.is_active and member.role == 'Super Admin' and next_role != 'Super Admin'
                    and len(active_super_ids) <= 1):
                raise serializers.ValidationError({'role': 'The workspace must keep at least one active Super Admin.'})
            serializer.save()

    def destroy(self, request, *args, **kwargs):
        with transaction.atomic():
            lock_workspace_row()
            member = self.get_object()
            member = TeamMember.objects.select_for_update().get(pk=member.pk)
            if member.pk == request.user.pk:
                return Response({'detail': 'You cannot remove the account you are currently using.'}, status=status.HTTP_400_BAD_REQUEST)
            if not has_min_role(request.user, 'Super Admin') and member.role == 'Super Admin':
                return Response({'detail': 'Only a Super Admin can remove a Super Admin account.'}, status=status.HTTP_403_FORBIDDEN)
            if member.role == 'Super Admin' and TeamMember.objects.filter(role='Super Admin', is_active=True).count() <= 1:
                return Response({'detail': 'The workspace must keep at least one active Super Admin.'}, status=status.HTTP_400_BAD_REQUEST)
            self.perform_destroy(member)
        return Response(status=status.HTTP_204_NO_CONTENT)


class ContentItemViewSet(viewsets.ModelViewSet):
    serializer_class = ContentItemSerializer
    authentication_classes = [SessionMemberAuthentication]

    def get_permissions(self):
        if self.action in ('list', 'retrieve', 'create'):
            return [IsSignedInMember()]
        return [IsAnalystOrAbove()]

    def _cleanup_unreferenced_uploads(self, names):
        for name in names:
            try:
                referenced = (
                    ContentMediaVariant.objects.filter(file=name).exists()
                    or ContentItem.objects.filter(
                        Q(vertical_video=name) | Q(vertical_thumb=name)
                        | Q(youtube_video=name) | Q(youtube_thumb=name)
                    ).exists()
                )
            except Exception as exc:
                logger.error(f"[_cleanup_unreferenced_uploads] Failed checking references for {name}: {exc}")
                continue
            if not referenced:
                default_storage.delete(name)

    def get_queryset(self):
        user = self.request.user
        queryset = ContentItem.objects.select_related('created_by').prefetch_related(
            'jobs__asset', 'jobs__video_variant', 'jobs__thumbnail_variant', 'media_variants'
        ).order_by('-created_at')
        if user.role == 'Uploader':
            queryset = queryset.filter(created_by=user).distinct()
        elif not has_min_role(user, 'Manager'):
            queryset = queryset.filter(Q(created_by=user) | Q(jobs__asset__in=user.assigned_assets.all())).distinct()
        return queryset

    def _import_media_variants(self, content):
        raw = self.request.data.get('mediaVariants')
        if not raw:
            return list(content.media_variants.all())
        try:
            entries = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, json.JSONDecodeError):
            raise serializers.ValidationError({'mediaVariants': 'Invalid media variant metadata.'})
        if not isinstance(entries, list) or len(entries) > 100:
            raise serializers.ValidationError({'mediaVariants': 'Provide at most 100 media files.'})
        old = list(content.media_variants.all())
        for variant in old:
            name = variant.file.name
            variant.delete()
            if name:
                transaction.on_commit(lambda stored_name=name: default_storage.delete(stored_name))
        created = []
        allowed_aspects = {'square', 'portrait', 'landscape'}
        for index, entry in enumerate(entries):
            if not isinstance(entry, dict):
                raise serializers.ValidationError({'mediaVariants': 'Invalid media variant entry.'})
            key = entry.get('key')
            upload = self.request.FILES.get(key)
            kind, aspect = entry.get('mediaKind'), entry.get('aspectRatio')
            if not upload or kind not in ('video', 'thumbnail') or aspect not in allowed_aspects:
                raise serializers.ValidationError({'mediaVariants': f'Invalid uploaded file at position {index + 1}.'})
            try:
                if kind == 'video':
                    from .media_validation import validate_video_upload
                    _, width, height = validate_video_upload(upload)
                else:
                    from .media_validation import validate_image_upload
                    width, height, _ = validate_image_upload(upload)
            except (serializers.ValidationError, TypeError, ValueError) as error:
                message = error.detail if isinstance(error, serializers.ValidationError) else 'The media dimensions are invalid.'
                raise serializers.ValidationError({'mediaVariants': f'{upload.name}: {message}'}) from error
            if width <= 0 or height <= 0 or width > 100_000 or height > 100_000:
                raise serializers.ValidationError({'mediaVariants': f'{upload.name} has invalid or unsupported dimensions.'})
            ratio = width / height
            expected = {'square': 1, 'portrait': 9 / 16, 'landscape': 16 / 9}[aspect]
            if abs(ratio - expected) / expected > 0.08:
                raise serializers.ValidationError({'mediaVariants': f'{upload.name} dimensions do not match {aspect}.'})
            created.append(ContentMediaVariant.objects.create(
                content=content, media_kind=kind, aspect_ratio=aspect, file=upload,
                original_name=upload.name[:255], width=width, height=height
            ))
            self._request_upload_names.add(created[-1].file.name)
            from .tasks import process_media_variant
            transaction.on_commit(lambda variant_id=created[-1].pk: process_media_variant.delay(variant_id))
        return created

    def _selected_variant(self, variants, kind, priorities, selections):
        for aspect in priorities:
            options = [item for item in variants if item.media_kind == kind and item.aspect_ratio == aspect]
            if options:
                index = int(selections.get(kind, {}).get(aspect, 0))
                if index == -1:
                    continue
                if index >= len(options):
                    raise serializers.ValidationError({
                        'mediaSelections': f'The selected {aspect} {kind} is no longer available. Choose it again.'
                    })
                return options[index]
        return None

    def _replace_jobs(self, serializer, content, is_create):
        data = serializer.validated_data
        selected_ids = data.get('selected_asset_ids', content.selected_asset_ids if not is_create else [])
        requested_status = self.request.data.get('status', content.status if not is_create else 'Draft')
        if requested_status not in ('Draft', 'Ready'):
            raise serializers.ValidationError({'status': 'Use Draft or Ready; platform-published status is reserved for a verified integration.'})
        if self.request.user.role == 'Uploader' and requested_status == 'Draft':
            raise serializers.ValidationError({'status': 'Uploaders cannot save drafts. Publish or schedule directly.'})
        content.status = requested_status
        if content.status != 'Draft' and not selected_ids:
            raise serializers.ValidationError({'selectedAssetIds': 'Select at least one destination.'})
        assets = list(SocialAsset.objects.filter(pk__in=selected_ids))
        if len(assets) != len(set(str(value) for value in selected_ids)):
            raise serializers.ValidationError({'selectedAssetIds': 'One or more selected destinations no longer exist.'})
        if not has_min_role(self.request.user, 'Manager'):
            allowed_ids = set(str(value) for value in self.request.user.assigned_assets.values_list('pk', flat=True))
            if any(str(asset.pk) not in allowed_ids for asset in assets):
                raise serializers.ValidationError({'selectedAssetIds': 'You can only use destinations assigned to your account.'})
        content.platforms = sorted({asset.platform for asset in assets})
        content.selected_asset_ids = [str(asset.pk) for asset in assets]
        variants = self._import_media_variants(content)
        raw_selections = self.request.data.get('mediaSelections', '{}')
        try:
            selections = json.loads(raw_selections) if isinstance(raw_selections, str) else raw_selections
        except (TypeError, json.JSONDecodeError):
            raise serializers.ValidationError({'mediaSelections': 'Media selections must be a valid JSON object.'})
        if not isinstance(selections, dict):
            raise serializers.ValidationError({'mediaSelections': 'Media selections must be a valid JSON object.'})
        for kind, aspect_selections in selections.items():
            if kind not in ('video', 'thumbnail') or not isinstance(aspect_selections, dict):
                raise serializers.ValidationError({'mediaSelections': 'Choose a valid video or thumbnail selection.'})
            for aspect, index in aspect_selections.items():
                if aspect not in ('square', 'portrait', 'landscape'):
                    raise serializers.ValidationError({'mediaSelections': 'Choose a valid media aspect ratio.'})
                try:
                    if int(index) < -1:
                        raise ValueError
                except (TypeError, ValueError):
                    raise serializers.ValidationError({'mediaSelections': 'Media selection indexes must be zero or greater.'})
        raw_video_aspects = self.request.data.get('legacyVideoAspects', '{}')
        try:
            legacy_video_aspects = json.loads(raw_video_aspects) if isinstance(raw_video_aspects, str) else raw_video_aspects
        except (TypeError, json.JSONDecodeError):
            raise serializers.ValidationError({'legacyVideoAspects': 'Video aspect metadata must be a valid JSON object.'})
        if not isinstance(legacy_video_aspects, dict) or any(
            key not in ('vertical', 'youtube') or value not in (None, 'square', 'portrait', 'landscape')
            for key, value in legacy_video_aspects.items()
        ):
            raise serializers.ValidationError({'legacyVideoAspects': 'Choose a supported aspect for each direct video.'})
        content.jobs.all().delete()
        if requested_status == 'Draft':
            content.date_display = 'Draft'
            content.save()
            return
        asset_timing = self.request.data.get('assetTiming', {})
        asset_times = self.request.data.get('assetTimes', {})
        platform_timing = self.request.data.get('platformTiming', {})
        platform_times = self.request.data.get('platformTimes', {})
        for field_name, value in (
            ('assetTiming', asset_timing), ('assetTimes', asset_times),
            ('platformTiming', platform_timing), ('platformTimes', platform_times),
        ):
            if isinstance(value, str):
                try:
                    value = json.loads(value or '{}')
                except json.JSONDecodeError:
                    raise serializers.ValidationError({field_name: 'Enter a valid JSON object.'})
            if not isinstance(value, dict):
                raise serializers.ValidationError({field_name: 'Enter a valid JSON object.'})
            if field_name == 'assetTiming':
                asset_timing = value
            elif field_name == 'assetTimes':
                asset_times = value
            elif field_name == 'platformTiming':
                platform_timing = value
            else:
                platform_times = value
        auto_publish = self.request.data.get('autoPublish') in (True, 'true', '1')
        now_jobs = 0
        ready_job_ids = []
        for asset in assets:
            timing = 'now' if auto_publish else asset_timing.get(
                str(asset.pk), platform_timing.get(asset.platform, 'now')
            )
            if timing not in ('now', 'schedule'):
                raise serializers.ValidationError({'assetTiming': f'Choose Publish Now or Schedule for {asset.name}.'})
            scheduled = None
            job_status = 'Ready'
            if timing == 'schedule':
                requested_time = asset_times.get(str(asset.pk), platform_times.get(asset.platform, ''))
                if not isinstance(requested_time, str):
                    raise serializers.ValidationError({'assetTimes': f'Enter a valid schedule for {asset.name}.'})
                parsed = parse_datetime(requested_time)
                if not parsed:
                    raise serializers.ValidationError({'assetTimes': f'A valid schedule is required for {asset.name}.'})
                if timezone.is_naive(parsed):
                    workspace_tz = self.request.data.get('timezone')
                    if not workspace_tz:
                        setting, _ = WorkspaceSetting.objects.get_or_create(pk=1)
                        workspace_tz = setting.timezone or 'Asia/Dhaka'
                    try:
                        parsed = timezone.make_aware(parsed, ZoneInfo(workspace_tz))
                    except (ZoneInfoNotFoundError, TypeError, ValueError):
                        raise serializers.ValidationError({'timezone': 'Choose a valid IANA timezone.'})
                min_schedule = effective_utc_now() + datetime.timedelta(minutes=11)
                if parsed < min_schedule:
                    raise serializers.ValidationError({
                        'assetTimes': f'The schedule for {asset.name} must be at least 11 minutes in the future.'
                    })
                if asset.platform == 'Facebook':
                    max_fb_schedule = effective_utc_now() + datetime.timedelta(days=75)
                    if parsed > max_fb_schedule:
                        raise serializers.ValidationError({
                            'assetTimes': f'The schedule for {asset.name} cannot exceed 75 days in the future.'
                        })
                scheduled = parsed
                job_status = 'Scheduled'
            else:
                now_jobs += 1
            video_priorities = ['landscape', 'portrait'] if asset.platform == 'YouTube' else ['portrait', 'square', 'landscape']
            video_variant = self._selected_variant(variants, 'video', video_priorities, selections)
            legacy_video = content.youtube_video if asset.platform == 'YouTube' else content.vertical_video
            if not video_variant and not legacy_video:
                upload_section = 'YouTube' if asset.platform == 'YouTube' else 'Facebook/TikTok'
                raise serializers.ValidationError({
                    'media': f'No video is selected for {asset.name}. Choose a video in the {upload_section} media section.'
                })
            video_aspect = video_variant.aspect_ratio if video_variant else legacy_video_aspects.get(
                'youtube' if asset.platform == 'YouTube' else 'vertical'
            )
            manual_thumbnail = content.youtube_thumb if asset.platform == 'YouTube' else content.vertical_thumb
            thumbnail_priorities = [video_aspect] if video_aspect else []
            thumbnail_variant = None if manual_thumbnail else self._selected_variant(
                variants, 'thumbnail', thumbnail_priorities, selections
            )
            if thumbnail_variant:
                from .media_validation import has_portrait_thumbnail_for_landscape_video
                if has_portrait_thumbnail_for_landscape_video(video_aspect, thumbnail_variant.aspect_ratio):
                    raise serializers.ValidationError({
                        'mediaVariants': 'A portrait (9:16) thumbnail cannot be used with a landscape (16:9) video.'
                    })
            if video_variant and manual_thumbnail and manual_thumbnail.name:
                from .media_validation import classify_media_aspect, has_portrait_thumbnail_for_landscape_video, validate_image_upload
                with manual_thumbnail.open('rb') as image_file:
                    width, height, _ = validate_image_upload(image_file)
                manual_thumbnail_aspect = classify_media_aspect(width, height)
                if has_portrait_thumbnail_for_landscape_video(video_aspect, manual_thumbnail_aspect):
                    raise serializers.ValidationError({
                        'thumbnail': 'A portrait (9:16) thumbnail cannot be used with a landscape (16:9) video.'
                    })
            if asset.platform == 'YouTube':
                yt_for_asset = (content.yt_metadata or {}).get(str(asset.id), {})
                if not isinstance(yt_for_asset, dict):
                    yt_for_asset = content.yt_metadata if isinstance(content.yt_metadata, dict) else {}
                job_caption = (yt_for_asset.get('desc') or yt_for_asset.get('description') or '').strip()
                if not job_caption or job_caption in DUMMY_CAPTIONS:
                    job_caption = (content.source_info or content.title or '').strip()
            else:
                raw_caption = (content.asset_captions or {}).get(str(asset.id))
                job_caption = raw_caption.strip() if isinstance(raw_caption, str) else ''
                if not job_caption or job_caption in DUMMY_CAPTIONS:
                    job_caption = (content.source_info or content.title or '').strip()

            is_cloud_scheduled = (job_status == 'Scheduled' and asset.platform in ('YouTube', 'Facebook'))
            if job_status == 'Ready':
                initial_log = 'Queued for immediate publishing.'
            elif is_cloud_scheduled:
                initial_log = (
                    f'Scheduled for {scheduled.isoformat()} — uploading to {asset.platform} cloud servers now...'
                )
            else:
                initial_log = (
                    f'Scheduled for {scheduled.isoformat()} in local queue '
                    f'(auto-publishes at release time or next server startup).'
                )

            resolved_aspect = (
                (video_variant.aspect_ratio if video_variant else None)
                or legacy_video_aspects.get('youtube' if asset.platform == 'YouTube' else 'vertical')
                or ''
            )
            job = PublishingJob.objects.create(
                content=content, asset=asset, platform=asset.platform,
                video_variant=video_variant, thumbnail_variant=thumbnail_variant,
                video_aspect_ratio=resolved_aspect,
                caption=job_caption,
                scheduled_time=scheduled, status=job_status,
                execution_logs=[initial_log]
            )
            if job_status == 'Ready' or is_cloud_scheduled:
                ready_job_ids.append(job.pk)
        if content.status != 'Draft':
            content.status = 'Scheduled' if assets and now_jobs == 0 else ('Ready' if assets else 'Draft')
            content.date_display = 'Scheduled' if content.status == 'Scheduled' else ('Publishing...' if content.status == 'Ready' else 'Draft')
        content.save()
        return ready_job_ids

    def perform_create(self, serializer):
        self._request_upload_names = set()
        try:
            with transaction.atomic():
                content = serializer.save(created_by=self.request.user)
                for field in ('vertical_video', 'vertical_thumb', 'youtube_video', 'youtube_thumb'):
                    value = getattr(content, field)
                    if value:
                        self._request_upload_names.add(value.name)
                ready_job_ids = self._replace_jobs(serializer, content, True)
                if ready_job_ids:
                    transaction.on_commit(lambda ids=ready_job_ids: trigger_publishing_async(ids))
        except Exception:
            self._cleanup_unreferenced_uploads(self._request_upload_names)
            raise

    def perform_update(self, serializer):
        self._request_upload_names = set()
        try:
            with transaction.atomic():
                content = self.get_object()
                file_fields = {
                    'vertical_video': 'removeVerticalVideo',
                    'vertical_thumb': 'removeVerticalThumb',
                    'youtube_video': 'removeYoutubeVideo',
                    'youtube_thumb': 'removeYoutubeThumb',
                }
                previous_names = {name: getattr(content, name).name for name in file_fields if getattr(content, name)}
                content = serializer.save()
                for field_name, remove_flag in file_fields.items():
                    old_name = previous_names.get(field_name)
                    file_field = getattr(content, field_name)
                    new_name = getattr(file_field, 'name', None)
                    if new_name and new_name != old_name:
                        self._request_upload_names.add(new_name)
                    if self.request.data.get(remove_flag) == '1':
                        setattr(content, field_name, None)
                    if old_name and old_name != getattr(getattr(content, field_name), 'name', None):
                        transaction.on_commit(lambda name=old_name: default_storage.delete(name))
                content.save()
                queue_fields = {
                    'status', 'selectedAssetIds', 'selected_asset_ids', 'assetTiming', 'assetTimes',
                    'platformTiming', 'platformTimes', 'autoPublish', 'timezone', 'mediaSelections',
                    'legacyVideoAspects', 'mediaVariants', 'verticalVideo', 'verticalThumb',
                    'youtubeVideo', 'youtubeThumb', 'removeVerticalVideo', 'removeVerticalThumb',
                    'removeYoutubeVideo', 'removeYoutubeThumb',
                }
                queue_request = any(key in self.request.data for key in queue_fields) or bool(self.request.FILES)
                if not (serializer.partial and not queue_request):
                    ready_job_ids = self._replace_jobs(serializer, content, False)
                    if ready_job_ids:
                        transaction.on_commit(lambda ids=ready_job_ids: trigger_publishing_async(ids))
        except Exception:
            self._cleanup_unreferenced_uploads(self._request_upload_names)
            raise

    def destroy(self, request, *args, **kwargs):
        content = self.get_object()
        content.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

class WorkspaceSettingViewSet(viewsets.ViewSet):
    authentication_classes = [SessionMemberAuthentication]

    def get_permissions(self):
        permission = IsSignedInMember if self.action == 'list' else IsManagerOrAbove
        return [permission()]

    def _get(self):
        setting, _ = WorkspaceSetting.objects.get_or_create(
            pk=1,
            defaults={'workspace_name': 'MPVUT'},
        )
        return setting

    def list(self, request):
        return Response(WorkspaceSettingSerializer(self._get()).data)

    def update(self, request, pk=None):
        setting = self._get()
        if (
            not has_min_role(request.user, 'Super Admin')
            and 'workspaceName' in request.data
            and str(request.data.get('workspaceName') or '').strip() != setting.workspace_name
        ):
            return Response(
                {'detail': 'Only a Super Admin can change the software brand name.'},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = WorkspaceSettingSerializer(setting, data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    partial_update = update


class PublishingJobViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = PublishingJobSerializer
    authentication_classes = [SessionMemberAuthentication]

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [IsSignedInMember()]
        return [IsAnalystOrAbove()]

    def get_queryset(self):
        queryset = PublishingJob.objects.select_related('asset', 'content').order_by('-created_at')
        user = self.request.user
        if user.role == 'Uploader':
            queryset = queryset.filter(content__created_by=user)
        elif not has_min_role(user, 'Manager'):
            queryset = queryset.filter(asset__in=user.assigned_assets.all())
        return queryset

    @action(detail=False, methods=['post'], url_path='advance-due')
    def advance_due(self, request):
        advanced_count = advance_due_jobs()
        return Response({'advanced_count': advanced_count})

    @staticmethod
    def _sync_content_status(content):
        statuses = set(content.jobs.values_list('status', flat=True))
        content.status, content.date_display = _content_state_tuple(statuses)
        content.save(update_fields=['status', 'date_display'])

    @staticmethod
    def _retries_enabled():
        setting, _ = WorkspaceSetting.objects.get_or_create(pk=1)
        return setting.retry_temporary_failures

    @action(detail=True, methods=['post'], url_path='publish-now')
    def publish_now(self, request, pk=None):
        scoped_qs = self.get_queryset()
        with transaction.atomic():
            job = scoped_qs.select_related(None).select_for_update().filter(pk=pk).first()
            if not job:
                raise Http404
            if job.status in ('Publishing', 'Published'):
                return Response(
                    {'detail': f'This job is already {job.status.lower()}.'},
                    status=status.HTTP_409_CONFLICT
                )
            if job.status == 'Scheduled' and job.platform in ('YouTube', 'Facebook') and job.remote_post_url:
                return Response(
                    {'detail': f'This {job.platform} post is already staged on platform cloud servers for scheduled release.'},
                    status=status.HTTP_409_CONFLICT
                )
            job.status = 'Ready'
            job.progress = 10
            job.scheduled_time = None
            job.last_error = None
            job.execution_logs = [*(job.execution_logs or []), 'Manual publish triggered. Publishing to platform...']
            job.save(update_fields=['status', 'progress', 'scheduled_time', 'last_error', 'execution_logs', 'updated_at'])
            self._sync_content_status(job.content)
            transaction.on_commit(lambda jid=job.pk: trigger_publishing_async([jid]))
        return Response({'status': 'publishing_started', 'job_id': job.id})

    @action(detail=True, methods=['post'])
    def retry(self, request, pk=None):
        if not self._retries_enabled():
            return Response({'detail': 'Job retries are disabled in workspace settings.'}, status=status.HTTP_400_BAD_REQUEST)
        scoped_qs = self.get_queryset()
        with transaction.atomic():
            job = scoped_qs.select_related(None).select_for_update().filter(pk=pk).first()
            if not job:
                raise Http404
            if job.status not in ('Failed', 'Ready'):
                return Response({'detail': 'Only failed or ready jobs can be retried.'}, status=status.HTTP_409_CONFLICT)
            job.status = 'Ready'
            job.progress = 10
            job.last_error = None
            job.execution_logs = [*(job.execution_logs or []), 'Retry triggered. Publishing to platform...']
            job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
            self._sync_content_status(job.content)
            transaction.on_commit(lambda jid=job.pk: trigger_publishing_async([jid]))
        return Response({'status': 'publishing_started', 'job_id': job.id})

    @action(detail=False, methods=['post'])
    def retry_all_failed(self, request):
        if not self._retries_enabled():
            return Response({'detail': 'Job retries are disabled in workspace settings.'}, status=status.HTTP_400_BAD_REQUEST)
        failed_jobs = list(self.get_queryset().filter(status='Failed').select_related(None).only(
            'pk', 'content_id', 'status', 'last_error', 'execution_logs', 'updated_at'
        ))
        count = len(failed_jobs)
        content_ids = {job.content_id for job in failed_jobs}
        if not failed_jobs:
            return Response({'status': 'no_failed_jobs', 'retried_count': 0})
        job_ids = [j.pk for j in failed_jobs]
        with transaction.atomic():
            now = timezone.now()
            for job in failed_jobs:
                job.status = 'Ready'
                job.progress = 10
                job.last_error = None
                job.execution_logs = [*(job.execution_logs or []), 'Retry all triggered. Publishing to platform...']
                job.updated_at = now
            PublishingJob.objects.bulk_update(
                failed_jobs, ['status', 'progress', 'last_error', 'execution_logs', 'updated_at'], batch_size=500
            )
            status_rows = PublishingJob.objects.filter(content_id__in=content_ids).values_list('content_id', 'status')
            statuses_by_content = {}
            for content_id, job_status in status_rows:
                statuses_by_content.setdefault(content_id, set()).add(job_status)
            content_updates = list(ContentItem.objects.filter(pk__in=content_ids).only('pk', 'status', 'date_display'))
            for content in content_updates:
                content.status, content.date_display = _content_state_tuple(
                    statuses_by_content.get(content.pk, set())
                )
            ContentItem.objects.bulk_update(content_updates, ['status', 'date_display'], batch_size=500)
            transaction.on_commit(lambda ids=job_ids: trigger_publishing_async(ids))
        return Response({'status': 'publishing_started', 'retried_count': count})


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsAnalystOrAbove])
def analytics_summary(request):
    from .analytics import build_analytics_summary
    days = _safe_int(request.query_params.get('days', '30'), 30)
    platform = request.query_params.get('platform', '').strip()
    if platform == 'All':
        platform = ''
    category = request.query_params.get('category', '').strip()
    if category == 'All':
        category = ''
    asset_id = request.query_params.get('assetId', '').strip()
    if asset_id == 'All':
        asset_id = ''
    job_status = request.query_params.get('status', '').strip()
    if job_status == 'All':
        job_status = ''
    start_date_str = request.query_params.get('startDate', '').strip()
    end_date_str = request.query_params.get('endDate', '').strip()
    payload = build_analytics_summary(
        user=request.user,
        days=days,
        platform=platform,
        category=category,
        asset_id=asset_id,
        start_date_str=start_date_str,
        end_date_str=end_date_str,
        job_status=job_status,
    )
    return Response(payload)


@api_view(['POST'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsAnalystOrAbove])
def analytics_sync(request):
    from .analytics import sync_all_analytics
    payload = sync_all_analytics(user=request.user)
    return Response(payload)


@api_view(['GET'])
@authentication_classes([SessionMemberAuthentication])
@permission_classes([IsSignedInMember])
def overview_summary(request):
    from .overview import build_overview_summary

    days = _safe_int(request.query_params.get('days', '30'), 30)
    start_date_str = request.query_params.get('startDate', '').strip()
    end_date_str = request.query_params.get('endDate', '').strip()

    team_days = _safe_int(request.query_params.get('teamDays'), days)
    team_start = request.query_params.get('teamStartDate', start_date_str).strip()
    team_end = request.query_params.get('teamEndDate', end_date_str).strip()

    history_days = _safe_int(request.query_params.get('historyDays'), days)
    history_start = request.query_params.get('historyStartDate', start_date_str).strip()
    history_end = request.query_params.get('historyEndDate', end_date_str).strip()

    self_days = _safe_int(request.query_params.get('selfDays'), 7)
    self_start = request.query_params.get('selfStartDate', '').strip()
    self_end = request.query_params.get('selfEndDate', '').strip()

    return Response(
        build_overview_summary(
            request.user,
            days=days,
            start_date_str=start_date_str,
            end_date_str=end_date_str,
            team_days=team_days,
            team_start_str=team_start,
            team_end_str=team_end,
            history_days=history_days,
            history_start_str=history_start,
            history_end_str=history_end,
            self_days=self_days,
            self_start_str=self_start,
            self_end_str=self_end,
        )
    )
