from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    SocialAssetViewSet,
    TeamMemberViewSet,
    ContentItemViewSet,
    PublishingJobViewSet,
    WorkspaceSettingViewSet,
    auth_status,
    system_info,
    auth_me,
    auth_login,
    auth_logout,
    bootstrap_admin,
    platform_api_configs,
    oauth_callback_base_config,
    https_tunnel_control,
    export_platform_api_configs,
    import_platform_api_configs,
    start_platform_oauth,
    platform_oauth_callback,
    export_workspace_backup,
    restore_workspace_backup,
    purge_media_cache,
    analytics_summary,
    analytics_sync,
    overview_summary,
)

router = DefaultRouter()
router.register(r'assets', SocialAssetViewSet, basename='asset')
router.register(r'members', TeamMemberViewSet, basename='member')
router.register(r'content', ContentItemViewSet, basename='content')
router.register(r'jobs', PublishingJobViewSet, basename='job')
router.register(r'settings', WorkspaceSettingViewSet, basename='settings')

urlpatterns = [
    path('auth/status/', auth_status, name='auth-status'),
    path('system/', system_info, name='system-info'),
    path('auth/bootstrap/', bootstrap_admin, name='auth-bootstrap'),
    path('auth/login/', auth_login, name='auth-login'),
    path('auth/me/', auth_me, name='auth-me'),
    path('auth/logout/', auth_logout, name='auth-logout'),
    path('platform-configs/https-tunnel/', https_tunnel_control, name='platform-https-tunnel'),
    path('platform-configs/callback-base/', oauth_callback_base_config, name='platform-oauth-callback-base'),
    path('platform-configs/export/', export_platform_api_configs, name='platform-api-configs-export'),
    path('platform-configs/import/', import_platform_api_configs, name='platform-api-configs-import'),
    path('platform-configs/', platform_api_configs, name='platform-api-configs'),
    path('oauth/<str:platform>/start/', start_platform_oauth, name='platform-oauth-start'),
    path('oauth/<str:platform>/callback/', platform_oauth_callback, name='platform-oauth-callback'),
    path('admin/export-backup/', export_workspace_backup, name='export-backup'),
    path('admin/restore-backup/', restore_workspace_backup, name='restore-backup'),
    path('admin/purge-cache/', purge_media_cache, name='purge-cache'),
    path('analytics/summary/', analytics_summary, name='analytics-summary'),
    path('analytics/sync/', analytics_sync, name='analytics-sync'),
    path('overview/summary/', overview_summary, name='overview-summary'),
    path('', include(router.urls)),
]
