import datetime
import http.client
import json
import logging
import mimetypes
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from concurrent.futures import Future
from django.conf import settings
from django.core.files.storage import default_storage
from django.db import close_old_connections, connection, transaction
from django.utils import timezone
from .crypto import encrypt_text, load_encrypted_json
from .models import ContentItem, PlatformApiConfig, PublishingJob
from .oauth import instagram_graph_base, refresh_instagram_token, refresh_tiktok_token
from .time_sync import effective_utc_now

logger = logging.getLogger('publisher_api.publisher')

UPLOAD_STREAM_CHUNK_SIZE = 1024 * 1024
FB_RESUMABLE_THRESHOLD_BYTES = 25 * 1024 * 1024
FB_RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024
TIKTOK_SINGLE_CHUNK_MAX_BYTES = 64 * 1024 * 1024
TIKTOK_MULTI_CHUNK_BYTES = 16 * 1024 * 1024


def _get_runtime_tmp_dir():
    tmp_dir = os.path.join(settings.SUPPORT_ROOT, 'Runtime', 'tmp')
    os.makedirs(tmp_dir, exist_ok=True)
    return tmp_dir


def _build_temp_multipart_file(
    fields, file_field_name, video_file, boundary, chunk_size=UPLOAD_STREAM_CHUNK_SIZE, additional_files=None
):
    tmp_file = tempfile.NamedTemporaryFile(
        dir=_get_runtime_tmp_dir(),
        prefix='smpmt_mp_',
        suffix='.bin',
        delete=False,
    )
    tmp_path = tmp_file.name
    try:
        for name, val in fields:
            part = f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{val}\r\n'.encode('utf-8')
            tmp_file.write(part)

        file_parts = [(file_field_name, video_file), *(additional_files or [])]
        for part_name, part_file in file_parts:
            raw_filename = os.path.basename(part_file.name or '')
            filename = raw_filename.replace('"', '').replace('\r', '').replace('\n', '').strip() or 'upload.bin'
            mime_type = mimetypes.guess_type(part_file.name)[0] or 'application/octet-stream'
            file_header = (
                f'--{boundary}\r\nContent-Disposition: form-data; name="{part_name}"; '
                f'filename="{filename}"\r\nContent-Type: {mime_type}\r\n\r\n'
            ).encode('utf-8')
            tmp_file.write(file_header)

            with part_file.open('rb') as source:
                while True:
                    chunk = source.read(chunk_size)
                    if not chunk:
                        break
                    tmp_file.write(chunk)
            tmp_file.write(b'\r\n')

        footer = f'--{boundary}--\r\n'.encode('utf-8')
        tmp_file.write(footer)
        tmp_file.flush()
    except Exception:
        tmp_file.close()
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise
    else:
        tmp_file.close()

    return tmp_path, os.path.getsize(tmp_path)


def refresh_youtube_token(asset):
    credentials = load_encrypted_json(asset.encrypted_credentials)

    refresh_token = credentials.get('refreshToken')
    access_token = credentials.get('accessToken')

    if not refresh_token:
        return access_token

    config = PlatformApiConfig.objects.filter(platform='YouTube').first()
    if not config or not config.client_id:
        return access_token

    try:
        secrets = load_encrypted_json(config.encrypted_secrets)
        client_secret = secrets.get('clientSecret', '')
        if not client_secret:
            return access_token

        data = urllib.parse.urlencode({
            'client_id': config.client_id,
            'client_secret': client_secret,
            'refresh_token': refresh_token,
            'grant_type': 'refresh_token',
        }).encode('utf-8')

        req = urllib.request.Request(
            'https://oauth2.googleapis.com/token',
            data=data,
            headers={'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json'},
            method='POST'
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            token_payload = json.loads(resp.read().decode('utf-8'))

        new_access = token_payload.get('access_token')
        if new_access:
            credentials['accessToken'] = new_access
            asset.encrypted_credentials = encrypt_text(json.dumps(credentials))
            asset.save(update_fields=['encrypted_credentials'])
            return new_access
    except Exception as exc:
        logger.warning(f"Could not refresh YouTube token for asset {asset.pk}: {exc}")

    return access_token


def _find_video_file(job):
    if job.video_variant and job.video_variant.file:
        return job.video_variant.file
    content = job.content
    if job.platform == 'YouTube' and content.youtube_video:
        return content.youtube_video
    if content.vertical_video:
        return content.vertical_video
    if content.youtube_video:
        return content.youtube_video
    return None


def _find_thumbnail_file(job):
    if job.thumbnail_variant and job.thumbnail_variant.file:
        return job.thumbnail_variant.file
    content = job.content
    if job.platform == 'YouTube':
        return content.youtube_thumb or None
    if content.vertical_thumb:
        return content.vertical_thumb
    return None


DUMMY_CAPTIONS = {
    'আজকের গুরুত্বপূর্ণ আপডেটটি বিস্তারিত দেখুন। #News #Bangladesh #Update',
    'আজকের বিশেষ খবরের বিস্তারিত প্রতিবেদন। সবার আগে সর্বশেষ খবর পেতে চ্যানেলটি সাবস্ক্রাইব করে রাখুন।',
}


def _resolve_caption(job):
    content = job.content
    cap = (job.caption or '').strip()
    if not cap or cap in DUMMY_CAPTIONS:
        captions_map = content.asset_captions or {}
        if isinstance(captions_map, dict):
            asset_cap = captions_map.get(str(job.asset_id))
            if isinstance(asset_cap, str) and asset_cap.strip() and asset_cap.strip() not in DUMMY_CAPTIONS:
                cap = asset_cap.strip()
    if not cap or cap in DUMMY_CAPTIONS:
        if cap in DUMMY_CAPTIONS:
            cap = ''
        cap = cap or (content.source_info or content.title or '').strip()
    return cap


def _resolve_first_comment(content, asset):
    asset_key = str(asset.id)
    platform = (getattr(asset, 'platform', '') or '').lower()

    if platform == 'youtube':
        if content.yt_metadata and isinstance(content.yt_metadata, dict):
            yt_for_asset = content.yt_metadata.get(asset_key)
            if not isinstance(yt_for_asset, dict):
                yt_for_asset = content.yt_metadata
            if isinstance(yt_for_asset, dict):
                raw_yt = yt_for_asset.get('firstComment') or yt_for_asset.get('first_comment')
                if isinstance(raw_yt, str) and raw_yt.strip():
                    return raw_yt.strip()
    else:
        if content.asset_first_comments and isinstance(content.asset_first_comments, dict):
            raw_comment = content.asset_first_comments.get(asset_key)
            if isinstance(raw_comment, str) and raw_comment.strip():
                return raw_comment.strip()

    return ''


def _extract_youtube_video_id(remote_post_url):
    if not remote_post_url:
        return ''
    parsed = urllib.parse.urlparse(remote_post_url)
    qs = urllib.parse.parse_qs(parsed.query)
    if 'v' in qs and qs['v']:
        return qs['v'][0]
    path_parts = [p for p in parsed.path.split('/') if p]
    return path_parts[-1] if path_parts else ''


def _post_youtube_first_comment(video_id, first_comment, access_token):
    comment_payload = json.dumps({
        'snippet': {
            'videoId': video_id,
            'topLevelComment': {
                'snippet': {
                    'textOriginal': first_comment
                }
            }
        }
    }).encode('utf-8')
    comment_req = urllib.request.Request(
        'https://www.googleapis.com/youtube/v3/commentThreads?part=snippet',
        data=comment_payload,
        headers={
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json'
        },
        method='POST'
    )
    try:
        with urllib.request.urlopen(comment_req, timeout=20) as c_resp:
            c_data = json.loads(c_resp.read().decode('utf-8'))
            return c_data.get('id')
    except urllib.error.HTTPError as err:
        err_body = err.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"HTTP {err.code}: {err_body}") from err


def publish_youtube(job):
    asset = job.asset
    access_token = refresh_youtube_token(asset)
    if not access_token:
        raise ValueError("YouTube access token missing. Please re-authorize the YouTube destination.")

    video_file = _find_video_file(job)
    if not video_file:
        raise ValueError("No video file attached to this content item.")

    content = job.content
    all_yt = content.yt_metadata or {}
    yt_meta = {}
    if isinstance(all_yt, dict):
        asset_key = str(asset.id)
        if asset_key in all_yt and isinstance(all_yt[asset_key], dict):
            yt_meta = all_yt[asset_key]
        elif 'title' in all_yt or 'tags' in all_yt or 'desc' in all_yt or 'description' in all_yt:
            yt_meta = all_yt
        else:
            for v in all_yt.values():
                if isinstance(v, dict):
                    yt_meta = v
                    break

    title = (yt_meta.get('title') or content.title or 'Untitled Video').strip()[:100]
    description = (yt_meta.get('desc') or yt_meta.get('description') or job.caption or content.source_info or title).strip()[:5000]

    raw_tags = yt_meta.get('tags') or []
    if isinstance(raw_tags, str):
        raw_list = [t.strip() for t in raw_tags.replace('\n', ',').split(',') if t.strip()]
    elif isinstance(raw_tags, (list, tuple)):
        raw_list = [str(t).strip() for t in raw_tags if str(t).strip()]
    else:
        raw_list = []

    tags = []
    total_tags_chars = 0
    for t in raw_list:
        clean_t = t.strip()
        if not clean_t:
            continue
        if total_tags_chars + len(clean_t) + 1 > 490:
            break
        tags.append(clean_t)
        total_tags_chars += len(clean_t) + 1

    privacy = yt_meta.get('privacyStatus') or 'public'
    if privacy not in ('public', 'unlisted', 'private'):
        privacy = 'public'
    category_id = str(yt_meta.get('categoryId') or '22')

    now = timezone.now()
    is_future_schedule = bool(job.scheduled_time and job.scheduled_time > now)
    publish_at_iso = None
    if is_future_schedule:
        privacy = 'private'
        publish_at_iso = job.scheduled_time.astimezone(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

    file_size = video_file.size
    mime_type = mimetypes.guess_type(video_file.name)[0] or 'video/mp4'

    job.status = 'Publishing'
    job.progress = 15
    if is_future_schedule:
        job.execution_logs.append(
            f"Starting YouTube cloud-scheduled upload: '{title}' (publishAt={publish_at_iso}, "
            f"privacyStatus='private', {file_size} bytes, {len(tags)} tags: {tags})"
        )
    else:
        job.execution_logs.append(f"Starting YouTube upload: '{title}' ({privacy}, {file_size} bytes, {len(tags)} tags: {tags})")
    job.save(update_fields=['status', 'progress', 'execution_logs', 'updated_at'])

    init_url = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status'
    status_payload = {
        'privacyStatus': privacy,
        'selfDeclaredMadeForKids': False,
    }
    if is_future_schedule and publish_at_iso:
        status_payload['publishAt'] = publish_at_iso

    init_body = json.dumps({
        'snippet': {
            'title': title,
            'description': description,
            'tags': tags,
            'categoryId': category_id,
        },
        'status': status_payload,
    }).encode('utf-8')

    init_req = urllib.request.Request(
        init_url,
        data=init_body,
        headers={
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': mime_type,
            'X-Upload-Content-Length': str(file_size),
        },
        method='POST'
    )

    try:
        with urllib.request.urlopen(init_req, timeout=30) as init_resp:
            upload_url = init_resp.headers.get('Location')
    except urllib.error.HTTPError as err:
        err_body = err.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"YouTube upload initialization failed ({err.code}): {err_body}")

    if not upload_url:
        raise RuntimeError("YouTube did not return a resumable upload location URL.")

    job.progress = 30
    job.execution_logs.append("Uploading video stream to YouTube...")
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    with video_file.open('rb') as vf:
        put_req = urllib.request.Request(
            upload_url,
            data=vf,
            headers={
                'Content-Type': mime_type,
                'Content-Length': str(file_size),
            },
            method='PUT'
        )

        try:
            with urllib.request.urlopen(put_req, timeout=600) as upload_resp:
                resp_data = json.loads(upload_resp.read().decode('utf-8'))
        except urllib.error.HTTPError as err:
            err_body = err.read().decode('utf-8', errors='replace')
            raise RuntimeError(f"YouTube upload failed ({err.code}): {err_body}")

    video_id = resp_data.get('id')
    if not video_id:
        raise RuntimeError(f"YouTube upload completed but video ID was not returned: {resp_data}")

    job.progress = 85
    job.execution_logs.append(f"Video uploaded successfully. YouTube ID: {video_id}")
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    thumb_file = _find_thumbnail_file(job)
    if thumb_file:
        try:
            job.execution_logs.append("Setting custom thumbnail...")
            thumb_mime = mimetypes.guess_type(thumb_file.name)[0] or 'image/jpeg'
            with thumb_file.open('rb') as tf:
                thumb_data = tf.read()
            thumb_url = f'https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId={video_id}'
            thumb_req = urllib.request.Request(
                thumb_url,
                data=thumb_data,
                headers={
                    'Authorization': f'Bearer {access_token}',
                    'Content-Type': thumb_mime,
                },
                method='POST'
            )
            with urllib.request.urlopen(thumb_req, timeout=30):
                job.execution_logs.append("Thumbnail uploaded successfully.")
        except Exception as thumb_err:
            job.execution_logs.append(f"Notice: Thumbnail upload skipped/failed: {thumb_err}")

    first_comment = _resolve_first_comment(content, asset)
    if first_comment:
        if is_future_schedule:
            job.execution_logs.append(
                "First comment queued for automatic posting at scheduled release time "
                "(YouTube blocks comments while a scheduled video is private)."
            )
        else:
            try:
                job.execution_logs.append("Posting first comment to YouTube...")
                comment_id = _post_youtube_first_comment(video_id, first_comment, access_token)
                job.execution_logs.append(f"First comment posted! Comment ID: {comment_id}")
            except Exception as c_err:
                job.execution_logs.append(f"Notice: First comment skipped/failed: {c_err}")

    watch_url = f"https://www.youtube.com/watch?v={video_id}"
    if is_future_schedule:
        job.status = 'Scheduled'
        job.progress = 100
        job.remote_post_url = watch_url
        job.last_error = None
        job.execution_logs.append(
            f"Cloud scheduling complete! Video uploaded to YouTube servers (publishAt: {publish_at_iso}). "
            f"YouTube will publish it automatically even if your PC is offline: {watch_url}"
        )
    else:
        job.status = 'Published'
        job.progress = 100
        job.remote_post_url = watch_url
        job.last_error = None
        job.execution_logs.append(f"Publishing complete! Live at: {watch_url}")
    job.save(update_fields=['status', 'progress', 'remote_post_url', 'last_error', 'execution_logs', 'updated_at'])


def _post_facebook_multipart_bytes(url, fields, file_tuple=None, timeout=120):
    boundary = f'----SMPMTFBChunk{int(time.time() * 1000)}'
    parts = []
    for name, val in fields:
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{val}\r\n'.encode('utf-8')
        )
    if file_tuple:
        part_name, filename, mime_type, payload = file_tuple
        safe_name = filename.replace('"', '').replace('\r', '').replace('\n', '').strip() or 'upload.bin'
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="{part_name}"; '
            f'filename="{safe_name}"\r\nContent-Type: {mime_type}\r\n\r\n'.encode('utf-8')
        )
        parts.append(payload)
        parts.append(b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode('utf-8'))
    body = b''.join(parts)
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            'Content-Type': f'multipart/form-data; boundary={boundary}',
            'Content-Length': str(len(body)),
        },
        method='POST',
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        err_body = err.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"Facebook upload failed ({err.code}): {err_body}") from err


def _publish_facebook_resumable(
    job,
    page_id,
    page_token,
    video_file,
    title,
    description,
    thumbnail_file=None,
    is_future_schedule=False,
    scheduled_ts=None,
):
    upload_url = f"https://graph-video.facebook.com/v26.0/{page_id}/videos"
    with video_file.open('rb') as source:
        source.seek(0, os.SEEK_END)
        file_size = source.tell()
        source.seek(0)

    if file_size <= 0:
        raise ValueError("Facebook video file is empty.")

    job.execution_logs.append(
        f"Using chunked Facebook resumable upload ({round(file_size / (1024 * 1024), 1)} MB)..."
    )
    job.save(update_fields=['execution_logs', 'updated_at'])

    start_resp = _post_facebook_multipart_bytes(
        upload_url,
        [
            ('access_token', page_token),
            ('upload_phase', 'start'),
            ('file_size', str(file_size)),
        ],
        timeout=60,
    )
    session_id = start_resp.get('upload_session_id')
    video_id = start_resp.get('video_id')
    if not session_id or not video_id:
        raise RuntimeError(f"Facebook resumable upload start failed: {start_resp}")

    start_offset = int(start_resp.get('start_offset', 0))
    end_offset = int(start_resp.get('end_offset', file_size))
    raw_filename = os.path.basename(video_file.name or '') or 'video.mp4'
    mime_type = mimetypes.guess_type(video_file.name)[0] or 'video/mp4'

    with video_file.open('rb') as source:
        while start_offset < file_size:
            target_end = min(
                file_size,
                end_offset if end_offset > start_offset else start_offset + FB_RESUMABLE_CHUNK_BYTES,
                start_offset + FB_RESUMABLE_CHUNK_BYTES,
            )
            chunk_len = max(1, target_end - start_offset)
            source.seek(start_offset)
            chunk_bytes = source.read(chunk_len)
            if not chunk_bytes:
                break

            transfer_resp = None
            last_exc = None
            for attempt_idx in range(3):
                try:
                    transfer_resp = _post_facebook_multipart_bytes(
                        upload_url,
                        [
                            ('access_token', page_token),
                            ('upload_phase', 'transfer'),
                            ('upload_session_id', str(session_id)),
                            ('start_offset', str(start_offset)),
                        ],
                        file_tuple=('video_file_chunk', raw_filename, mime_type, chunk_bytes),
                        timeout=180,
                    )
                    break
                except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as exc:
                    last_exc = exc
                    if attempt_idx < 2:
                        time.sleep(attempt_idx + 1)
            if transfer_resp is None:
                raise last_exc

            next_start = int(transfer_resp.get('start_offset', target_end))
            next_end = int(transfer_resp.get('end_offset', file_size))
            if next_start <= start_offset:
                next_start = start_offset + len(chunk_bytes)
            start_offset = next_start
            end_offset = next_end
            pct = min(90, 20 + int((start_offset / file_size) * 70))
            if pct > job.progress:
                job.progress = pct
                job.save(update_fields=['progress', 'updated_at'])

    finish_fields = [
        ('access_token', page_token),
        ('upload_phase', 'finish'),
        ('upload_session_id', str(session_id)),
        ('title', title),
        ('description', description),
    ]
    if is_future_schedule and scheduled_ts:
        finish_fields.extend([
            ('published', 'false'),
            ('unpublished_content_type', 'SCHEDULED'),
            ('scheduled_publish_time', scheduled_ts),
        ])

    thumb_tuple = None
    if thumbnail_file:
        thumb_name = os.path.basename(thumbnail_file.name or '') or 'thumb.jpg'
        thumb_mime = mimetypes.guess_type(thumbnail_file.name)[0] or 'image/jpeg'
        with thumbnail_file.open('rb') as tf:
            thumb_tuple = ('thumb', thumb_name, thumb_mime, tf.read())

    finish_resp = _post_facebook_multipart_bytes(
        upload_url,
        finish_fields,
        file_tuple=thumb_tuple,
        timeout=120,
    )
    if not finish_resp.get('success') and not finish_resp.get('id'):
        raise RuntimeError(f"Facebook resumable upload finish failed: {finish_resp}")
    return str(finish_resp.get('id') or video_id)


def publish_facebook(job):
    asset = job.asset
    credentials = load_encrypted_json(asset.encrypted_credentials)

    page_token = credentials.get('token')
    page_id = credentials.get('pageId') or (asset.handle or '').lstrip('@')

    if not page_token or not page_id:
        raise ValueError("Facebook page credentials missing. Please re-authorize the Facebook page.")

    video_file = _find_video_file(job)
    if not video_file:
        raise ValueError("No video file attached to this content item.")

    content = job.content
    title = (content.title or '').strip()[:100]
    description = _resolve_caption(job)

    now = timezone.now()
    is_future_schedule = bool(job.scheduled_time and job.scheduled_time > now)
    scheduled_ts = None
    if is_future_schedule:
        if job.scheduled_time > now + datetime.timedelta(days=75):
            raise ValueError("Facebook does not allow scheduling more than 75 days in the future.")
        scheduled_ts = str(int(job.scheduled_time.timestamp()))

    job.status = 'Publishing'
    job.progress = 20
    if is_future_schedule:
        job.execution_logs.append(
            f"Starting Facebook cloud-scheduled upload to {asset.name} "
            f"(scheduled_publish_time={scheduled_ts} / {job.scheduled_time.isoformat()})..."
        )
    else:
        job.execution_logs.append(f"Starting Facebook Page upload to {asset.name}...")
    job.save(update_fields=['status', 'progress', 'execution_logs', 'updated_at'])

    thumbnail_file = _find_thumbnail_file(job)
    video_size = getattr(video_file, 'size', 0) or 0
    resp_data = None
    try:
        if video_size >= FB_RESUMABLE_THRESHOLD_BYTES:
            fb_video_id = _publish_facebook_resumable(
                job=job,
                page_id=page_id,
                page_token=page_token,
                video_file=video_file,
                title=title,
                description=description,
                thumbnail_file=thumbnail_file,
                is_future_schedule=is_future_schedule,
                scheduled_ts=scheduled_ts,
            )
        else:
            fb_url = f"https://graph.facebook.com/v26.0/{page_id}/videos"
            boundary = '----SMPMTBoundary' + str(int(timezone.now().timestamp()))
            fields = [
                ('access_token', page_token),
                ('title', title),
                ('description', description),
            ]
            if is_future_schedule and scheduled_ts:
                fields.extend([
                    ('published', 'false'),
                    ('unpublished_content_type', 'SCHEDULED'),
                    ('scheduled_publish_time', scheduled_ts),
                ])

            tmp_multipart_path = None
            try:
                tmp_multipart_path, total_size = _build_temp_multipart_file(
                    fields=fields,
                    file_field_name='source',
                    video_file=video_file,
                    boundary=boundary,
                    additional_files=[('thumb', thumbnail_file)] if thumbnail_file else None,
                )
                with open(tmp_multipart_path, 'rb') as mp_stream:
                    req = urllib.request.Request(
                        fb_url,
                        data=mp_stream,
                        headers={
                            'Content-Type': f'multipart/form-data; boundary={boundary}',
                            'Content-Length': str(total_size),
                        },
                        method='POST'
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=300) as resp:
                            resp_data = json.loads(resp.read().decode('utf-8'))
                    except urllib.error.HTTPError as err:
                        err_body = err.read().decode('utf-8', errors='replace')
                        raise RuntimeError(f"Facebook upload failed ({err.code}): {err_body}")
                    except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as conn_err:
                        logger.warning(f"Facebook direct upload aborted for job {job.pk}, switching to chunked resumable upload: {conn_err}")
                        job.execution_logs.append(f"Direct Facebook upload interrupted ({conn_err}); retrying with chunked resumable upload...")
                        job.save(update_fields=['execution_logs', 'updated_at'])
                        fb_video_id = _publish_facebook_resumable(
                            job=job,
                            page_id=page_id,
                            page_token=page_token,
                            video_file=video_file,
                            title=title,
                            description=description,
                            thumbnail_file=thumbnail_file,
                            is_future_schedule=is_future_schedule,
                            scheduled_ts=scheduled_ts,
                        )
            finally:
                if tmp_multipart_path and os.path.exists(tmp_multipart_path):
                    try:
                        os.remove(tmp_multipart_path)
                    except OSError as rm_err:
                        logger.warning(f"Failed to remove temporary Facebook multipart file {tmp_multipart_path}: {rm_err}")

            if resp_data is not None:
                fb_video_id = resp_data.get('id')
                if not fb_video_id:
                    raise RuntimeError(f"Facebook did not return a video ID: {resp_data}")
    except Exception as fb_err:
        if (
            is_future_schedule
            and 'scheduled publish time is invalid' in str(fb_err).lower()
            and job.scheduled_time
            and job.scheduled_time > effective_utc_now()
        ):
            job.status = 'Scheduled'
            job.progress = 0
            job.last_error = None
            job.execution_logs.append(
                "Facebook rejected cloud scheduled_publish_time (lead time fell under 10m after upload); "
                "keeping in local queue for auto-publish at release time."
            )
            job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
            return
        raise

    first_comment = _resolve_first_comment(content, asset)
    if first_comment:
        try:
            job.execution_logs.append("Posting first comment to Facebook video...")
            comment_url = f"https://graph.facebook.com/v26.0/{fb_video_id}/comments"
            comment_data = urllib.parse.urlencode({
                'access_token': page_token,
                'message': first_comment
            }).encode('utf-8')
            c_req = urllib.request.Request(comment_url, data=comment_data, method='POST')
            with urllib.request.urlopen(c_req, timeout=20) as c_resp:
                c_json = json.loads(c_resp.read().decode('utf-8'))
                job.execution_logs.append(f"First comment posted to Facebook! Comment ID: {c_json.get('id')}")
        except Exception as c_err:
            if is_future_schedule:
                job.execution_logs.append(f"Notice: Facebook first comment skipped while scheduled/unpublished: {c_err}")
            else:
                job.execution_logs.append(f"Notice: Facebook first comment failed: {c_err}")

    fb_post_url = f"https://www.facebook.com/{fb_video_id}"
    if is_future_schedule:
        job.status = 'Scheduled'
        job.progress = 100
        job.remote_post_url = fb_post_url
        job.last_error = None
        job.execution_logs.append(
            f"Cloud scheduling complete! Video uploaded to Facebook servers (scheduled_publish_time: {scheduled_ts}). "
            f"Facebook will publish it automatically even if your PC is offline: {fb_post_url}"
        )
    else:
        job.status = 'Published'
        job.progress = 100
        job.remote_post_url = fb_post_url
        job.last_error = None
        job.execution_logs.append(f"Successfully published to Facebook! Live at: {fb_post_url}")
    job.save(update_fields=['status', 'progress', 'remote_post_url', 'last_error', 'execution_logs', 'updated_at'])


def publish_tiktok(job):
    asset = job.asset
    access_token = refresh_tiktok_token(asset)
    if not access_token:
        raise ValueError("TikTok credentials missing. Please re-authorize the TikTok account.")

    video_file = _find_video_file(job)
    if not video_file:
        raise ValueError("No video file attached to this content item.")

    video_size = video_file.size
    content = job.content
    title = (_resolve_caption(job) or content.title or '').strip()[:150] or "Published via MPVUT"

    job.status = 'Publishing'
    job.progress = 10
    job.execution_logs.append(f"Initializing TikTok Direct Post upload for {asset.name} ({video_size} bytes)...")
    job.save(update_fields=['status', 'progress', 'execution_logs', 'updated_at'])

    if video_size <= TIKTOK_SINGLE_CHUNK_MAX_BYTES:
        chunk_size = video_size
        total_chunk_count = 1
    else:
        chunk_size = TIKTOK_MULTI_CHUNK_BYTES
        total_chunk_count = max(1, video_size // chunk_size)

    init_url = 'https://open.tiktokapis.com/v2/post/publish/video/init/'
    init_body = json.dumps({
        'post_info': {
            'title': title,
            'privacy_level': 'SELF_ONLY',
            'disable_duet': False,
            'disable_comment': False,
            'disable_stitch': False,
            'video_cover_timestamp_ms': 1000,
        },
        'source_info': {
            'source': 'FILE_UPLOAD',
            'video_size': video_size,
            'chunk_size': chunk_size,
            'total_chunk_count': total_chunk_count,
        }
    }).encode('utf-8')

    req = urllib.request.Request(
        init_url,
        data=init_body,
        headers={
            'Authorization': f'Bearer {access_token}',
            'Content-Type': 'application/json; charset=UTF-8',
        },
        method='POST'
    )
    init_data = None
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            init_data = json.loads(resp.read().decode('utf-8'))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode('utf-8', errors='ignore')
        hint = ''
        if 'unaudited_client_can_only_post_to_private_accounts' in raw:
            hint = ' Hint: TikTok sandbox requires the target account (@aredi) to be set to Private in TikTok account settings.'
        raise RuntimeError(f"TikTok upload initialization failed ({exc.code}): {raw}{hint}")

    data_block = init_data.get('data', {}) if isinstance(init_data, dict) else {}
    publish_id = data_block.get('publish_id')
    upload_url = data_block.get('upload_url')
    if not upload_url:
        raise RuntimeError(f"TikTok did not return upload URL: {init_data}")

    job.progress = 40
    if total_chunk_count == 1:
        job.execution_logs.append(f"Uploading video binary chunk to TikTok CDN (Publish ID: {publish_id})...")
    else:
        job.execution_logs.append(
            f"Uploading video in {total_chunk_count} chunks to TikTok CDN (Publish ID: {publish_id})..."
        )
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    with video_file.open('rb') as vf:
        if total_chunk_count == 1:
            put_req = urllib.request.Request(
                upload_url,
                data=vf,
                headers={
                    'Content-Type': 'video/mp4',
                    'Content-Range': f'bytes 0-{video_size - 1}/{video_size}',
                    'Content-Length': str(video_size),
                },
                method='PUT'
            )
            try:
                with urllib.request.urlopen(put_req, timeout=600):
                    pass
            except urllib.error.HTTPError as exc:
                raw = exc.read().decode('utf-8', errors='ignore')
                raise RuntimeError(f"TikTok CDN upload failed ({exc.code}): {raw}")
        else:
            for chunk_idx in range(total_chunk_count):
                start = chunk_idx * chunk_size
                end = (video_size - 1) if chunk_idx == total_chunk_count - 1 else (start + chunk_size - 1)
                part_len = end - start + 1
                vf.seek(start)
                chunk_bytes = vf.read(part_len)
                last_exc = None
                uploaded = False
                for attempt_idx in range(3):
                    put_req = urllib.request.Request(
                        upload_url,
                        data=chunk_bytes,
                        headers={
                            'Content-Type': 'video/mp4',
                            'Content-Range': f'bytes {start}-{end}/{video_size}',
                            'Content-Length': str(part_len),
                        },
                        method='PUT',
                    )
                    try:
                        with urllib.request.urlopen(put_req, timeout=300):
                            uploaded = True
                            break
                    except urllib.error.HTTPError as exc:
                        raw = exc.read().decode('utf-8', errors='ignore')
                        raise RuntimeError(
                            f"TikTok CDN chunk {chunk_idx + 1}/{total_chunk_count} failed ({exc.code}): {raw}"
                        )
                    except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as exc:
                        last_exc = exc
                        if attempt_idx < 2:
                            time.sleep(attempt_idx + 1)
                if not uploaded:
                    raise last_exc
                pct = min(78, 40 + int(((chunk_idx + 1) / total_chunk_count) * 38))
                if pct > job.progress:
                    job.progress = pct
                    job.save(update_fields=['progress', 'updated_at'])

    job.progress = 80
    job.execution_logs.append("Binary upload complete. Polling TikTok publishing status...")
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    status_url = 'https://open.tiktokapis.com/v2/post/publish/status/fetch/'
    status_body = json.dumps({'publish_id': publish_id}).encode('utf-8')
    cur_status = 'PENDING'
    for attempt_idx in range(20):
        time.sleep(4)
        try:
            s_req = urllib.request.Request(
                status_url,
                data=status_body,
                headers={
                    'Authorization': f'Bearer {access_token}',
                    'Content-Type': 'application/json; charset=UTF-8',
                },
                method='POST'
            )
            with urllib.request.urlopen(s_req, timeout=15) as s_resp:
                s_data = json.loads(s_resp.read().decode('utf-8'))
                cur_status = s_data.get('data', {}).get('status', 'UNKNOWN')
                job.execution_logs.append(f"TikTok status check ({attempt_idx + 1}/20): {cur_status}")
                job.save(update_fields=['execution_logs', 'updated_at'])
                if cur_status == 'PUBLISH_COMPLETE':
                    break
                elif cur_status == 'FAILED':
                    reason = s_data.get('data', {}).get('fail_reason', 'Unknown reason')
                    raise RuntimeError(f"TikTok processing failed: {reason}")
        except urllib.error.HTTPError as h_err:
            raw_err = h_err.read().decode('utf-8', errors='ignore')
            job.execution_logs.append(f"Status check notice ({h_err.code}): {raw_err}")
            job.save(update_fields=['execution_logs', 'updated_at'])
        except (urllib.error.URLError, TimeoutError) as net_err:
            job.execution_logs.append(f"Status check network notice: {net_err}")
            job.save(update_fields=['execution_logs', 'updated_at'])

    if cur_status != 'PUBLISH_COMPLETE':
        logger.warning(f"TikTok job {job.id} polling ended with status '{cur_status}' (Publish ID: {publish_id})")

    first_comment = _resolve_first_comment(content, asset)
    if first_comment:
        job.execution_logs.append(
            f"Note: First comment configured as '{first_comment}'. "
            f"TikTok API does not support programmatic comments — please post it manually on the video."
        )

    tiktok_handle = (asset.handle or '').lstrip('@')
    remote_url = f"https://www.tiktok.com/@{tiktok_handle}"
    job.status = 'Published'
    job.progress = 100
    job.remote_post_url = remote_url
    job.last_error = None
    job.execution_logs.append(f"Successfully published to TikTok! Profile: {remote_url} (Publish ID: {publish_id})")
    job.save(update_fields=['status', 'progress', 'remote_post_url', 'last_error', 'execution_logs', 'updated_at'])


def _transcode_for_instagram(source_path, job):
    ffmpeg = shutil.which('ffmpeg')
    if ffmpeg:
        try:
            probe = subprocess.run(
                [ffmpeg, '-hide_banner', '-encoders'], capture_output=True, timeout=15, check=False
            )
            if probe.returncode or b'libx264' not in (probe.stdout or b''):
                ffmpeg = None
        except (OSError, subprocess.SubprocessError):
            ffmpeg = None
    if not ffmpeg:
        runtime_dir = os.path.normpath(os.path.join(settings.SUPPORT_ROOT, 'Bin', 'ffmpeg-runtime'))
        if os.path.isdir(runtime_dir) and not os.path.islink(runtime_dir):
            env = os.environ.copy()
            env.pop('IMAGEIO_FFMPEG_EXE', None)
            env['PYTHONPATH'] = runtime_dir + os.pathsep + env.get('PYTHONPATH', '')
            try:
                result = subprocess.run(
                    [sys.executable, '-c', 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],
                    cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                    env=env,
                    capture_output=True,
                    timeout=30,
                    check=False,
                )
                candidate = result.stdout.decode('utf-8', errors='replace').strip()
                if result.returncode == 0 and os.path.isfile(candidate) and os.path.commonpath(
                    [os.path.realpath(candidate), os.path.realpath(runtime_dir)]
                ) == os.path.realpath(runtime_dir):
                    ffmpeg = candidate
            except (OSError, ValueError, subprocess.SubprocessError):
                ffmpeg = None
    if not ffmpeg:
        return None

    tmp_dir = tempfile.mkdtemp(prefix='smpmt_ig_', dir=_get_runtime_tmp_dir())
    out_path = os.path.join(tmp_dir, 'ig_reel.mp4')

    cmd = [
        ffmpeg, '-y', '-loglevel', 'warning',
        '-threads', '0',
        '-i', source_path,
        '-vf', (
            'scale=720:1280:force_original_aspect_ratio=decrease,'
            'pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1:1,format=yuv420p,fps=30,'
            'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709'
        ),
        '-map_metadata', '-1',
        '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.0',
        '-crf', '26', '-maxrate', '900k', '-bufsize', '1800k',
        '-c:a', 'aac', '-b:a', '96k', '-ar', '48000', '-ac', '2',
        '-shortest',
        '-movflags', '+faststart',
        '-preset', 'fast',
        out_path
    ]

    job.execution_logs.append("Transcoding video to Instagram spec (H.264/AAC, faststart, all CPU threads)...")
    job.save(update_fields=['execution_logs', 'updated_at'])

    try:
        result = subprocess.run(cmd, capture_output=True, timeout=900)
        if result.returncode != 0:
            err = result.stderr.decode('utf-8', errors='replace')[-500:]
            job.execution_logs.append(f"FFmpeg transcode notice: {err}")
            job.save(update_fields=['execution_logs', 'updated_at'])
            shutil.rmtree(tmp_dir, ignore_errors=True)
            return None
        return (out_path, tmp_dir)
    except Exception as exc:
        job.execution_logs.append(f"FFmpeg unavailable: {exc}")
        job.save(update_fields=['execution_logs', 'updated_at'])
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return None


def _stage_instagram_cover(thumbnail_file, job_id):
    if not thumbnail_file:
        return None

    from PIL import Image, ImageOps

    cover_dir = os.path.join(settings.MEDIA_ROOT, 'videos', 'vertical')
    os.makedirs(cover_dir, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        dir=cover_dir, prefix=f'ig_cover_{job_id}_', suffix='.jpg', delete=False
    ) as cover_tmp:
        cover_path = cover_tmp.name

    try:
        with thumbnail_file.open('rb') as source, Image.open(source) as image:
            image = ImageOps.exif_transpose(image).convert('RGB')
            image.save(cover_path, format='JPEG', quality=92, optimize=True)
    except Exception:
        try:
            os.remove(cover_path)
        except OSError:
            pass
        raise

    relative_path = os.path.relpath(cover_path, settings.MEDIA_ROOT).replace('\\', '/')
    return cover_path, relative_path


def _ingest_instagram_container(
    ig_user_id,
    access_token,
    caption,
    job,
    use_public_url,
    media_url='',
    upload_local_path=None,
    upload_size=0,
    cover_url='',
    api_base='https://graph.facebook.com/v26.0',
):
    container_url = f"{api_base}/{ig_user_id}/media"
    if use_public_url:
        job.execution_logs.append(f"Using public HTTPS media URL for Instagram ingestion: {media_url}")
        job.save(update_fields=['execution_logs', 'updated_at'])
        container_params = {
            'access_token': access_token,
            'caption': caption,
            'media_type': 'REELS',
            'video_url': media_url,
        }
        if cover_url:
            container_params['cover_url'] = cover_url
            job.execution_logs.append('Serving the selected Instagram Reel cover over the verified public HTTPS origin.')
    else:
        job.execution_logs.append("Uploading directly via Meta rupload.facebook.com...")
        job.save(update_fields=['execution_logs', 'updated_at'])
        container_params = {
            'access_token': access_token,
            'caption': caption,
            'media_type': 'REELS',
            'upload_type': 'resumable',
        }
        if cover_url:
            container_params['cover_url'] = cover_url

    container_data = urllib.parse.urlencode(container_params).encode('utf-8')
    init_req = urllib.request.Request(container_url, data=container_data, method='POST')
    try:
        with urllib.request.urlopen(init_req, timeout=30) as init_resp:
            init_json = json.loads(init_resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        err_body = err.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"Instagram container creation failed ({err.code}): {err_body}")

    container_id = init_json.get('id')
    if not container_id:
        raise RuntimeError(f"Instagram did not return a valid container ID: {init_json}")

    upload_uri = init_json.get('uri')
    if not use_public_url:
        if not upload_uri:
            raise RuntimeError(f"Instagram did not return a resumable upload URI: {init_json}")
        job.progress = 40
        job.execution_logs.append(f"Uploading to rupload.facebook.com (Container: {container_id})...")
        job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

        with open(upload_local_path, 'rb') as vf:
            put_req = urllib.request.Request(
                upload_uri,
                data=vf,
                headers={
                    'Authorization': f'OAuth {access_token}',
                    'offset': '0',
                    'file_size': str(upload_size),
                    'Content-Type': 'application/octet-stream',
                    'Content-Length': str(upload_size),
                },
                method='POST'
            )
            try:
                with urllib.request.urlopen(put_req, timeout=900) as upload_resp:
                    upload_result = upload_resp.read().decode('utf-8', errors='ignore')
                    job.execution_logs.append(f"Binary upload complete: {upload_result[:100]}")
            except urllib.error.HTTPError as exc:
                raw = exc.read().decode('utf-8', errors='ignore')
                raise RuntimeError(f"Instagram binary upload failed ({exc.code}): {raw}")

        job.progress = 70
    else:
        job.progress = 50
        job.execution_logs.append(f"Container created (ID: {container_id}). Meta is fetching and processing the Reel...")

    job.execution_logs.append("Polling Instagram media container status...")
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    status_url = f"{api_base}/{container_id}?fields=status_code,status&access_token={access_token}"
    ready = False
    max_wait_seconds = 900
    deadline = time.monotonic() + max_wait_seconds
    attempt = 0
    while time.monotonic() < deadline:
        attempt += 1
        time.sleep(3 if attempt <= 40 else 5)
        try:
            s_req = urllib.request.Request(status_url)
            with urllib.request.urlopen(s_req, timeout=15) as s_resp:
                s_data = json.loads(s_resp.read().decode('utf-8'))
                code = s_data.get('status_code')
                status_note = s_data.get('status')
                msg = f"Instagram container status (check {attempt}): {code}"
                if status_note and status_note != code:
                    msg += f" ({status_note})"
                job.execution_logs.append(msg)
                job.save(update_fields=['execution_logs', 'updated_at'])
                if code == 'FINISHED':
                    ready = True
                    break
                elif code == 'ERROR':
                    raise RuntimeError(f"Instagram media processing error: {s_data}")
        except urllib.error.HTTPError as h_err:
            raw_err = h_err.read().decode('utf-8', errors='ignore')
            job.execution_logs.append(f"Status check notice: {raw_err}")
            job.save(update_fields=['execution_logs', 'updated_at'])
        except (urllib.error.URLError, TimeoutError) as net_err:
            job.execution_logs.append(f"Status check network notice: {net_err}")
            job.save(update_fields=['execution_logs', 'updated_at'])

    if not ready:
        raise RuntimeError("Instagram media container did not reach FINISHED status in time.")
    return container_id


def publish_instagram(job):
    asset = job.asset
    credentials = load_encrypted_json(asset.encrypted_credentials)

    access_token = refresh_instagram_token(asset) or credentials.get('accessToken')
    if access_token:
        credentials['accessToken'] = access_token
    api_base = instagram_graph_base(credentials)
    ig_user_id = credentials.get('accountId') or (asset.handle or '').lstrip('@')

    if not access_token or not ig_user_id:
        raise ValueError("Instagram credentials missing. Please re-authorize the Instagram destination.")

    video_file = _find_video_file(job)
    if not video_file:
        raise ValueError("No video file attached to this content item.")

    content = job.content
    caption = _resolve_caption(job)

    job.status = 'Publishing'
    job.progress = 10
    job.execution_logs.append(f"Starting Instagram Reel upload for {asset.name} ({video_file.size} bytes)...")
    job.save(update_fields=['status', 'progress', 'execution_logs', 'updated_at'])

    tmp_src_path = None
    tmp_cleanup = None
    staged_full = None
    staged_cover_full = None
    try:
        try:
            local_src_path = video_file.path
        except (AttributeError, NotImplementedError):
            tmp_dl = tempfile.NamedTemporaryFile(dir=_get_runtime_tmp_dir(), delete=False, suffix='.mp4')
            try:
                with video_file.open('rb') as src:
                    shutil.copyfileobj(src, tmp_dl)
            finally:
                tmp_dl.close()
            tmp_src_path = tmp_dl.name
            local_src_path = tmp_src_path

        from .tunnel import discover_public_https_origin, ensure_tunnel_url
        selected_thumbnail = _find_thumbnail_file(job)
        if selected_thumbnail:
            media_origin = ''
            job.execution_logs.append(
                "Custom Reel cover selected; trying Cloudflare Quick Tunnel first, then OpenSSH localhost.run, before any resumable fallback."
            )
            job.save(update_fields=['execution_logs', 'updated_at'])
        else:
            media_origin = discover_public_https_origin()
        if media_origin:
            job.execution_logs.append(
                f"Using this server's verified public HTTPS origin for Reel media: {media_origin}"
            )
            job.save(update_fields=['execution_logs', 'updated_at'])
        else:
            try:
                job.execution_logs.append(
                    "Trying a verified Cloudflare tunnel first, then the OpenSSH localhost.run tunnel for Instagram media and cover..."
                )
                job.save(update_fields=['execution_logs', 'updated_at'])
                media_origin = ensure_tunnel_url(local_port=1028, allow_configured=False) or ''
                if media_origin:
                    from .tunnel import get_tunnel_status
                    provider = get_tunnel_status().get('provider') or 'managed HTTPS tunnel'
                    job.execution_logs.append(f"Verified Instagram {provider} tunnel active: {media_origin}")
                    job.save(update_fields=['execution_logs', 'updated_at'])
            except Exception as t_err:
                logger.warning(f"Instagram managed tunnel startup note: {t_err}")
                media_origin = ''

        login_method = credentials.get('loginMethod', 'facebook_login')
        supports_resumable = login_method != 'instagram_login'

        if not media_origin and not supports_resumable:
            from .tunnel import get_last_tunnel_failure_reason
            tunnel_detail = get_last_tunnel_failure_reason()
            reason = (
                "No verified public HTTPS media origin is available. Instagram Login requires a public HTTPS "
                "video URL; the server origin and both managed tunnel providers were unavailable. "
                "Meta does not offer the resumable rupload fallback to Instagram Login apps, so this destination "
                "cannot continue without a verified HTTPS origin. "
                f"Tunnel details: {tunnel_detail or 'no provider details were returned.'}"
            )
            job.execution_logs.append(reason)
            job.save(update_fields=['execution_logs', 'updated_at'])
            raise RuntimeError(reason)

        cover_url = ''
        if media_origin:
            from django.core.signing import TimestampSigner
            staged_cover = _stage_instagram_cover(selected_thumbnail, job.pk)
            if staged_cover:
                staged_cover_full, cover_rel_path = staged_cover
                cover_sig = urllib.parse.quote(TimestampSigner(salt='smpmt-media').sign(cover_rel_path))
                cover_url = f"{media_origin}/media/{urllib.parse.quote(cover_rel_path)}?sig={cover_sig}"

        def _attempt_ingest(upload_local_path, upload_size, serve_rel_path):
            if not media_origin:
                from .tunnel import get_last_tunnel_failure_reason
                tunnel_detail = get_last_tunnel_failure_reason()
                job.execution_logs.append(
                    "No verified public HTTPS origin, Cloudflare tunnel, or OpenSSH tunnel is available. "
                    f"Tunnel diagnostics: {tunnel_detail or 'provider failure details unavailable.'} "
                    "Custom Reel cover cannot be fetched without a public HTTPS URL; "
                    "falling back to direct rupload.facebook.com video upload without cover."
                )
                job.save(update_fields=['execution_logs', 'updated_at'])
                return _ingest_instagram_container(
                    ig_user_id=ig_user_id,
                    access_token=access_token,
                    caption=caption,
                    job=job,
                    use_public_url=False,
                    upload_local_path=upload_local_path,
                    upload_size=upload_size,
                    cover_url='',
                    api_base=api_base,
                )

            from django.core.signing import TimestampSigner
            serve_path = serve_rel_path.replace('\\', '/').lstrip('/')
            normalized_path = urllib.parse.quote(serve_path)
            sig = urllib.parse.quote(TimestampSigner(salt='smpmt-media').sign(serve_path))
            media_url = f"{media_origin}/media/{normalized_path}?sig={sig}"

            try:
                return _ingest_instagram_container(
                    ig_user_id=ig_user_id,
                    access_token=access_token,
                    caption=caption,
                    job=job,
                    use_public_url=True,
                    media_url=media_url,
                    upload_local_path=upload_local_path,
                    upload_size=upload_size,
                    cover_url=cover_url,
                    api_base=api_base,
                )
            except RuntimeError as ingest_err:
                err_msg = str(ingest_err)
                is_media_fetch_error = (
                    '2207077' in err_msg
                    or '2207076' in err_msg
                    or '2207003' in err_msg
                    or 'did not reach finished' in err_msg.lower()
                )
                if supports_resumable and is_media_fetch_error:
                    job.execution_logs.append(
                        "Meta rejected or timed out on the tunnel-ingestion container. "
                        "Retrying video-only through direct rupload.facebook.com binary upload; "
                        "the custom cover URL is omitted because this endpoint does not support it."
                    )
                    job.save(update_fields=['execution_logs', 'updated_at'])
                    last_rupload_err = None
                    for rupload_try in range(2):
                        try:
                            return _ingest_instagram_container(
                                ig_user_id=ig_user_id,
                                access_token=access_token,
                                caption=caption,
                                job=job,
                                use_public_url=False,
                                upload_local_path=upload_local_path,
                                upload_size=upload_size,
                                cover_url='',
                                api_base=api_base,
                            )
                        except RuntimeError as r_err:
                            last_rupload_err = r_err
                            if rupload_try == 0 and ('ProcessingFailedError' in str(r_err) or '500' in str(r_err)):
                                job.execution_logs.append(
                                    "rupload.facebook.com returned a transient processing error; retrying with a fresh container..."
                                )
                                job.save(update_fields=['execution_logs', 'updated_at'])
                                time.sleep(3)
                                continue
                            raise
                    if last_rupload_err is not None:
                        raise last_rupload_err
                raise

        job.execution_logs.append(
            f"Attempting original-quality Instagram Reel upload first ({round(video_file.size/1024/1024, 1)} MB)..."
        )
        job.save(update_fields=['execution_logs', 'updated_at'])

        try:
            container_id = _attempt_ingest(local_src_path, video_file.size, video_file.name)
        except RuntimeError as orig_err:
            err_lower = str(orig_err).lower()
            is_auth_error = 'oauth' in err_lower and ('190' in err_lower or 'token' in err_lower)
            if is_auth_error:
                raise
            job.execution_logs.append(
                "Original-quality upload was rejected or timed out by Meta; "
                "compressing with FFmpeg (all CPU threads, 900s timeout) and retrying..."
            )
            job.save(update_fields=['execution_logs', 'updated_at'])
            transcode_result = _transcode_for_instagram(local_src_path, job)
            if not transcode_result:
                raise orig_err
            out_path, tmp_dir = transcode_result
            tmp_cleanup = (out_path, tmp_dir)
            new_size = os.path.getsize(out_path)
            job.execution_logs.append(
                f"Optimized with faststart: {round(new_size/1024/1024, 1)} MB "
                f"(reduced from {round(video_file.size/1024/1024, 1)} MB)"
            )
            job.save(update_fields=['execution_logs', 'updated_at'])

            media_videos_dir = os.path.join(settings.MEDIA_ROOT, 'videos', 'vertical')
            os.makedirs(media_videos_dir, exist_ok=True)
            staged_name = f"ig_faststart_{job.id}.mp4"
            staged_full = os.path.join(media_videos_dir, staged_name)
            shutil.copyfile(out_path, staged_full)
            transcoded_media_rel = f"videos/vertical/{staged_name}"
            container_id = _attempt_ingest(out_path, new_size, transcoded_media_rel)
    finally:
        if staged_full and os.path.exists(staged_full):
            try:
                os.remove(staged_full)
            except Exception as e:
                logger.error(f"Failed to remove staged Instagram video {staged_full}: {e}")
        if staged_cover_full and os.path.exists(staged_cover_full):
            try:
                os.remove(staged_cover_full)
            except Exception as e:
                logger.error(f"Failed to remove staged Instagram cover {staged_cover_full}: {e}")
        if tmp_cleanup:
            try:
                shutil.rmtree(tmp_cleanup[1], ignore_errors=True)
            except Exception as e:
                logger.error(f"Failed to remove temp Instagram directory {tmp_cleanup[1]}: {e}")
        if tmp_src_path and os.path.exists(tmp_src_path):
            try:
                os.remove(tmp_src_path)
            except Exception as e:
                logger.error(f"Failed to remove temp downloaded video {tmp_src_path}: {e}")

    job.progress = 90
    job.execution_logs.append("Publishing Instagram Reel...")
    job.save(update_fields=['progress', 'execution_logs', 'updated_at'])

    publish_url = f"{api_base}/{ig_user_id}/media_publish"
    publish_data = urllib.parse.urlencode({
        'creation_id': container_id,
        'access_token': access_token,
    }).encode('utf-8')
    p_req = urllib.request.Request(publish_url, data=publish_data, method='POST')
    try:
        with urllib.request.urlopen(p_req, timeout=30) as p_resp:
            p_json = json.loads(p_resp.read().decode('utf-8'))
    except urllib.error.HTTPError as err:
        err_body = err.read().decode('utf-8', errors='replace')
        raise RuntimeError(f"Instagram publish failed ({err.code}): {err_body}")

    media_id = p_json.get('id')
    if not media_id:
        raise RuntimeError(f"Instagram did not return a media ID upon publishing: {p_json}")

    first_comment = _resolve_first_comment(content, asset)
    if first_comment:
        try:
            job.execution_logs.append("Posting first comment to Instagram Reel...")
            comment_url = f"{api_base}/{media_id}/comments"
            c_data = urllib.parse.urlencode({
                'message': first_comment,
                'access_token': access_token,
            }).encode('utf-8')
            c_req = urllib.request.Request(comment_url, data=c_data, method='POST')
            with urllib.request.urlopen(c_req, timeout=20) as c_resp:
                c_json = json.loads(c_resp.read().decode('utf-8'))
                job.execution_logs.append(f"First comment posted! Comment ID: {c_json.get('id')}")
        except Exception as c_err:
            job.execution_logs.append(f"Notice: Instagram first comment failed: {c_err}")

    ig_handle = (asset.handle or '').lstrip('@')
    remote_url = f"https://www.instagram.com/{ig_handle}/"
    try:
        media_info_url = f"{api_base}/{media_id}?fields=permalink&access_token={access_token}"
        with urllib.request.urlopen(urllib.request.Request(media_info_url), timeout=15) as m_resp:
            m_data = json.loads(m_resp.read().decode('utf-8'))
            remote_url = m_data.get('permalink') or remote_url
    except Exception as e:
        logger.error(f"Failed to fetch Instagram permalink for media {media_id}: {e}")

    job.status = 'Published'
    job.progress = 100
    job.remote_post_url = remote_url
    job.last_error = None
    job.execution_logs.append(f"Successfully published to Instagram! Live at: {remote_url} (Media ID: {media_id})")
    job.save(update_fields=['status', 'progress', 'remote_post_url', 'last_error', 'execution_logs', 'updated_at'])


def execute_job(job_id):
    owns_instagram_tunnel_lease = False
    with transaction.atomic():
        qs = PublishingJob.objects.filter(pk=job_id)
        if connection.features.has_select_for_update_skip_locked:
            qs = qs.select_for_update(skip_locked=True)
        else:
            qs = qs.select_for_update()
        locked_job = qs.first()
        if not locked_job or locked_job.status not in ('Scheduled', 'Ready'):
            return

        asset = locked_job.asset
        if not asset or asset.status != 'Connected':
            locked_job.status = 'Failed'
            locked_job.progress = 0
            error_msg = f"{locked_job.platform} destination '{asset.name if asset else 'Unknown'}' is not connected. Connect account in Social Destinations first."
            locked_job.last_error = error_msg
            locked_job.execution_logs = [*(locked_job.execution_logs or []), error_msg]
            locked_job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
            _sync_content_job_status(locked_job.content)
            return

        locked_job.status = 'Publishing'
        locked_job.progress = max(locked_job.progress or 0, 10)
        locked_job.worker_thread = threading.current_thread().name
        if locked_job.execution_logs is None:
            locked_job.execution_logs = []
        locked_job.save(update_fields=['status', 'progress', 'worker_thread', 'execution_logs', 'updated_at'])
        if locked_job.platform == 'Instagram':
            from .tunnel import reserve_instagram_tunnel_lease
            owns_instagram_tunnel_lease = reserve_instagram_tunnel_lease(locked_job.pk)

    job = PublishingJob.objects.select_related('asset', 'content', 'video_variant', 'thumbnail_variant').get(pk=job_id)

    try:
        if job.platform == 'YouTube':
            publish_youtube(job)
        elif job.platform == 'Facebook':
            publish_facebook(job)
        elif job.platform == 'TikTok':
            publish_tiktok(job)
        elif job.platform == 'Instagram':
            publish_instagram(job)
        else:
            raise NotImplementedError(f"Publishing adapter for {job.platform} is in setup mode. Connect API access.")
    except Exception as exc:
        logger.exception(f"Error publishing job {job_id}")
        job.status = 'Failed'
        job.progress = 0
        job.last_error = str(exc)
        job.execution_logs = [*(job.execution_logs or []), f"Publishing failed: {exc}"]
        job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
    finally:
        if owns_instagram_tunnel_lease:
            from .tunnel import release_instagram_tunnel_lease
            release_instagram_tunnel_lease(job.pk)
        job.refresh_from_db()
        if not _job_needs_local_media(job):
            should_scrub_comment = (job.platform != 'YouTube') or (job.status == 'Published')
            _cleanup_released_media_and_comments(
                job.content_id,
                scrub_comment_for_asset_id=(job.asset_id if should_scrub_comment else None),
                scrub_platform=(job.platform if should_scrub_comment else None),
            )
        _sync_content_job_status(job.content)


_content_cleanup_lock = threading.Lock()


def _job_needs_local_media(job):
    if job.status == 'Published':
        return False
    if job.status == 'Scheduled' and job.platform in ('YouTube', 'Facebook') and job.remote_post_url:
        return False
    return True


def _delete_storage_file(name):
    if not name:
        return
    try:
        default_storage.delete(name)
    except Exception as exc:
        logger.warning(f"Failed deleting storage file {name}: {exc}")
        return
    try:
        media_root = os.path.abspath(str(getattr(settings, 'MEDIA_ROOT', '')))
        full_path = os.path.abspath(os.path.join(media_root, name))
        content_root = os.path.abspath(os.path.join(media_root, 'content'))
        parent = os.path.dirname(full_path)
        while media_root and parent.startswith(content_root) and parent != content_root:
            if os.path.isdir(parent) and not os.listdir(parent):
                os.rmdir(parent)
                parent = os.path.dirname(parent)
            else:
                break
    except OSError:
        pass


def _cleanup_released_media_and_comments(content_id, scrub_comment_for_asset_id=None, scrub_platform=None):
    with _content_cleanup_lock:
        with transaction.atomic():
            try:
                content = ContentItem.objects.select_for_update().get(pk=content_id)
            except ContentItem.DoesNotExist:
                return

            update_fields = []

            if scrub_comment_for_asset_id is not None:
                asset_key = str(scrub_comment_for_asset_id)
                if scrub_platform == 'YouTube':
                    yt_meta = dict(content.yt_metadata or {})
                    yt_changed = False
                    if asset_key in yt_meta and isinstance(yt_meta[asset_key], dict):
                        entry = dict(yt_meta[asset_key])
                        if entry.pop('firstComment', None) is not None or entry.pop('first_comment', None) is not None:
                            yt_meta[asset_key] = entry
                            yt_changed = True
                    if yt_meta.pop('firstComment', None) is not None or yt_meta.pop('first_comment', None) is not None:
                        yt_changed = True
                    if yt_changed:
                        content.yt_metadata = yt_meta
                        update_fields.append('yt_metadata')
                else:
                    fc_map = dict(content.asset_first_comments or {})
                    if asset_key in fc_map:
                        fc_map.pop(asset_key, None)
                        content.asset_first_comments = fc_map
                        update_fields.append('asset_first_comments')

            jobs = list(content.jobs.all())
            if jobs and content.status != 'Draft':
                pending_jobs = [j for j in jobs if _job_needs_local_media(j)]
                needed_variant_ids = set()
                for pj in pending_jobs:
                    if pj.video_variant_id:
                        needed_variant_ids.add(pj.video_variant_id)
                    if pj.thumbnail_variant_id:
                        needed_variant_ids.add(pj.thumbnail_variant_id)

                for variant in list(content.media_variants.all()):
                    if variant.pk not in needed_variant_ids:
                        stored_name = variant.file.name if variant.file else ''
                        variant.delete()
                        if stored_name:
                            transaction.on_commit(lambda name=stored_name: _delete_storage_file(name))

                need_yt_legacy = any(j.platform == 'YouTube' for j in pending_jobs)
                need_vert_legacy = any(j.platform != 'YouTube' for j in pending_jobs)

                if not need_yt_legacy:
                    for fname in ('youtube_video', 'youtube_thumb'):
                        field_val = getattr(content, fname)
                        if field_val and field_val.name:
                            old_name = field_val.name
                            setattr(content, fname, None)
                            update_fields.append(fname)
                            transaction.on_commit(lambda name=old_name: _delete_storage_file(name))

                if not need_vert_legacy:
                    for fname in ('vertical_video', 'vertical_thumb'):
                        field_val = getattr(content, fname)
                        if field_val and field_val.name:
                            old_name = field_val.name
                            setattr(content, fname, None)
                            update_fields.append(fname)
                            transaction.on_commit(lambda name=old_name: _delete_storage_file(name))

            if update_fields:
                content.save(update_fields=list(dict.fromkeys(update_fields)))


def _content_state_tuple(statuses):
    if not statuses:
        return 'Draft', 'Draft'
    if 'Publishing' in statuses:
        return 'Publishing', 'Publishing to platform...'
    if 'Failed' in statuses and 'Published' not in statuses:
        return 'Failed', 'Publishing failed'
    if statuses == {'Published'}:
        return 'Published', 'Published'
    if 'Published' in statuses:
        return 'Published', 'Partially Published'
    if 'Scheduled' in statuses:
        return 'Scheduled', 'Scheduled'
    if 'Ready' in statuses:
        return 'Ready', 'In Queue'
    return 'Draft', 'Draft'


def _sync_content_job_status(content):
    statuses = set(PublishingJob.objects.filter(content_id=content.pk).values_list('status', flat=True))
    next_status, next_display = _content_state_tuple(statuses)
    ContentItem.objects.filter(pk=content.pk).update(status=next_status, date_display=next_display)


class _ThreadPerJobExecutor:

    def submit(self, function, *args, **kwargs):
        future = Future()

        def run():
            if not future.set_running_or_notify_cancel():
                return
            try:
                future.set_result(function(*args, **kwargs))
            except BaseException as exc:
                future.set_exception(exc)

        job_id = args[0] if args else 'job'
        platform = args[1] if len(args) > 1 else 'upload'
        worker = threading.Thread(
            target=run,
            name=f'smpmt-upload-{str(platform).lower()}-{job_id}',
            daemon=False,
        )
        worker.start()
        return future


_upload_executor = _ThreadPerJobExecutor()

_publish_dispatch_condition = threading.Condition()
_publish_dispatch_queues = {
    'Facebook': deque(),
    'YouTube': deque(),
    'TikTok': deque(),
    'Other': deque(),
    'Instagram': deque(),
}
_publish_dispatch_active = {platform: 0 for platform in _publish_dispatch_queues}
_publish_dispatcher_running = False
_publish_dispatch_platform_cursor = 0


def _fail_dispatch_job(job_id, platform, exc):
    message = f"Publishing worker could not start for {platform}: {exc}"
    try:
        with transaction.atomic():
            job = PublishingJob.objects.select_for_update().filter(pk=job_id).first()
            if job and job.status in ('Ready', 'Scheduled'):
                job.status = 'Failed'
                job.progress = 0
                job.last_error = message
                job.execution_logs = [*(job.execution_logs or []), message]
                job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
                _sync_content_job_status(job.content)
    except Exception:
        logger.exception("Could not persist dispatch-start failure for publishing job %s", job_id)


def _run_publishing_job(job_id):
    close_old_connections()
    try:
        execute_job(job_id)
    except Exception as exc:
        logger.exception("Unhandled worker error for publishing job %s", job_id)
        try:
            with transaction.atomic():
                job = PublishingJob.objects.select_for_update().filter(pk=job_id).first()
                if job and job.status in ('Ready', 'Scheduled'):
                    message = f"Publishing worker failed before upload: {exc}"
                    job.status = 'Failed'
                    job.progress = 0
                    job.last_error = message
                    job.execution_logs = [*(job.execution_logs or []), message]
                    job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
                    _sync_content_job_status(job.content)
        except Exception:
            logger.exception("Could not persist unhandled worker error for publishing job %s", job_id)
    finally:
        try:
            from .tunnel import release_instagram_tunnel_lease
            release_instagram_tunnel_lease(job_id)
        except Exception:
            logger.exception("Could not release Instagram tunnel lease for job %s", job_id)
        close_old_connections()


def _run_dispatched_publishing_job(job_id, platform):
    try:
        _run_publishing_job(job_id)
    finally:
        with _publish_dispatch_condition:
            _publish_dispatch_active[platform] = max(0, _publish_dispatch_active[platform] - 1)
            _publish_dispatch_condition.notify_all()


def _pick_dispatchable_platform():
    global _publish_dispatch_platform_cursor
    active_instagram = _publish_dispatch_active['Instagram']
    if active_instagram:
        return 'Instagram' if _publish_dispatch_queues['Instagram'] else None

    non_instagram_pending = any(
        _publish_dispatch_queues[platform]
        for platform in ('Facebook', 'YouTube', 'TikTok', 'Other')
    )
    non_instagram_active = sum(
        _publish_dispatch_active[platform]
        for platform in ('Facebook', 'YouTube', 'TikTok', 'Other')
    )
    if non_instagram_pending or non_instagram_active:
        non_instagram_platforms = ('Facebook', 'YouTube', 'TikTok', 'Other')
        for offset in range(len(non_instagram_platforms)):
            index = (_publish_dispatch_platform_cursor + offset) % len(non_instagram_platforms)
            platform = non_instagram_platforms[index]
            if _publish_dispatch_queues[platform]:
                _publish_dispatch_platform_cursor = (index + 1) % len(non_instagram_platforms)
                return platform
        return None

    return 'Instagram' if _publish_dispatch_queues['Instagram'] else None


def _publishing_dispatch_loop():
    global _publish_dispatcher_running
    while True:
        with _publish_dispatch_condition:
            while True:
                has_queued = any(_publish_dispatch_queues.values())
                active_total = sum(_publish_dispatch_active.values())
                if not has_queued and not active_total:
                    _publish_dispatcher_running = False
                    return

                platform = _pick_dispatchable_platform()
                if not platform:
                    _publish_dispatch_condition.wait()
                    continue

                job_id = _publish_dispatch_queues[platform].popleft()
                _publish_dispatch_active[platform] += 1
                try:
                    _upload_executor.submit(_run_dispatched_publishing_job, job_id, platform)
                except Exception as dispatch_error:
                    _publish_dispatch_active[platform] -= 1
                    logger.exception("Could not dispatch %s publishing job %s", platform, job_id)
                    _fail_dispatch_job(job_id, platform, dispatch_error)
                    if platform == 'Instagram':
                        from .tunnel import release_instagram_tunnel_lease
                        release_instagram_tunnel_lease(job_id)
                else:
                    continue
                _publish_dispatch_condition.notify_all()


def trigger_publishing_async(job_ids):
    global _publish_dispatcher_running
    job_ids = list(dict.fromkeys(job_ids))
    platform_by_id = dict(
        PublishingJob.objects.filter(pk__in=job_ids).values_list('pk', 'platform')
    )
    instagram_ids = [job_id for job_id in job_ids if platform_by_id.get(job_id) == 'Instagram']

    if instagram_ids:
        from .tunnel import reserve_instagram_tunnel_lease, release_instagram_tunnel_lease
        for job_id in instagram_ids:
            reserve_instagram_tunnel_lease(job_id)

    platform_queues = {
        'Facebook': [],
        'YouTube': [],
        'TikTok': [],
        'Other': [],
        'Instagram': instagram_ids,
    }
    for job_id in job_ids:
        platform = platform_by_id.get(job_id)
        if platform and platform != 'Instagram':
            platform_queues[platform if platform in platform_queues else 'Other'].append(job_id)

    with _publish_dispatch_condition:
        for platform, queued_ids in platform_queues.items():
            _publish_dispatch_queues[platform].extend(queued_ids)
        if not _publish_dispatcher_running:
            _publish_dispatcher_running = True
            dispatcher = threading.Thread(
                target=_publishing_dispatch_loop,
                name='smpmt-publishing-dispatcher',
                daemon=True,
            )
            try:
                dispatcher.start()
            except Exception:
                _publish_dispatcher_running = False
                for platform, queued_ids in platform_queues.items():
                    for job_id in queued_ids:
                        try:
                            _publish_dispatch_queues[platform].remove(job_id)
                        except ValueError:
                            pass
                if instagram_ids:
                    for job_id in instagram_ids:
                        release_instagram_tunnel_lease(job_id)
                raise
        _publish_dispatch_condition.notify_all()


_advance_due_lock = threading.Lock()
_scheduler_start_lock = threading.Lock()
_scheduler_started = False


def _has_posted_youtube_comment(job):
    return any('First comment posted!' in str(entry) for entry in (job.execution_logs or []))


def finalize_cloud_scheduled_youtube_job(job_id, retry_delays=(5, 10, 15, 20)):
    try:
        job = PublishingJob.objects.select_related('asset', 'content').get(pk=job_id)
    except PublishingJob.DoesNotExist:
        return

    logs = list(job.execution_logs or [])
    try:
        asset = job.asset
        content = job.content
        first_comment = _resolve_first_comment(content, asset) if asset and content else ''
        video_id = _extract_youtube_video_id(job.remote_post_url)

        if first_comment and video_id and asset and asset.status == 'Connected' and not _has_posted_youtube_comment(job):
            access_token = refresh_youtube_token(asset)
            if not access_token:
                logs.append("Notice: Deferred YouTube first comment skipped (missing YouTube access token).")
            else:
                logs.append("Posting deferred first comment to YouTube...")
                job.execution_logs = logs
                job.save(update_fields=['execution_logs', 'updated_at'])

                last_err = None
                total_attempts = 1 + len(retry_delays)
                for attempt in range(total_attempts):
                    try:
                        comment_id = _post_youtube_first_comment(video_id, first_comment, access_token)
                        logs.append(f"First comment posted! Comment ID: {comment_id}")
                        last_err = None
                        break
                    except Exception as exc:
                        last_err = exc
                        err_text = str(exc)
                        is_retryable = any(code in err_text for code in ('HTTP 403', 'HTTP 404', 'timed out'))
                        if attempt < len(retry_delays) and is_retryable:
                            wait_s = retry_delays[attempt]
                            logs.append(
                                f"YouTube video still transitioning to public ({err_text[:120]}). "
                                f"Retrying first comment in {wait_s}s..."
                            )
                            job.execution_logs = logs
                            job.save(update_fields=['execution_logs', 'updated_at'])
                            if wait_s > 0:
                                time.sleep(wait_s)
                            continue
                        break

                if last_err is not None:
                    logs.append(f"Notice: Deferred first comment skipped/failed: {last_err}")
    except Exception as exc:
        logger.exception(f"Unexpected error finalizing YouTube cloud comment for job {job_id}: {exc}")
        logs.append(f"Notice: Deferred first comment error: {exc}")
    finally:
        logs.append(f"YouTube cloud-scheduled post live at: {job.remote_post_url}")
        job.status = 'Published'
        job.progress = 100
        job.last_error = None
        job.execution_logs = logs
        job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs', 'updated_at'])
        _cleanup_released_media_and_comments(
            job.content_id,
            scrub_comment_for_asset_id=job.asset_id,
            scrub_platform='YouTube',
        )
        _sync_content_job_status(job.content)


def trigger_youtube_cloud_comments_async(job_ids):
    for jid in job_ids:
        t = threading.Thread(target=finalize_cloud_scheduled_youtube_job, args=(jid,), daemon=True)
        t.start()


def advance_due_jobs():
    with _advance_due_lock:
        now = effective_utc_now()
        due_local_ids = []
        due_yt_comment_ids = []
        touched_content_ids = set()
        advanced_count = 0

        with transaction.atomic():
            stale_cutoff = now - datetime.timedelta(minutes=60)
            stale_qs = PublishingJob.objects.filter(status='Publishing', updated_at__lt=stale_cutoff)
            if connection.features.has_select_for_update_skip_locked:
                stale_qs = stale_qs.select_for_update(skip_locked=True)
            else:
                stale_qs = stale_qs.select_for_update()
            stale_ids = list(stale_qs.values_list('pk', flat=True))
            if stale_ids:
                stale_jobs = list(PublishingJob.objects.filter(pk__in=stale_ids))
                timeout_msg = 'Publishing timed out after 60 minutes.'
                for job in stale_jobs:
                    touched_content_ids.add(job.content_id)
                    logs = list(job.execution_logs or [])
                    logs.append(timeout_msg)
                    job.status = 'Failed'
                    job.last_error = timeout_msg
                    job.execution_logs = logs
                    job.updated_at = now
                    advanced_count += 1
                PublishingJob.objects.bulk_update(
                    stale_jobs,
                    ['status', 'last_error', 'execution_logs', 'updated_at'],
                    batch_size=500,
                )

            lock_qs = PublishingJob.objects.filter(status='Scheduled', scheduled_time__lte=now)
            if connection.features.has_select_for_update_skip_locked:
                lock_qs = lock_qs.select_for_update(skip_locked=True)
            else:
                lock_qs = lock_qs.select_for_update()
            locked_ids = list(lock_qs.values_list('pk', flat=True))
            if not locked_ids:
                due_jobs = []
            else:
                due_jobs = list(
                    PublishingJob.objects.filter(pk__in=locked_ids)
                    .select_related('content', 'asset')
                )

            cloud_published_jobs = []
            cloud_yt_comment_jobs = []
            local_ready_jobs = []
            for job in due_jobs:
                touched_content_ids.add(job.content_id)
                if job.platform in ('YouTube', 'Facebook') and job.remote_post_url:
                    has_pending_yt_comment = (
                        job.platform == 'YouTube'
                        and bool(_extract_youtube_video_id(job.remote_post_url))
                        and job.asset
                        and bool(_resolve_first_comment(job.content, job.asset))
                        and not _has_posted_youtube_comment(job)
                    )
                    if has_pending_yt_comment:
                        cloud_yt_comment_jobs.append(job)
                    else:
                        cloud_published_jobs.append(job)
                else:
                    local_ready_jobs.append(job)

            for job in cloud_published_jobs:
                logs = list(job.execution_logs or [])
                logs.append(
                    f"Scheduled release time reached ({now.isoformat()}). "
                    f"{job.platform} cloud server released the post automatically."
                )
                job.status = 'Published'
                job.progress = 100
                job.last_error = None
                job.execution_logs = logs
                job.updated_at = now
                advanced_count += 1

            if cloud_published_jobs:
                PublishingJob.objects.bulk_update(
                    cloud_published_jobs,
                    ['status', 'progress', 'last_error', 'execution_logs', 'updated_at'],
                    batch_size=500,
                )

            for job in cloud_yt_comment_jobs:
                logs = list(job.execution_logs or [])
                logs.append(
                    f"Scheduled release time reached ({now.isoformat()}). "
                    f"YouTube cloud server released the post; posting deferred first comment..."
                )
                job.status = 'Publishing'
                job.progress = 95
                job.last_error = None
                job.execution_logs = logs
                job.updated_at = now
                due_yt_comment_ids.append(job.pk)
                advanced_count += 1

            if cloud_yt_comment_jobs:
                PublishingJob.objects.bulk_update(
                    cloud_yt_comment_jobs,
                    ['status', 'progress', 'last_error', 'execution_logs', 'updated_at'],
                    batch_size=500,
                )

            for job in local_ready_jobs:
                logs = list(job.execution_logs or [])
                logs.append(f"Scheduled time reached ({now.isoformat()}). Dispatching from local queue...")
                job.status = 'Ready'
                job.execution_logs = logs
                job.updated_at = now
                due_local_ids.append(job.pk)
                advanced_count += 1

            if local_ready_jobs:
                PublishingJob.objects.bulk_update(
                    local_ready_jobs,
                    ['status', 'execution_logs', 'updated_at'],
                    batch_size=500,
                )

            if touched_content_ids:
                from .models import ContentItem
                status_rows = PublishingJob.objects.filter(
                    content_id__in=touched_content_ids
                ).values_list('content_id', 'status')
                statuses_by_content = {}
                for cid, j_status in status_rows:
                    statuses_by_content.setdefault(cid, set()).add(j_status)

                content_updates = list(
                    ContentItem.objects.filter(pk__in=touched_content_ids).only('pk', 'status', 'date_display')
                )
                to_update = []
                for content in content_updates:
                    if content.status == 'Draft':
                        continue
                    statuses = statuses_by_content.get(content.pk, set())
                    content.status, content.date_display = _content_state_tuple(statuses)
                    to_update.append(content)
                if to_update:
                    ContentItem.objects.bulk_update(to_update, ['status', 'date_display'], batch_size=500)

            if due_local_ids:
                transaction.on_commit(lambda ids=list(due_local_ids): trigger_publishing_async(ids))
            if due_yt_comment_ids:
                transaction.on_commit(lambda ids=list(due_yt_comment_ids): trigger_youtube_cloud_comments_async(ids))

        return advanced_count


def start_due_job_scheduler(poll_interval_seconds=30):
    global _scheduler_started
    with _scheduler_start_lock:
        if _scheduler_started:
            return False
        _scheduler_started = True

    def _scheduler_loop():
        from django.db import close_old_connections, reset_queries
        time.sleep(5)
        while True:
            try:
                close_old_connections()
                count = advance_due_jobs()
                if count:
                    logger.info(f"Hybrid scheduler processed {count} due job(s).")
            except Exception as exc:
                logger.warning(f"Hybrid scheduler tick error: {exc}")
            finally:
                try:
                    reset_queries()
                    close_old_connections()
                except Exception:
                    pass
            time.sleep(poll_interval_seconds)

    thread = threading.Thread(target=_scheduler_loop, name='smpmt-hybrid-scheduler', daemon=True)
    thread.start()
    logger.info("SMPMT hybrid background scheduler started.")
    return True
