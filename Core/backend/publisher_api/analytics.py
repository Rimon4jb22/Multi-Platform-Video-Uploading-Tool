import logging
import re
from collections import defaultdict
from datetime import timedelta

from django.db.models import Count, Q
from django.utils import timezone

from .crypto import load_encrypted_json
from .models import AssetMetricSnapshot, ContentItem, PublishingJob, SocialAsset, WorkspaceSetting
from .oauth import OAuthProviderError, call_json, instagram_graph_base, refresh_instagram_token, refresh_tiktok_token
from .publisher import _extract_youtube_video_id, refresh_youtube_token

logger = logging.getLogger('publisher_api.analytics')

PLATFORMS = ('YouTube', 'Facebook', 'Instagram', 'TikTok')


def parse_follower_count(raw_value):
    if raw_value is None:
        return 0
    if isinstance(raw_value, (int, float)):
        return max(0, int(raw_value))
    text = str(raw_value).strip().upper().replace(',', '')
    if not text:
        return 0
    match = re.match(r'^(\d+(?:\.\d+)?)\s*([KMB])?$', text)
    if not match:
        digits = re.sub(r'[^\d]', '', text)
        return int(digits) if digits else 0
    num = float(match.group(1))
    suffix = match.group(2)
    multiplier = {'K': 1_000, 'M': 1_000_000, 'B': 1_000_000_000}.get(suffix, 1)
    return max(0, int(num * multiplier))


def _load_asset_credentials(asset):
    return load_encrypted_json(asset.encrypted_credentials)


def _safe_int(val, default=0):
    try:
        return max(0, int(val))
    except (TypeError, ValueError):
        return default


def _sync_youtube_asset(asset, credentials, published_jobs):
    token = refresh_youtube_token(asset) or credentials.get('accessToken')
    if not token:
        return {'sync_status': 'disconnected', 'sync_note': 'Missing YouTube OAuth token.'}

    data = call_json(
        'https://www.googleapis.com/youtube/v3/channels',
        params={'part': 'statistics,snippet', 'mine': 'true'},
        headers={'Authorization': f'Bearer {token}'},
    )
    items = data.get('items', [])
    if not items:
        return {'sync_status': 'error', 'sync_note': 'No YouTube channel returned by API.'}

    stats = items[0].get('statistics', {})
    followers = _safe_int(stats.get('subscriberCount'))
    total_views = _safe_int(stats.get('viewCount'))
    video_count = _safe_int(stats.get('videoCount'))

    video_map = {}
    for job in published_jobs:
        vid = _extract_youtube_video_id(job.remote_post_url)
        if vid:
            video_map.setdefault(vid, []).append(job)

    total_engagements = 0
    total_shares = 0
    video_ids = list(video_map.keys())
    now = timezone.now()
    for i in range(0, len(video_ids), 50):
        batch = video_ids[i:i + 50]
        try:
            vdata = call_json(
                'https://www.googleapis.com/youtube/v3/videos',
                params={'part': 'statistics', 'id': ','.join(batch)},
                headers={'Authorization': f'Bearer {token}'},
            )
            for vitem in vdata.get('items', []):
                vid = vitem.get('id')
                vstats = vitem.get('statistics', {})
                views = _safe_int(vstats.get('viewCount'))
                likes = _safe_int(vstats.get('likeCount'))
                comments = _safe_int(vstats.get('commentCount'))
                total_engagements += likes + comments
                for job in video_map.get(vid, []):
                    existing = job.remote_metrics if isinstance(job.remote_metrics, dict) else {}
                    job.remote_metrics = {
                        **existing,
                        'views': views,
                        'reach': views,
                        'likes': likes,
                        'comments': comments,
                        'shares': _safe_int(existing.get('shares')),
                    }
                    job.metrics_synced_at = now
                    job.save(update_fields=['remote_metrics', 'metrics_synced_at'])
        except OAuthProviderError as exc:
            logger.warning(f"YouTube video stats batch failed for asset {asset.pk}: {exc}")

    watch_minutes = 0
    avg_view_duration_sec = 0
    yt_analytics_ok = False
    end_d = timezone.localdate()
    start_d = end_d - timedelta(days=30)
    raw_metrics = {'videoCount': video_count}
    sync_status = 'ok'
    note_parts = [f'Channel & {len(video_ids)} videos synced (Data API v3)']

    try:
        yt_rep = call_json(
            'https://youtubeanalytics.googleapis.com/v2/reports',
            params={
                'ids': 'channel==MINE',
                'startDate': start_d.isoformat(),
                'endDate': end_d.isoformat(),
                'metrics': 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained,subscribersLost',
            },
            headers={'Authorization': f'Bearer {token}'},
        )
        rows = yt_rep.get('rows') or []
        if rows:
            row = rows[0]
            watch_minutes = _safe_int(row[1]) if len(row) > 1 else 0
            avg_view_duration_sec = _safe_int(row[2]) if len(row) > 2 else 0
            total_shares = _safe_int(row[5]) if len(row) > 5 else 0
            raw_metrics['watchMinutes30d'] = watch_minutes
            raw_metrics['avgViewDurationSec'] = avg_view_duration_sec
            raw_metrics['shares30d'] = total_shares
            raw_metrics['subscribersGained30d'] = _safe_int(row[6]) if len(row) > 6 else 0
            raw_metrics['subscribersLost30d'] = _safe_int(row[7]) if len(row) > 7 else 0
        yt_analytics_ok = True
        note_parts.append('YouTube Analytics v2 (Watch Time & Shares) synced')

        if video_ids:
            try:
                v_rep = call_json(
                    'https://youtubeanalytics.googleapis.com/v2/reports',
                    params={
                        'ids': 'channel==MINE',
                        'startDate': (end_d - timedelta(days=365)).isoformat(),
                        'endDate': end_d.isoformat(),
                        'dimensions': 'video',
                        'filters': f"video=={','.join(video_ids[:50])}",
                        'metrics': 'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares',
                    },
                    headers={'Authorization': f'Bearer {token}'},
                )
                for vrow in (v_rep.get('rows') or []):
                    vid = vrow[0]
                    v_watch = _safe_int(vrow[2]) if len(vrow) > 2 else 0
                    v_avg_dur = _safe_int(vrow[3]) if len(vrow) > 3 else 0
                    v_shares = _safe_int(vrow[6]) if len(vrow) > 6 else 0
                    for job in video_map.get(vid, []):
                        rm = dict(job.remote_metrics or {})
                        rm['watchMinutes'] = v_watch
                        rm['avgViewDurationSec'] = v_avg_dur
                        rm['shares'] = v_shares
                        job.remote_metrics = rm
                        job.metrics_synced_at = now
                        job.save(update_fields=['remote_metrics', 'metrics_synced_at'])
            except OAuthProviderError:
                pass

            for vid in video_ids[:5]:
                try:
                    ret_rep = call_json(
                        'https://youtubeanalytics.googleapis.com/v2/reports',
                        params={
                            'ids': 'channel==MINE',
                            'startDate': (end_d - timedelta(days=365)).isoformat(),
                            'endDate': end_d.isoformat(),
                            'dimensions': 'elapsedVideoTimeRatio',
                            'filters': f'video=={vid}',
                            'metrics': 'audienceWatchRatio',
                        },
                        headers={'Authorization': f'Bearer {token}'},
                    )
                    ret_rows = ret_rep.get('rows') or []
                    if ret_rows:
                        step = max(1, len(ret_rows) // 10)
                        curve = [
                            {
                                'pct': round(float(r[0]) * 100),
                                'watchRatio': round(float(r[1]), 3),
                            }
                            for r in ret_rows[::step][:11]
                            if len(r) >= 2
                        ]
                        for job in video_map.get(vid, []):
                            rm = dict(job.remote_metrics or {})
                            rm['retentionCurve'] = curve
                            job.remote_metrics = rm
                            job.save(update_fields=['remote_metrics'])
                except OAuthProviderError:
                    pass
    except OAuthProviderError:
        if not yt_analytics_ok:
            sync_status = 'partial'
            note_parts.append('Reconnect with yt-analytics.readonly & enable YouTube Analytics API for Watch Time & Retention')

    return {
        'followers_count': followers,
        'total_views': total_views,
        'total_reach': total_views,
        'total_engagements': total_engagements + total_shares,
        'sync_status': sync_status,
        'sync_note': '; '.join(note_parts) + '.',
        'raw_metrics': raw_metrics,
    }


def _sync_facebook_asset(asset, credentials, published_jobs):
    token = credentials.get('token') or credentials.get('accessToken')
    page_id = credentials.get('pageId') or (asset.handle or '').lstrip('@')
    if not token or not page_id:
        return {'sync_status': 'disconnected', 'sync_note': 'Missing Facebook Page token or ID.'}

    page_data = call_json(
        f'https://graph.facebook.com/v26.0/{page_id}',
        params={'fields': 'id,name,followers_count,fan_count', 'access_token': token},
    )
    followers = _safe_int(page_data.get('followers_count') or page_data.get('fan_count'))
    total_views = 0
    total_reach = 0
    total_engagements = 0
    note_parts = ['Page followers synced']
    sync_status = 'ok'

    try:
        insights = call_json(
            f'https://graph.facebook.com/v26.0/{page_id}/insights',
            params={
                'metric': 'page_media_view,page_views_total,page_post_engagements',
                'period': 'days_28',
                'access_token': token,
            },
        )
        for metric_item in insights.get('data', []):
            name = metric_item.get('name')
            values = metric_item.get('values') or []
            latest_val = _safe_int(values[-1].get('value')) if values else 0
            if name == 'page_media_view':
                total_reach = latest_val
            elif name == 'page_views_total':
                total_views = latest_val
            elif name == 'page_post_engagements':
                total_engagements = latest_val
        if total_reach > total_views:
            total_views = total_reach
        note_parts.append('28d Page insights synced')
    except OAuthProviderError:
        sync_status = 'partial'
        note_parts.append('Page insights require read_insights scope')

    now = timezone.now()
    for job in published_jobs:
        if not job.remote_post_url:
            continue
        match = re.search(r'(?:/videos/|facebook\.com/)(\d+)', job.remote_post_url)
        if not match:
            continue
        vid = match.group(1)
        try:
            vdata = call_json(
                f'https://graph.facebook.com/v26.0/{vid}',
                params={
                    'fields': 'views,likes.summary(true),comments.summary(true),shares',
                    'access_token': token,
                },
            )
            views = _safe_int(vdata.get('views'))
            likes = _safe_int((vdata.get('likes') or {}).get('summary', {}).get('total_count'))
            comments = _safe_int((vdata.get('comments') or {}).get('summary', {}).get('total_count'))
            shares = _safe_int((vdata.get('shares') or {}).get('count'))
            vid_reach = views
            avg_watch_sec = 0

            try:
                v_insights = call_json(
                    f'https://graph.facebook.com/v26.0/{vid}/insights',
                    params={
                        'metric': 'total_video_impressions_unique,total_video_avg_time_watched',
                        'access_token': token,
                    },
                )
                for m_item in v_insights.get('data', []):
                    m_name = m_item.get('name')
                    vals = m_item.get('values') or []
                    val = _safe_int(vals[-1].get('value')) if vals else 0
                    if m_name == 'total_video_impressions_unique' and val > 0:
                        vid_reach = val
                    elif m_name == 'total_video_avg_time_watched' and val > 0:
                        avg_watch_sec = max(0, val // 1000)
            except OAuthProviderError:
                pass

            job.remote_metrics = {
                'views': views,
                'reach': vid_reach,
                'likes': likes,
                'comments': comments,
                'shares': shares,
                'avgViewDurationSec': avg_watch_sec,
            }
            job.metrics_synced_at = now
            job.save(update_fields=['remote_metrics', 'metrics_synced_at'])
            if total_views == 0:
                total_views += views
        except OAuthProviderError:
            pass

    return {
        'followers_count': followers,
        'total_views': total_views,
        'total_reach': total_reach or total_views,
        'total_engagements': total_engagements,
        'sync_status': sync_status,
        'sync_note': '; '.join(note_parts) + '.',
        'raw_metrics': {'pageId': page_id},
    }


def _sync_instagram_asset(asset, credentials, published_jobs):
    token = refresh_instagram_token(asset) or credentials.get('accessToken') or credentials.get('token')
    if token:
        credentials['accessToken'] = token
    api_base = instagram_graph_base(credentials)
    ig_user_id = credentials.get('igUserId') or credentials.get('accountId') or (asset.handle or '').lstrip('@')
    if not token or not ig_user_id:
        return {'sync_status': 'disconnected', 'sync_note': 'Missing Instagram Business token or ID.'}

    profile = call_json(
        f'{api_base}/{ig_user_id}',
        params={'fields': 'id,username,followers_count,media_count', 'access_token': token},
    )
    followers = _safe_int(profile.get('followers_count'))
    media_count = _safe_int(profile.get('media_count'))
    total_engagements = 0
    total_reach = 0
    total_views = 0
    sync_status = 'ok'
    note_parts = ['Profile followers synced']

    media_by_permalink = {}
    try:
        media_resp = call_json(
            f'{api_base}/{ig_user_id}/media',
            params={'fields': 'id,like_count,comments_count,permalink,media_type', 'limit': '25', 'access_token': token},
        )
        for item in media_resp.get('data', []):
            likes = _safe_int(item.get('like_count'))
            comments = _safe_int(item.get('comments_count'))
            total_engagements += likes + comments
            if item.get('permalink'):
                media_by_permalink[item['permalink'].rstrip('/')] = {
                    'likes': likes,
                    'comments': comments,
                }
    except OAuthProviderError:
        pass

    now = timezone.now()
    for job in published_jobs:
        if job.remote_post_url:
            key = job.remote_post_url.rstrip('/')
            if key in media_by_permalink:
                m = media_by_permalink[key]
                existing = job.remote_metrics if isinstance(job.remote_metrics, dict) else {}
                job.remote_metrics = {
                    'views': _safe_int(existing.get('views')),
                    'reach': _safe_int(existing.get('reach')),
                    'likes': m['likes'],
                    'comments': m['comments'],
                    'shares': _safe_int(existing.get('shares')),
                }
                job.metrics_synced_at = now
                job.save(update_fields=['remote_metrics', 'metrics_synced_at'])

    try:
        reach_resp = call_json(
            f'{api_base}/{ig_user_id}/insights',
            params={'metric': 'reach', 'period': 'days_28', 'access_token': token},
        )
        for metric_item in reach_resp.get('data', []):
            if metric_item.get('name') == 'reach':
                values = metric_item.get('values') or []
                non_zero = [_safe_int(v.get('value')) for v in values if _safe_int(v.get('value')) > 0]
                total_reach = non_zero[-1] if non_zero else (_safe_int(values[-1].get('value')) if values else 0)
        try:
            pv_resp = call_json(
                f'{api_base}/{ig_user_id}/insights',
                params={'metric': 'profile_views', 'period': 'day', 'metric_type': 'total_value', 'access_token': token},
            )
            for metric_item in pv_resp.get('data', []):
                if metric_item.get('name') == 'profile_views':
                    total_views = _safe_int((metric_item.get('total_value') or {}).get('value'))
        except OAuthProviderError:
            pass
        if total_views == 0 and total_reach > 0:
            total_views = total_reach
        note_parts.append('28d reach insights synced')
    except OAuthProviderError:
        sync_status = 'partial'
        scope = (
            'instagram_business_manage_insights'
            if credentials.get('loginMethod') == 'instagram_login'
            else 'instagram_manage_insights'
        )
        note_parts.append(f'Reach insights require {scope} scope')

    return {
        'followers_count': followers,
        'total_views': total_views,
        'total_reach': total_reach,
        'total_engagements': total_engagements,
        'sync_status': sync_status,
        'sync_note': '; '.join(note_parts) + '.',
        'raw_metrics': {'mediaCount': media_count},
    }


def _sync_tiktok_asset(asset, credentials, published_jobs):
    token = refresh_tiktok_token(asset) or credentials.get('accessToken')
    if not token:
        return {'sync_status': 'disconnected', 'sync_note': 'Missing TikTok OAuth token.'}

    followers = parse_follower_count(asset.followers_count)
    total_views = 0
    total_engagements = 0
    sync_status = 'ok'
    note_parts = []

    try:
        data = call_json(
            'https://open.tiktokapis.com/v2/user/info/',
            params={'fields': 'open_id,display_name,follower_count,likes_count,video_count'},
            headers={'Authorization': f'Bearer {token}'},
        )
        user_info = (data.get('data') or {}).get('user') or {}
        followers = _safe_int(user_info.get('follower_count'), followers)
        total_engagements = _safe_int(user_info.get('likes_count'))
        note_parts.append('Account stats synced')
    except OAuthProviderError:
        sync_status = 'scope_limited'
        note_parts.append('Enable user.info.stats scope in TikTok app & reconnect for follower/like stats')

    try:
        vdata = call_json(
            'https://open.tiktokapis.com/v2/video/list/',
            method='POST',
            params={'fields': 'id,share_url,view_count,like_count,comment_count,share_count'},
            data={},
            headers={'Authorization': f'Bearer {token}'},
        )
        videos = (vdata.get('data') or {}).get('videos') or []
        by_url = {v.get('share_url', '').rstrip('/'): v for v in videos if v.get('share_url')}
        now = timezone.now()
        for v in videos:
            total_views += _safe_int(v.get('view_count'))
        for job in published_jobs:
            if job.remote_post_url and job.remote_post_url.rstrip('/') in by_url:
                v = by_url[job.remote_post_url.rstrip('/')]
                job.remote_metrics = {
                    'views': _safe_int(v.get('view_count')),
                    'reach': _safe_int(v.get('view_count')),
                    'likes': _safe_int(v.get('like_count')),
                    'comments': _safe_int(v.get('comment_count')),
                    'shares': _safe_int(v.get('share_count')),
                }
                job.metrics_synced_at = now
                job.save(update_fields=['remote_metrics', 'metrics_synced_at'])
        if videos:
            note_parts.append(f'{len(videos)} videos synced')
    except OAuthProviderError:
        if sync_status == 'ok':
            sync_status = 'partial'
            note_parts.append('Enable video.list scope for per-video views')

    return {
        'followers_count': followers,
        'total_views': total_views,
        'total_reach': total_views,
        'total_engagements': total_engagements,
        'sync_status': sync_status,
        'sync_note': '; '.join(note_parts) + '.',
        'raw_metrics': {},
    }


def _visible_assets_queryset(user):
    from .permissions import has_min_role
    qs = SocialAsset.objects.all().order_by('platform', 'name')
    if user and not has_min_role(user, 'Manager'):
        return user.assigned_assets.all().order_by('platform', 'name')
    return qs


def sync_all_analytics(user=None):
    today = timezone.localdate()
    assets = list(_visible_assets_queryset(user))
    results = []

    for asset in assets:
        published_jobs = list(
            PublishingJob.objects.filter(asset=asset, status='Published').order_by('-updated_at')[:50]
        )
        published_total = PublishingJob.objects.filter(asset=asset, status='Published').count()

        if asset.status != 'Connected':
            payload = {
                'followers_count': parse_follower_count(asset.followers_count),
                'total_views': 0,
                'total_reach': 0,
                'total_engagements': 0,
                'sync_status': 'disconnected',
                'sync_note': f'Asset is {asset.status}. Connect via OAuth to sync live metrics.',
                'raw_metrics': {},
            }
        else:
            credentials = _load_asset_credentials(asset)
            try:
                if asset.platform == 'YouTube':
                    payload = _sync_youtube_asset(asset, credentials, published_jobs)
                elif asset.platform == 'Facebook':
                    payload = _sync_facebook_asset(asset, credentials, published_jobs)
                elif asset.platform == 'Instagram':
                    payload = _sync_instagram_asset(asset, credentials, published_jobs)
                elif asset.platform == 'TikTok':
                    payload = _sync_tiktok_asset(asset, credentials, published_jobs)
                else:
                    payload = {'sync_status': 'error', 'sync_note': 'Unsupported platform.'}
            except OAuthProviderError as exc:
                payload = {
                    'followers_count': parse_follower_count(asset.followers_count),
                    'total_views': 0,
                    'total_reach': 0,
                    'total_engagements': 0,
                    'sync_status': 'error',
                    'sync_note': str(exc)[:240],
                    'raw_metrics': {},
                }
            except Exception as exc:
                logger.exception(f"Unexpected analytics sync error for asset {asset.pk}")
                payload = {
                    'followers_count': parse_follower_count(asset.followers_count),
                    'total_views': 0,
                    'total_reach': 0,
                    'total_engagements': 0,
                    'sync_status': 'error',
                    'sync_note': f'Sync error: {exc}'[:240],
                    'raw_metrics': {},
                }

        followers = _safe_int(payload.get('followers_count'), parse_follower_count(asset.followers_count))
        if followers > 0 and str(followers) != str(asset.followers_count):
            asset.followers_count = str(followers)
            asset.save(update_fields=['followers_count', 'updated_at'])

        snapshot, _ = AssetMetricSnapshot.objects.update_or_create(
            asset=asset,
            snapshot_date=today,
            defaults={
                'followers_count': followers,
                'total_views': _safe_int(payload.get('total_views')),
                'total_reach': _safe_int(payload.get('total_reach')),
                'total_engagements': _safe_int(payload.get('total_engagements')),
                'published_count': published_total,
                'sync_status': payload.get('sync_status', 'ok'),
                'sync_note': payload.get('sync_note', ''),
                'raw_metrics': payload.get('raw_metrics') or {},
            },
        )
        results.append({
            'assetId': str(asset.pk),
            'name': asset.name,
            'platform': asset.platform,
            'syncStatus': snapshot.sync_status,
            'syncNote': snapshot.sync_note,
            'followers': snapshot.followers_count,
            'views': snapshot.total_views,
            'reach': snapshot.total_reach,
        })

    return {
        'syncedAt': timezone.now().isoformat(),
        'assetCount': len(results),
        'results': results,
    }


def build_analytics_summary(
    user=None,
    days=30,
    platform='',
    category='',
    asset_id='',
    start_date_str='',
    end_date_str='',
    job_status='',
):
    from datetime import date as date_cls

    today = timezone.localdate()
    parsed_start = None
    parsed_end = None
    if start_date_str:
        try:
            parsed_start = date_cls.fromisoformat(start_date_str)
        except ValueError:
            parsed_start = None
    if end_date_str:
        try:
            parsed_end = date_cls.fromisoformat(end_date_str)
        except ValueError:
            parsed_end = None

    start_date = parsed_start if parsed_start else (None if days <= 0 else today - timedelta(days=days - 1))
    end_date = parsed_end if parsed_end else today

    all_visible_assets = list(_visible_assets_queryset(user))
    available_handles = [
        {'id': str(a.pk), 'name': a.name, 'handle': a.handle, 'platform': a.platform}
        for a in all_visible_assets
    ]

    assets = list(all_visible_assets)
    if platform and platform in PLATFORMS:
        assets = [a for a in assets if a.platform == platform]
    if asset_id:
        assets = [a for a in assets if str(a.pk) == str(asset_id)]
    asset_ids = [a.pk for a in assets]

    jobs_qs = PublishingJob.objects.select_related('content', 'asset').defer(
        'execution_logs',
        'caption',
        'worker_thread',
        'content__asset_captions',
        'content__asset_first_comments',
        'content__yt_metadata',
        'content__source_info',
        'content__selected_asset_ids',
        'content__platforms',
        'asset__encrypted_credentials',
    ).filter(asset_id__in=asset_ids)
    if platform and platform in PLATFORMS:
        jobs_qs = jobs_qs.filter(platform=platform)
    if category:
        jobs_qs = jobs_qs.filter(content__category=category)
    if job_status:
        jobs_qs = jobs_qs.filter(status=job_status)
    if start_date:
        jobs_qs = jobs_qs.filter(
            Q(scheduled_time__date__gte=start_date) | Q(scheduled_time__isnull=True, created_at__date__gte=start_date)
        )
    if parsed_end:
        jobs_qs = jobs_qs.filter(
            Q(scheduled_time__date__lte=parsed_end) | Q(scheduled_time__isnull=True, created_at__date__lte=parsed_end)
        )
    jobs = list(jobs_qs)

    from .permissions import has_min_role
    is_manager_or_above = has_min_role(user, 'Manager')

    contents_qs = ContentItem.objects.all()
    if not is_manager_or_above or platform or asset_id:
        contents_qs = contents_qs.filter(jobs__asset_id__in=asset_ids).distinct()
    if category:
        contents_qs = contents_qs.filter(category=category)
    if start_date:
        contents_qs = contents_qs.filter(created_at__date__gte=start_date)
    if parsed_end:
        contents_qs = contents_qs.filter(created_at__date__lte=parsed_end)
    total_contents_count = contents_qs.count()
    content_categories = list(contents_qs.values_list('category', flat=True).distinct())
    content_count_by_cat = defaultdict(int)
    for row in ContentItem.objects.filter(pk__in=contents_qs.values('pk')).values('category').annotate(cnt=Count('id')):
        content_count_by_cat[row['category']] = row['cnt']

    ws = WorkspaceSetting.objects.first()
    configured_cats = list(ws.content_categories) if ws and ws.content_categories else ['News Media']
    seen_cats = list(configured_cats)
    for cat_name in content_categories:
        if cat_name and cat_name not in seen_cats:
            seen_cats.append(cat_name)

    snapshots_qs = AssetMetricSnapshot.objects.filter(asset_id__in=asset_ids).order_by('snapshot_date')
    if start_date:
        snapshots_qs = snapshots_qs.filter(snapshot_date__gte=start_date)
    snapshots_by_asset = defaultdict(list)
    for snap in snapshots_qs:
        snapshots_by_asset[snap.asset_id].append(snap)

    latest_ever = {}
    for asset in assets:
        snaps = snapshots_by_asset.get(asset.pk)
        if not snaps:
            last = AssetMetricSnapshot.objects.filter(asset=asset).order_by('-snapshot_date').first()
            if last:
                latest_ever[asset.pk] = last

    jobs_by_asset = defaultdict(list)
    jobs_by_category = defaultdict(list)
    for job in jobs:
        jobs_by_asset[job.asset_id].append(job)
        jobs_by_category[job.content.category].append(job)

    platform_buckets = {
        p: {
            'platform': p,
            'handleCount': 0,
            'connectedCount': 0,
            'followers': 0,
            'followerGain': 0,
            'views': 0,
            'viewsGain': 0,
            'reach': 0,
            'engagements': 0,
            'publishedCount': 0,
            'scheduledCount': 0,
            'readyCount': 0,
            'failedCount': 0,
            'totalJobs': 0,
            'syncStatus': 'disconnected',
            'syncNote': '',
            'lastSyncedAt': None,
            'handles': [],
        }
        for p in PLATFORMS
    }

    last_synced_at = None

    for asset in assets:
        snaps = snapshots_by_asset.get(asset.pk, [])
        latest = snaps[-1] if snaps else latest_ever.get(asset.pk)
        baseline = snaps[0] if len(snaps) >= 2 else None

        followers = latest.followers_count if latest else parse_follower_count(asset.followers_count)
        follower_gain = (latest.followers_count - baseline.followers_count) if (latest and baseline) else 0

        asset_jobs = jobs_by_asset.get(asset.pk, [])
        pub_count = sum(1 for j in asset_jobs if j.status == 'Published')
        sched_count = sum(1 for j in asset_jobs if j.status == 'Scheduled')
        ready_count = sum(1 for j in asset_jobs if j.status == 'Ready')
        fail_count = sum(1 for j in asset_jobs if j.status == 'Failed')

        post_views = sum(_safe_int((j.remote_metrics or {}).get('views')) for j in asset_jobs)
        post_reach = sum(_safe_int((j.remote_metrics or {}).get('reach')) for j in asset_jobs)
        post_engagements = sum(
            _safe_int((j.remote_metrics or {}).get('likes'))
            + _safe_int((j.remote_metrics or {}).get('comments'))
            + _safe_int((j.remote_metrics or {}).get('shares'))
            for j in asset_jobs
        )

        if category:
            views = post_views
            views_gain = 0
            reach = post_reach
            engagements = post_engagements
        else:
            views = latest.total_views if (latest and latest.total_views > 0) else post_views
            views_gain = (latest.total_views - baseline.total_views) if (latest and baseline and latest.total_views >= baseline.total_views) else 0
            reach = latest.total_reach if (latest and latest.total_reach > 0) else post_reach
            engagements = latest.total_engagements if (latest and latest.total_engagements > 0) else post_engagements

        sync_status = latest.sync_status if latest else ('disconnected' if asset.status != 'Connected' else 'pending')
        sync_note = latest.sync_note if latest else ('Not synced yet. Click Sync Live Metrics.' if asset.status == 'Connected' else f'Asset status: {asset.status}')
        asset_synced_iso = latest.captured_at.isoformat() if latest and latest.captured_at else None
        if latest and latest.captured_at:
            if not last_synced_at or latest.captured_at > last_synced_at:
                last_synced_at = latest.captured_at

        handle_entry = {
            'id': str(asset.pk),
            'name': asset.name,
            'handle': asset.handle,
            'platform': asset.platform,
            'status': asset.status,
            'followers': followers,
            'followerGain': follower_gain,
            'views': views,
            'viewsGain': views_gain,
            'reach': reach,
            'engagements': engagements,
            'publishedCount': pub_count,
            'scheduledCount': sched_count,
            'readyCount': ready_count,
            'failedCount': fail_count,
            'totalJobs': len(asset_jobs),
            'syncStatus': sync_status,
            'syncNote': sync_note,
            'lastSyncedAt': asset_synced_iso,
        }

        bucket = platform_buckets.get(asset.platform)
        if bucket:
            bucket['handleCount'] += 1
            if asset.status == 'Connected':
                bucket['connectedCount'] += 1
            bucket['followers'] += followers
            bucket['followerGain'] += follower_gain
            bucket['views'] += views
            bucket['viewsGain'] += views_gain
            bucket['reach'] += reach
            bucket['engagements'] += engagements
            bucket['publishedCount'] += pub_count
            bucket['scheduledCount'] += sched_count
            bucket['readyCount'] += ready_count
            bucket['failedCount'] += fail_count
            bucket['totalJobs'] += len(asset_jobs)
            bucket['handles'].append(handle_entry)
            if asset_synced_iso and (not bucket['lastSyncedAt'] or asset_synced_iso > bucket['lastSyncedAt']):
                bucket['lastSyncedAt'] = asset_synced_iso
            if sync_status == 'ok' or bucket['syncStatus'] == 'disconnected':
                bucket['syncStatus'] = sync_status
                bucket['syncNote'] = sync_note

    total_published = sum(b['publishedCount'] for b in platform_buckets.values())
    total_views_all = sum(b['views'] for b in platform_buckets.values())

    platform_list = []
    for p in PLATFORMS:
        if platform and p != platform:
            continue
        b = platform_buckets[p]
        if not is_manager_or_above and b['handleCount'] == 0:
            continue
        b['shareOfPublishedPct'] = round((b['publishedCount'] / total_published) * 100) if total_published > 0 else 0
        b['shareOfViewsPct'] = round((b['views'] / total_views_all) * 100) if total_views_all > 0 else 0
        platform_list.append(b)

    category_list = []
    for cat in seen_cats:
        if category and cat != category:
            continue
        cat_jobs = jobs_by_category.get(cat, [])
        cat_pub = sum(1 for j in cat_jobs if j.status == 'Published')
        cat_sched = sum(1 for j in cat_jobs if j.status == 'Scheduled')
        cat_fail = sum(1 for j in cat_jobs if j.status == 'Failed')
        cat_views = sum(_safe_int((j.remote_metrics or {}).get('views')) for j in cat_jobs)
        cat_reach = sum(_safe_int((j.remote_metrics or {}).get('reach')) for j in cat_jobs)
        cat_eng = sum(
            _safe_int((j.remote_metrics or {}).get('likes'))
            + _safe_int((j.remote_metrics or {}).get('comments'))
            + _safe_int((j.remote_metrics or {}).get('shares'))
            for j in cat_jobs
        )
        plt_dist = {p: 0 for p in PLATFORMS}
        for j in cat_jobs:
            if j.platform in plt_dist:
                plt_dist[j.platform] += 1
        c_count = content_count_by_cat.get(cat, 0)
        category_list.append({
            'category': cat,
            'contentCount': c_count,
            'totalJobs': len(cat_jobs),
            'publishedCount': cat_pub,
            'scheduledCount': cat_sched,
            'failedCount': cat_fail,
            'views': cat_views,
            'reach': cat_reach,
            'engagements': cat_eng,
            'shareOfContentPct': round((c_count / total_contents_count) * 100) if total_contents_count > 0 else 0,
            'platformDistribution': plt_dist,
        })

    if start_date and parsed_end and parsed_end >= start_date:
        span = min(90, (parsed_end - start_date).days + 1)
        trend_start = parsed_end - timedelta(days=span - 1)
        trend_days = span
    else:
        trend_days = days if 0 < days <= 90 else 30
        trend_start = end_date - timedelta(days=trend_days - 1)
    daily_map = {}
    for offset in range(trend_days):
        d = trend_start + timedelta(days=offset)
        daily_map[d] = {
            'date': d.isoformat(),
            'label': d.strftime('%b %d'),
            'publishedCount': 0,
            'scheduledCount': 0,
            'followers': 0,
            'views': 0,
            'reach': 0,
        }

    for job in jobs:
        job_dt = job.scheduled_time or job.created_at
        if job_dt:
            d = timezone.localdate(job_dt)
            if d in daily_map:
                if job.status == 'Published':
                    daily_map[d]['publishedCount'] += 1
                elif job.status == 'Scheduled':
                    daily_map[d]['scheduledCount'] += 1

    for asset_snaps in snapshots_by_asset.values():
        for snap in asset_snaps:
            if snap.snapshot_date in daily_map:
                daily_map[snap.snapshot_date]['followers'] += snap.followers_count
                daily_map[snap.snapshot_date]['views'] += snap.total_views
                daily_map[snap.snapshot_date]['reach'] += snap.total_reach

    trend = list(daily_map.values())

    def _serialize_job_perf(j):
        rm = j.remote_metrics or {}
        return {
            'jobId': str(j.pk),
            'title': j.content.title,
            'category': j.content.category,
            'platform': j.platform,
            'assetName': j.asset.name,
            'assetHandle': j.asset.handle,
            'remotePostUrl': j.remote_post_url or '',
            'views': _safe_int(rm.get('views')),
            'reach': _safe_int(rm.get('reach')),
            'likes': _safe_int(rm.get('likes')),
            'comments': _safe_int(rm.get('comments')),
            'shares': _safe_int(rm.get('shares')),
            'watchMinutes': _safe_int(rm.get('watchMinutes')),
            'avgViewDurationSec': _safe_int(rm.get('avgViewDurationSec')),
            'retentionCurve': rm.get('retentionCurve') if isinstance(rm.get('retentionCurve'), list) else [],
            'publishedAt': (j.scheduled_time or j.updated_at).isoformat(),
        }

    published_only = [j for j in jobs if j.status == 'Published']
    published_only.sort(
        key=lambda j: (
            _safe_int((j.remote_metrics or {}).get('views')),
            _safe_int((j.remote_metrics or {}).get('likes')) + _safe_int((j.remote_metrics or {}).get('comments')),
            j.updated_at,
        ),
        reverse=True,
    )
    top_content = [_serialize_job_perf(j) for j in published_only[:10]]
    bottom_content = [_serialize_job_perf(j) for j in reversed(published_only[-5:])] if len(published_only) > 1 else []

    total_watch_minutes = sum(_safe_int((j.remote_metrics or {}).get('watchMinutes')) for j in published_only)
    if total_watch_minutes == 0:
        for asset in assets:
            snaps = snapshots_by_asset.get(asset.pk, [])
            latest = snaps[-1] if snaps else latest_ever.get(asset.pk)
            if latest and isinstance(latest.raw_metrics, dict):
                total_watch_minutes += _safe_int(latest.raw_metrics.get('watchMinutes30d'))

    durations = [_safe_int((j.remote_metrics or {}).get('avgViewDurationSec')) for j in published_only if _safe_int((j.remote_metrics or {}).get('avgViewDurationSec')) > 0]
    if not durations:
        for asset in assets:
            snaps = snapshots_by_asset.get(asset.pk, [])
            latest = snaps[-1] if snaps else latest_ever.get(asset.pk)
            if latest and isinstance(latest.raw_metrics, dict):
                d_val = _safe_int(latest.raw_metrics.get('avgViewDurationSec'))
                if d_val > 0:
                    durations.append(d_val)
    avg_view_duration_sec = round(sum(durations) / len(durations)) if durations else 0

    total_shares = sum(_safe_int((j.remote_metrics or {}).get('shares')) for j in published_only)
    if total_shares == 0:
        for asset in assets:
            snaps = snapshots_by_asset.get(asset.pk, [])
            latest = snaps[-1] if snaps else latest_ever.get(asset.pk)
            if latest and isinstance(latest.raw_metrics, dict):
                total_shares += _safe_int(latest.raw_metrics.get('shares30d'))

    pair_stats = defaultdict(lambda: {'views': 0, 'engagements': 0, 'count': 0})
    for j in published_only:
        rm = j.remote_metrics or {}
        key = (j.content.category, j.platform)
        pair_stats[key]['views'] += _safe_int(rm.get('views'))
        pair_stats[key]['engagements'] += _safe_int(rm.get('likes')) + _safe_int(rm.get('comments')) + _safe_int(rm.get('shares'))
        pair_stats[key]['count'] += 1

    best_pairs = [
        {
            'category': cat,
            'platform': plt,
            'views': vals['views'],
            'engagements': vals['engagements'],
            'publishedCount': vals['count'],
            'avgViewsPerPost': round(vals['views'] / vals['count']) if vals['count'] > 0 else 0,
        }
        for (cat, plt), vals in pair_stats.items()
    ]
    best_pairs.sort(key=lambda x: (x['avgViewsPerPost'], x['engagements'], x['publishedCount']), reverse=True)

    total_jobs_count = len(jobs)
    total_sched = sum(1 for j in jobs if j.status == 'Scheduled')
    total_ready = sum(1 for j in jobs if j.status == 'Ready')
    total_fail = sum(1 for j in jobs if j.status == 'Failed')
    completed_attempts = total_published + total_fail
    success_rate = round((total_published / completed_attempts) * 100) if completed_attempts > 0 else (100 if total_published > 0 else 0)

    return {
        'filters': {
            'days': days,
            'platform': platform or 'All',
            'category': category or 'All',
            'assetId': asset_id or 'All',
            'status': job_status or 'All',
            'startDate': start_date.isoformat() if start_date else '',
            'endDate': end_date.isoformat() if end_date else '',
            'availableCategories': seen_cats,
            'availablePlatforms': (
                list(PLATFORMS)
                if is_manager_or_above
                else [p for p in PLATFORMS if platform_buckets[p]['handleCount'] > 0]
            ),
            'availableHandles': available_handles,
        },
        'summary': {
            'totalFollowers': sum(b['followers'] for b in platform_list),
            'followerGain': sum(b['followerGain'] for b in platform_list),
            'totalViews': total_views_all,
            'viewsGain': sum(b['viewsGain'] for b in platform_list),
            'totalReach': sum(b['reach'] for b in platform_list),
            'totalEngagements': sum(b['engagements'] for b in platform_list),
            'totalWatchMinutes': total_watch_minutes,
            'avgViewDurationSec': avg_view_duration_sec,
            'totalShares': total_shares,
            'totalContents': total_contents_count,
            'totalJobs': total_jobs_count,
            'publishedJobs': total_published,
            'scheduledJobs': total_sched,
            'readyJobs': total_ready,
            'failedJobs': total_fail,
            'successRate': success_rate,
            'connectedAssets': sum(1 for a in assets if a.status == 'Connected'),
            'totalAssets': len(assets),
            'lastSyncedAt': last_synced_at.isoformat() if last_synced_at else None,
        },
        'platforms': platform_list,
        'categories': category_list,
        'trend': trend,
        'topContent': top_content,
        'bottomContent': bottom_content,
        'bestCategoryPlatforms': best_pairs[:6],
    }
