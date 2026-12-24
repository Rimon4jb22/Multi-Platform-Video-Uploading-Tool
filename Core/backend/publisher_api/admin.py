from django.contrib import admin
from .models import SocialAsset, TeamMember, ContentItem, PublishingJob

@admin.register(SocialAsset)
class SocialAssetAdmin(admin.ModelAdmin):
    exclude = ('encrypted_credentials',)
    list_display = ('name', 'platform', 'status', 'created_at')
    list_filter = ('platform', 'status')
    search_fields = ('name', 'handle')

@admin.register(TeamMember)
class TeamMemberAdmin(admin.ModelAdmin):
    exclude = ('password',)
    list_display = ('username', 'name', 'email', 'phone', 'role', 'is_active')
    list_filter = ('role', 'is_active')
    search_fields = ('username', 'name', 'email', 'phone')

@admin.register(ContentItem)
class ContentItemAdmin(admin.ModelAdmin):
    list_display = ('title', 'category', 'source_type', 'created_at')
    list_filter = ('category', 'source_type')
    search_fields = ('title', 'source_info')

@admin.register(PublishingJob)
class PublishingJobAdmin(admin.ModelAdmin):
    list_display = ('content', 'asset', 'platform', 'status', 'attempt', 'scheduled_time')
    list_filter = ('platform', 'status')
    search_fields = ('content__title', 'asset__name')
