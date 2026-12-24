from collections import defaultdict
from datetime import datetime, timedelta

from django.contrib.sessions.models import Session
from django.db.models import Q
from django.utils import timezone

from .analytics import _safe_int, parse_follower_count
from .models import PlatformApiConfig, PublishingJob, SocialAsset, TeamMember, WorkspaceSetting
from .permissions import get_role_level, has_min_role
from .tunnel import get_tunnel_status


def _job_metrics(job):
    metrics = job.remote_metrics if isinstance(job.remote_metrics, dict) else {}
    views = _safe_int(metrics.get('views'))
    reach = _safe_int(metrics.get('reach')) or views
    likes = _safe_int(metrics.get('likes'))
    comments = _safe_int(metrics.get('comments'))
    shares = _safe_int(metrics.get('shares'))
    engagements = likes + comments + shares
    return {
        'views': views,
        'reach': reach,
        'likes': likes,
        'comments': comments,
        'shares': shares,
        'engagements': engagements,
    }


def _job_effective_dt(job):
    return job.scheduled_time or job.created_at


def _serialize_job_row(job, can_retry=False, include_creator=True):
    metrics = _job_metrics(job)
    creator = job.content.created_by if job.content_id else None
    creator_role = creator.role if creator else ''
    return {
        'id': str(job.id),
        'contentId': str(job.content_id),
        'contentTitle': job.content.title if job.content_id else 'Untitled',
        'assetId': str(job.asset_id),
        'assetName': job.asset.name if job.asset_id else 'Unknown',
        'platform': job.platform,
        'status': job.status,
        'scheduledTime': job.scheduled_time.isoformat() if job.scheduled_time else None,
        'createdAt': job.created_at.isoformat() if job.created_at else None,
        'updatedAt': job.updated_at.isoformat() if job.updated_at else None,
        'videoAspectRatio': job.video_aspect_ratio or '',
        'lastError': job.last_error or '',
        'attempt': job.attempt,
        'maxAttempts': job.max_attempts,
        'remotePostUrl': job.remote_post_url or '',
        'canRetry': can_retry and job.status in ('Failed', 'Ready'),
        'creatorName': creator.name if (include_creator and creator) else '',
        'creatorRole': creator_role if (include_creator and creator) else '',
        'isSeniorJob': bool(creator and get_role_level(creator_role) > 3),
        **metrics,
    }


def _build_six_month_track_record(jobs, now):
    year = now.year
    month = now.month
    months = []
    for offset in range(5, -1, -1):
        m = month - offset
        y = year
        while m <= 0:
            m += 12
            y -= 1
        months.append((y, m, f'{y:04d}-{m:02d}'))

    buckets = {
        key: {
            'monthKey': key,
            'monthLabel': timezone.datetime(y, m, 1).strftime('%b %Y'),
            'totalJobs': 0,
            'published': 0,
            'scheduled': 0,
            'failed': 0,
            'views': 0,
            'reach': 0,
            'engagements': 0,
        }
        for y, m, key in months
    }

    for job in jobs:
        dt = _job_effective_dt(job)
        if not dt:
            continue
        key = timezone.localtime(dt).strftime('%Y-%m')
        if key not in buckets:
            continue
        b = buckets[key]
        b['totalJobs'] += 1
        if job.status == 'Published':
            b['published'] += 1
        elif job.status in ('Scheduled', 'Publishing', 'Ready'):
            b['scheduled'] += 1
        elif job.status == 'Failed':
            b['failed'] += 1
        m_vals = _job_metrics(job)
        b['views'] += m_vals['views']
        b['reach'] += m_vals['reach']
        b['engagements'] += m_vals['engagements']

    result = []
    for _, _, key in months:
        b = buckets[key]
        terminal = b['published'] + b['failed']
        b['successRate'] = round((b['published'] / terminal) * 100, 1) if terminal > 0 else 0.0
        result.append(b)
    return result


def _build_window_analytics(scoped_jobs, scoped_assets, cutoff, include_creator=True):
    window_jobs = [j for j in scoped_jobs if _job_effective_dt(j) >= cutoff]
    summary = {
        'postsCount': len(window_jobs),
        'publishedCount': 0,
        'failedCount': 0,
        'views': 0,
        'reach': 0,
        'engagements': 0,
    }
    asset_stats = {
        a.id: {
            'assetId': str(a.id),
            'assetName': a.name,
            'platform': a.platform,
            'status': a.status,
            'followers': a.followers_count or '0',
            'followersNum': parse_follower_count(a.followers_count),
            'postsCount': 0,
            'publishedCount': 0,
            'failedCount': 0,
            'views': 0,
            'reach': 0,
            'engagements': 0,
        }
        for a in scoped_assets
    }
    video_rows = []

    for job in window_jobs:
        m = _job_metrics(job)
        summary['views'] += m['views']
        summary['reach'] += m['reach']
        summary['engagements'] += m['engagements']
        if job.status == 'Published':
            summary['publishedCount'] += 1
        elif job.status == 'Failed':
            summary['failedCount'] += 1

        if job.asset_id in asset_stats:
            st = asset_stats[job.asset_id]
            st['postsCount'] += 1
            if job.status == 'Published':
                st['publishedCount'] += 1
            elif job.status == 'Failed':
                st['failedCount'] += 1
            st['views'] += m['views']
            st['reach'] += m['reach']
            st['engagements'] += m['engagements']

        if job.status == 'Published' or m['views'] > 0 or m['engagements'] > 0:
            creator = job.content.created_by if job.content_id else None
            video_rows.append({
                'jobId': str(job.id),
                'title': job.content.title if job.content_id else 'Untitled',
                'assetName': job.asset.name if job.asset_id else 'Unknown',
                'platform': job.platform,
                'status': job.status,
                'publishedAt': (_job_effective_dt(job)).isoformat(),
                'creatorName': creator.name if (include_creator and creator) else '',
                'creatorRole': creator.role if (include_creator and creator) else '',
                'remotePostUrl': job.remote_post_url or '',
                **m,
            })

    video_rows.sort(key=lambda r: (r['views'] + r['engagements'], r['publishedAt']), reverse=True)
    asset_list = sorted(
        asset_stats.values(),
        key=lambda a: (a['views'] + a['engagements'], a['postsCount']),
        reverse=True,
    )
    return {
        'summary': summary,
        'topVideos': video_rows[:10],
        'assetBreakdown': asset_list,
    }


def _build_team_performance(user, scoped_jobs, scoped_assets):
    level = get_role_level(user.role)
    if level < 2:
        return []

    member_stats = defaultdict(lambda: {
        'totalJobs': 0,
        'published': 0,
        'scheduled': 0,
        'failed': 0,
        'views': 0,
        'reach': 0,
        'engagements': 0,
    })

    for job in scoped_jobs:
        creator = job.content.created_by if job.content_id else None
        if not creator:
            continue
        if level == 2 and creator.role != 'Uploader':
            continue
        st = member_stats[creator.id]
        st['totalJobs'] += 1
        if job.status == 'Published':
            st['published'] += 1
        elif job.status in ('Scheduled', 'Publishing', 'Ready'):
            st['scheduled'] += 1
        elif job.status == 'Failed':
            st['failed'] += 1
        m = _job_metrics(job)
        st['views'] += m['views']
        st['reach'] += m['reach']
        st['engagements'] += m['engagements']

    if level == 2:
        candidate_members = TeamMember.objects.filter(
            is_active=True,
            role='Uploader',
        ).filter(
            Q(assigned_assets__in=scoped_assets) | Q(pk__in=list(member_stats.keys()))
        ).distinct()
    elif level == 3:
        candidate_members = TeamMember.objects.filter(is_active=True).filter(
            Q(role__in=('Uploader', 'Analyst', 'Executive'), assigned_assets__in=scoped_assets)
            | Q(pk__in=list(member_stats.keys()))
        ).distinct()
    else:
        candidate_members = TeamMember.objects.filter(is_active=True).order_by('name')

    rows = []
    for member in candidate_members:
        st = member_stats[member.id]
        terminal = st['published'] + st['failed']
        success_rate = round((st['published'] / terminal) * 100, 1) if terminal > 0 else 0.0
        rows.append({
            'memberId': str(member.id),
            'name': member.name,
            'username': member.username,
            'role': member.role,
            'roleLevel': get_role_level(member.role),
            'totalJobs': st['totalJobs'],
            'published': st['published'],
            'scheduled': st['scheduled'],
            'failed': st['failed'],
            'successRate': success_rate,
            'views': st['views'],
            'reach': st['reach'],
            'engagements': st['engagements'],
        })

    rows.sort(key=lambda r: (r['totalJobs'], r['views'], r['name']), reverse=True)
    return rows


def _build_system_health(user, all_assets, failed_jobs_list):
    if not has_min_role(user, 'Manager'):
        return None

    is_super_admin = has_min_role(user, 'Super Admin')
    platforms = ('Facebook', 'YouTube', 'TikTok', 'Instagram')
    saved_configs = {cfg.platform: cfg for cfg in PlatformApiConfig.objects.all()}
    oauth_gateway = []
    for platform in platforms:
        cfg = saved_configs.get(platform)
        configured = bool(cfg and cfg.client_id and cfg.encrypted_secrets)
        oauth_gateway.append({
            'platform': platform,
            'configured': configured,
            'hasClientId': bool(cfg and cfg.client_id),
        })

    attention_assets = [
        {
            'id': str(a.id),
            'name': a.name,
            'platform': a.platform,
            'status': a.status,
        }
        for a in all_assets
        if a.status in ('Reconnect', 'Disconnected')
    ]

    tunnel_state = get_tunnel_status()
    setting, _ = WorkspaceSetting.objects.get_or_create(pk=1)

    diagnostics = []
    if is_super_admin:
        missing_oauth = [item['platform'] for item in oauth_gateway if not item['configured']]
        if missing_oauth:
            diagnostics.append({
                'id': 'oauth-missing',
                'severity': 'warning',
                'area': 'OAuth Gateway',
                'title': f"OAuth credentials missing for {', '.join(missing_oauth)}",
                'detail': 'Users cannot connect or refresh channels on these platforms until Client ID & Secret are configured.',
                'targetPage': 'settings',
            })

        reconnect_assets = [a for a in attention_assets if a['status'] == 'Reconnect']
        if reconnect_assets:
            names = ', '.join(a['name'] for a in reconnect_assets[:4])
            extra = f' (+{len(reconnect_assets) - 4} more)' if len(reconnect_assets) > 4 else ''
            diagnostics.append({
                'id': 'assets-reconnect',
                'severity': 'critical',
                'area': 'Social Assets',
                'title': f'{len(reconnect_assets)} channel(s) require OAuth reconnect',
                'detail': f'Affected: {names}{extra}. Publishing to these channels will fail until re-authorized.',
                'targetPage': 'assets',
            })

        if failed_jobs_list:
            diagnostics.append({
                'id': 'failed-jobs',
                'severity': 'critical',
                'area': 'Publishing Queue',
                'title': f'{len(failed_jobs_list)} failed publishing job(s) need attention',
                'detail': failed_jobs_list[0].get('lastError') or 'Review failed jobs below and retry or inspect error logs.',
                'targetPage': 'library',
            })

        if not tunnel_state.get('active'):
            diagnostics.append({
                'id': 'tunnel-inactive',
                'severity': 'info',
                'area': 'HTTPS Tunnel',
                'title': 'Cloudflare HTTPS Tunnel is currently offline',
                'detail': 'Start the HTTPS tunnel from Settings when performing live OAuth callbacks.',
                'targetPage': 'settings',
            })

    return {
        'assets': {
            'total': len(all_assets),
            'connected': sum(1 for a in all_assets if a.status == 'Connected'),
            'reconnect': sum(1 for a in all_assets if a.status == 'Reconnect'),
            'disconnected': sum(1 for a in all_assets if a.status == 'Disconnected'),
            'attentionList': attention_assets,
        },
        'oauthGateway': oauth_gateway,
        'tunnel': {
            'active': bool(tunnel_state.get('active')),
            'publicUrl': tunnel_state.get('tunnelUrl') or '',
        },
        'workspace': {
            'retryTemporaryFailures': setting.retry_temporary_failures,
            'requireReview': setting.require_review,
            'autoPublish': setting.auto_publish,
            'enableSeoAndInstantPublish': setting.enable_seo_and_instant_publish,
        },
        'diagnostics': diagnostics,
    }


def _resolve_date_range(now, days=30, start_date_str='', end_date_str=''):
    local_now = timezone.localtime(now)
    max_days = 180
    min_start_dt = (local_now - timedelta(days=max_days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)

    start_dt = None
    end_dt = None
    if start_date_str:
        try:
            parsed = datetime.strptime(start_date_str, '%Y-%m-%d')
            start_dt = timezone.make_aware(parsed.replace(hour=0, minute=0, second=0, microsecond=0))
        except ValueError:
            start_dt = None
    if end_date_str:
        try:
            parsed = datetime.strptime(end_date_str, '%Y-%m-%d')
            end_dt = timezone.make_aware(parsed.replace(hour=23, minute=59, second=59, microsecond=999999))
        except ValueError:
            end_dt = None

    if start_dt and not end_dt:
        end_dt = local_now
    elif end_dt and not start_dt:
        bounded_days = max(1, min(days or 30, max_days))
        start_dt = (end_dt - timedelta(days=bounded_days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)
    elif not start_dt and not end_dt:
        bounded_days = max(1, min(days or 30, max_days))
        end_dt = local_now
        start_dt = (local_now - timedelta(days=bounded_days - 1)).replace(hour=0, minute=0, second=0, microsecond=0)

    if start_dt > end_dt:
        start_dt, end_dt = end_dt.replace(hour=0, minute=0, second=0, microsecond=0), start_dt.replace(hour=23, minute=59, second=59, microsecond=999999)
    if start_dt < min_start_dt:
        start_dt = min_start_dt

    effective_days = max(1, (end_dt.date() - start_dt.date()).days + 1)
    return start_dt, end_dt, start_dt.date().isoformat(), end_dt.date().isoformat(), effective_days


def _build_daily_publishing_history(jobs, start_dt, end_dt):
    buckets = {}
    for job in jobs:
        dt = _job_effective_dt(job)
        if not dt or dt < start_dt or dt > end_dt:
            continue
        local_dt = timezone.localtime(dt)
        day_key = local_dt.date().isoformat()
        if day_key not in buckets:
            buckets[day_key] = {
                'date': day_key,
                'dateLabel': local_dt.strftime('%b %d, %Y'),
                'totalJobs': 0,
                'published': 0,
                'scheduled': 0,
                'failed': 0,
                'views': 0,
                'reach': 0,
                'engagements': 0,
            }
        b = buckets[day_key]
        b['totalJobs'] += 1
        if job.status == 'Published':
            b['published'] += 1
        elif job.status in ('Scheduled', 'Publishing', 'Ready'):
            b['scheduled'] += 1
        elif job.status == 'Failed':
            b['failed'] += 1
        m_vals = _job_metrics(job)
        b['views'] += m_vals['views']
        b['reach'] += m_vals['reach']
        b['engagements'] += m_vals['engagements']

    rows = []
    for day_key in sorted(buckets.keys(), reverse=True):
        b = buckets[day_key]
        terminal = b['published'] + b['failed']
        b['successRate'] = round((b['published'] / terminal) * 100, 1) if terminal > 0 else 0.0
        rows.append(b)
    return rows


def _build_daily_team_performance(user, scoped_jobs, start_dt, end_dt):
    level = get_role_level(user.role)
    if level < 2:
        return []

    buckets = {}
    for job in scoped_jobs:
        dt = _job_effective_dt(job)
        if not dt or dt < start_dt or dt > end_dt:
            continue
        creator = job.content.created_by if job.content_id else None
        if not creator:
            continue
        if level == 2 and creator.role != 'Uploader':
            continue
        local_dt = timezone.localtime(dt)
        day_key = local_dt.date().isoformat()
        key = (day_key, creator.id)
        if key not in buckets:
            buckets[key] = {
                'date': day_key,
                'dateLabel': local_dt.strftime('%b %d, %Y'),
                'memberId': str(creator.id),
                'name': creator.name,
                'username': creator.username,
                'role': creator.role,
                'roleLevel': get_role_level(creator.role),
                'totalJobs': 0,
                'published': 0,
                'scheduled': 0,
                'failed': 0,
                'views': 0,
                'reach': 0,
                'engagements': 0,
            }
        b = buckets[key]
        b['totalJobs'] += 1
        if job.status == 'Published':
            b['published'] += 1
        elif job.status in ('Scheduled', 'Publishing', 'Ready'):
            b['scheduled'] += 1
        elif job.status == 'Failed':
            b['failed'] += 1
        m_vals = _job_metrics(job)
        b['views'] += m_vals['views']
        b['reach'] += m_vals['reach']
        b['engagements'] += m_vals['engagements']

    rows = list(buckets.values())
    for row in rows:
        terminal = row['published'] + row['failed']
        row['successRate'] = round((row['published'] / terminal) * 100, 1) if terminal > 0 else 0.0

    rows.sort(key=lambda r: (r['date'], r['reach'], r['totalJobs']), reverse=True)
    return rows


def _count_online_members(now, scoped_member_ids, current_user_id):
    online_ids = set()
    if current_user_id in scoped_member_ids:
        online_ids.add(current_user_id)
    try:
        for sess in Session.objects.filter(expire_date__gt=now).only('session_data'):
            try:
                data = sess.get_decoded()
            except Exception:
                continue
            mid = data.get('workspace_member_id')
            if mid and mid in scoped_member_ids:
                online_ids.add(mid)
    except Exception:
        pass
    return len(online_ids)


def build_overview_summary(
    user,
    days=30,
    start_date_str='',
    end_date_str='',
    team_days=None,
    team_start_str='',
    team_end_str='',
    history_days=None,
    history_start_str='',
    history_end_str='',
    self_days=7,
    self_start_str='',
    self_end_str='',
):
    now = timezone.now()
    start_dt, end_dt, range_start, range_end, effective_days = _resolve_date_range(
        now, days=days, start_date_str=start_date_str, end_date_str=end_date_str
    )
    t_start_dt, t_end_dt, t_range_start, t_range_end, t_effective_days = _resolve_date_range(
        now,
        days=team_days if team_days is not None else days,
        start_date_str=team_start_str or start_date_str,
        end_date_str=team_end_str or end_date_str,
    )
    h_start_dt, h_end_dt, h_range_start, h_range_end, h_effective_days = _resolve_date_range(
        now,
        days=history_days if history_days is not None else days,
        start_date_str=history_start_str or start_date_str,
        end_date_str=history_end_str or end_date_str,
    )
    s_start_dt, s_end_dt, s_range_start, s_range_end, s_effective_days = _resolve_date_range(
        now,
        days=self_days if self_days is not None else 7,
        start_date_str=self_start_str,
        end_date_str=self_end_str,
    )
    level = get_role_level(user.role)
    is_l1 = level == 1
    is_manager_plus = level >= 4

    _deferred_job_fields = (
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
    )
    if is_manager_plus:
        scoped_assets = list(SocialAsset.objects.all().order_by('platform', 'name'))
        scoped_jobs_qs = PublishingJob.objects.select_related('content', 'content__created_by', 'asset').defer(*_deferred_job_fields).order_by('-created_at')
        scope_name = 'workspace'
    else:
        scoped_assets = list(user.assigned_assets.all().order_by('platform', 'name'))
        scoped_jobs_qs = PublishingJob.objects.filter(
            asset__in=scoped_assets
        ).select_related('content', 'content__created_by', 'asset').defer(*_deferred_job_fields).order_by('-created_at')
        scope_name = 'personal' if is_l1 else 'assigned'

    scoped_jobs = list(scoped_jobs_qs)
    my_jobs = list(
        PublishingJob.objects.filter(content__created_by=user)
        .select_related('content', 'content__created_by', 'asset')
        .order_by('-created_at')
    )

    can_retry = level >= 2
    primary_jobs_for_kpis = my_jobs if is_l1 else scoped_jobs
    ranged_primary_jobs = [
        j for j in primary_jobs_for_kpis
        if _job_effective_dt(j) and start_dt <= _job_effective_dt(j) <= end_dt
    ]

    published_count = sum(1 for j in primary_jobs_for_kpis if j.status == 'Published')
    failed_count = sum(1 for j in primary_jobs_for_kpis if j.status == 'Failed')
    in_queue_count = sum(1 for j in primary_jobs_for_kpis if j.status in ('Scheduled', 'Publishing', 'Ready'))
    draft_count = sum(1 for j in primary_jobs_for_kpis if j.status == 'Draft')
    terminal_count = published_count + failed_count
    success_rate = round((published_count / terminal_count) * 100, 1) if terminal_count > 0 else 0.0

    cutoff_24h = now - timedelta(hours=24)
    cutoff_7d = now - timedelta(days=7)
    cutoff_30d = now - timedelta(days=30)
    next_24h = now + timedelta(hours=24)
    next_3d = now + timedelta(days=3)

    upcoming_24h_count = sum(
        1 for j in scoped_jobs
        if j.status == 'Scheduled' and j.scheduled_time and now <= j.scheduled_time <= next_24h
    )

    total_views_range = sum(_job_metrics(j)['views'] for j in ranged_primary_jobs)
    total_reach_range = sum(_job_metrics(j)['reach'] for j in ranged_primary_jobs)
    total_eng_range = sum(_job_metrics(j)['engagements'] for j in ranged_primary_jobs)
    avg_reach = round(total_reach_range / len(ranged_primary_jobs)) if ranged_primary_jobs else 0

    aspect_mix = defaultdict(int)
    for j in scoped_jobs:
        if j.video_aspect_ratio:
            aspect_mix[j.video_aspect_ratio] += 1

    team_count = None
    online_team_count = None
    scoped_member_ids = set()
    if level == 3:
        scoped_member_ids = set(
            TeamMember.objects.filter(is_active=True, role__in=('Uploader', 'Analyst', 'Executive')).values_list('id', flat=True)
        )
    elif level == 4:
        scoped_member_ids = set(
            TeamMember.objects.filter(is_active=True, role__in=('Uploader', 'Analyst', 'Executive', 'Manager')).values_list('id', flat=True)
        )
    elif level >= 5:
        scoped_member_ids = set(
            TeamMember.objects.filter(is_active=True).values_list('id', flat=True)
        )
    if level >= 3:
        team_count = len(scoped_member_ids)
        online_team_count = _count_online_members(now, scoped_member_ids, user.id)

    team_ranged_jobs = [
        j for j in scoped_jobs
        if _job_effective_dt(j) and t_start_dt <= _job_effective_dt(j) <= t_end_dt
    ]
    team_performance = _build_team_performance(user, team_ranged_jobs, scoped_assets)
    ranked_performers = sorted(
        [m for m in team_performance if m['totalJobs'] > 0 or m['reach'] > 0],
        key=lambda m: (m['reach'], m['totalJobs'], m['published']),
        reverse=True,
    )
    top_performer = ranked_performers[0] if (level >= 2 and ranked_performers) else None
    better_performers = ranked_performers[:3] if level >= 4 else []

    kpis = {
        'totalJobs': len(primary_jobs_for_kpis),
        'rangedJobs': len(ranged_primary_jobs),
        'publishedCount': published_count,
        'inQueueCount': in_queue_count,
        'failedCount': failed_count,
        'draftCount': draft_count,
        'successRate': success_rate,
        'upcoming24h': upcoming_24h_count,
        'totalViews30d': total_views_range,
        'totalReach30d': total_reach_range,
        'totalReach': total_reach_range,
        'avgReach': avg_reach,
        'totalEngagements30d': total_eng_range,
        'assignedAssetsCount': len(scoped_assets),
        'connectedAssetsCount': sum(1 for a in scoped_assets if a.status == 'Connected'),
        'reconnectAssetsCount': sum(1 for a in scoped_assets if a.status == 'Reconnect'),
        'disconnectedAssetsCount': sum(1 for a in scoped_assets if a.status == 'Disconnected'),
        'teamCount': team_count,
        'onlineTeamCount': online_team_count,
        'aspectRatioMix': dict(aspect_mix),
        'topPerformer': top_performer,
        'betterPerformers': better_performers,
    }

    my_last_jobs = [
        _serialize_job_row(j, can_retry=can_retry, include_creator=False)
        for j in my_jobs[:5]
    ]

    local_now = timezone.localtime(now)
    today_start = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff_7d_local = (local_now - timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
    cutoff_6m_local = (local_now - timedelta(days=179)).replace(hour=0, minute=0, second=0, microsecond=0)

    my_today_jobs = [j for j in my_jobs if j.created_at and timezone.localtime(j.created_at) >= today_start]
    my_7d_jobs = [j for j in my_jobs if j.created_at and timezone.localtime(j.created_at) >= cutoff_7d_local]
    my_6m_jobs = [j for j in my_jobs if j.created_at and timezone.localtime(j.created_at) >= cutoff_6m_local]

    self_summary = {
        'uploadedToday': len(my_today_jobs),
        'last7dTotal': len(my_7d_jobs),
        'last7dDailyAvg': round(len(my_7d_jobs) / 7, 1),
        'last6mTotal': len(my_6m_jobs),
        'last6mDailyAvg': round(len(my_6m_jobs) / 180, 2),
        'rejectedToday': sum(1 for j in my_today_jobs if j.status == 'Failed'),
        'rejected7d': sum(1 for j in my_7d_jobs if j.status == 'Failed'),
        'rejected6m': sum(1 for j in my_6m_jobs if j.status == 'Failed'),
        'rejectedTotal': sum(1 for j in my_jobs if j.status == 'Failed'),
    }
    daily_self_performance = _build_daily_publishing_history(my_jobs, s_start_dt, s_end_dt)

    track_record_jobs = my_jobs if is_l1 else scoped_jobs
    six_month_track_record = _build_six_month_track_record(track_record_jobs, now)
    daily_publishing_history = _build_daily_publishing_history(track_record_jobs, h_start_dt, h_end_dt)
    daily_team_performance = _build_daily_team_performance(user, scoped_jobs, t_start_dt, t_end_dt)

    asset_analytics = {
        'today': _build_window_analytics(scoped_jobs, scoped_assets, cutoff_24h, include_creator=not is_l1),
        'weekly': _build_window_analytics(scoped_jobs, scoped_assets, cutoff_7d, include_creator=not is_l1),
        'monthly': _build_window_analytics(scoped_jobs, scoped_assets, cutoff_30d, include_creator=not is_l1),
    }

    failed_source = my_jobs if is_l1 else scoped_jobs
    failed_jobs = [
        _serialize_job_row(j, can_retry=can_retry, include_creator=not is_l1)
        for j in failed_source
        if j.status == 'Failed'
    ][:20]

    upcoming_schedule = []
    if level >= 2:
        scheduled_future = [
            j for j in scoped_jobs
            if j.status == 'Scheduled' and j.scheduled_time and j.scheduled_time >= now
        ]
        scheduled_future.sort(key=lambda j: j.scheduled_time)
        upcoming_schedule = [
            _serialize_job_row(j, can_retry=False, include_creator=True)
            for j in scheduled_future[:10]
        ]

    coverage_alerts = []
    if level >= 3:
        scheduled_asset_ids_3d = {
            j.asset_id for j in scoped_jobs
            if j.status == 'Scheduled' and j.scheduled_time and now <= j.scheduled_time <= next_3d
        }
        coverage_alerts = [
            {
                'assetId': str(a.id),
                'assetName': a.name,
                'platform': a.platform,
                'status': a.status,
            }
            for a in scoped_assets
            if a.status == 'Connected' and a.id not in scheduled_asset_ids_3d
        ]

    system_health = _build_system_health(user, scoped_assets, failed_jobs)

    return {
        'role': user.role,
        'roleLevel': level,
        'scope': scope_name,
        'dateRange': {
            'days': effective_days,
            'startDate': range_start,
            'endDate': range_end,
            'maxDays': 180,
        },
        'teamDateRange': {
            'days': t_effective_days,
            'startDate': t_range_start,
            'endDate': t_range_end,
            'maxDays': 180,
        },
        'historyDateRange': {
            'days': h_effective_days,
            'startDate': h_range_start,
            'endDate': h_range_end,
            'maxDays': 180,
        },
        'selfDateRange': {
            'days': s_effective_days,
            'startDate': s_range_start,
            'endDate': s_range_end,
            'maxDays': 180,
        },
        'generatedAt': now.isoformat(),
        'kpis': kpis,
        'selfSummary': self_summary,
        'dailySelfPerformance': daily_self_performance,
        'myLastJobs': my_last_jobs,
        'sixMonthTrackRecord': six_month_track_record,
        'dailyPublishingHistory': daily_publishing_history,
        'dailyTeamPerformance': daily_team_performance,
        'assetAnalytics': asset_analytics,
        'failedJobs': failed_jobs,
        'upcomingSchedule': upcoming_schedule,
        'coverageAlerts': coverage_alerts,
        'teamPerformance': team_performance,
        'systemHealth': system_health,
    }
