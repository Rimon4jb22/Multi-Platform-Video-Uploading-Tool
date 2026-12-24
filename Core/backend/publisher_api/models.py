from django.db import models, transaction


def content_media_upload_to(instance, filename):
    return (
        f'content/{instance.content_id}/'
        f'{instance.media_kind}/{instance.aspect_ratio}/{filename}'
    )

class SocialAsset(models.Model):
    PLATFORM_CHOICES = [
        ('Facebook', 'Facebook'),
        ('YouTube', 'YouTube'),
        ('TikTok', 'TikTok'),
        ('Instagram', 'Instagram'),
    ]
    STATUS_CHOICES = [
        ('Connected', 'Connected'),
        ('Reconnect', 'Reconnect'),
        ('Disconnected', 'Disconnected'),
    ]

    platform = models.CharField(max_length=20, choices=PLATFORM_CHOICES)
    name = models.CharField(max_length=150)
    handle = models.CharField(max_length=150, blank=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Disconnected')
    followers_count = models.CharField(max_length=50, blank=True)
    encrypted_credentials = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.name} ({self.platform})"


class TeamMember(models.Model):
    ROLE_CHOICES = [
        ('Uploader', 'Uploader'),
        ('Analyst', 'Analyst'),
        ('Executive', 'Executive'),
        ('Manager', 'Manager'),
        ('Super Admin', 'Super Admin'),
    ]

    name = models.CharField(max_length=120)
    username = models.CharField(max_length=150, unique=True)
    email = models.EmailField(unique=True, blank=True, null=True)
    phone = models.CharField(max_length=30)
    emp_id = models.CharField(max_length=50, blank=True)
    password = models.CharField(max_length=128, blank=True)
    second_password = models.CharField(max_length=128, blank=True)
    role = models.CharField(max_length=20, choices=ROLE_CHOICES, default='Uploader')
    module_access = models.JSONField(default=list, blank=True)
    assigned_assets = models.ManyToManyField(SocialAsset, blank=True, related_name='assigned_members')
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.name} - {self.role}"


class ContentItem(models.Model):
    title = models.CharField(max_length=255)
    category = models.CharField(max_length=80, default='News Media')
    source_type = models.CharField(max_length=20, default='local')
    source_info = models.TextField(blank=True)
    vertical_video = models.FileField(upload_to='videos/vertical/', null=True, blank=True)
    vertical_thumb = models.ImageField(upload_to='thumbs/vertical/', null=True, blank=True)
    youtube_video = models.FileField(upload_to='videos/youtube/', null=True, blank=True)
    youtube_thumb = models.ImageField(upload_to='thumbs/youtube/', null=True, blank=True)
    created_by = models.ForeignKey(TeamMember, on_delete=models.SET_NULL, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    asset_captions = models.JSONField(default=dict, blank=True)
    asset_first_comments = models.JSONField(default=dict, blank=True)
    yt_metadata = models.JSONField(default=dict, blank=True)
    selected_asset_ids = models.JSONField(default=list, blank=True)
    platforms = models.JSONField(default=list, blank=True)
    status = models.CharField(max_length=32, default='Draft', db_index=True)
    date_display = models.CharField(max_length=100, blank=True)

    def __str__(self):
        return self.title

    def delete(self, *args, **kwargs):
        media = [self.vertical_video, self.vertical_thumb, self.youtube_video, self.youtube_thumb]
        variants = list(self.media_variants.all())
        to_delete = [
            (file_field.storage, file_field.name)
            for file_field in media
            if file_field and file_field.name
        ] + [
            (variant.file.storage, variant.file.name)
            for variant in variants
            if variant.file and variant.file.name
        ]
        super().delete(*args, **kwargs)
        if to_delete:
            transaction.on_commit(
                lambda items=to_delete: [storage.delete(name) for storage, name in items]
            )


class ContentMediaVariant(models.Model):
    KIND_CHOICES = [
        ('video', 'Video'),
        ('thumbnail', 'Thumbnail'),
    ]
    ASPECT_CHOICES = [
        ('square', '1:1'),
        ('portrait', '9:16'),
        ('landscape', '16:9'),
    ]
    PROCESSING_CHOICES = [
        ('Pending', 'Pending'),
        ('Processing', 'Processing'),
        ('Ready', 'Ready'),
        ('Failed', 'Failed'),
    ]

    content = models.ForeignKey(
        ContentItem, on_delete=models.CASCADE, related_name='media_variants'
    )
    media_kind = models.CharField(max_length=16, choices=KIND_CHOICES)
    aspect_ratio = models.CharField(max_length=16, choices=ASPECT_CHOICES)
    file = models.FileField(upload_to=content_media_upload_to)
    original_name = models.CharField(max_length=255)
    width = models.PositiveIntegerField()
    height = models.PositiveIntegerField()
    sha256 = models.CharField(max_length=64, blank=True)
    processing_status = models.CharField(
        max_length=16, choices=PROCESSING_CHOICES, default='Pending'
    )
    processing_error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f'{self.original_name} ({self.aspect_ratio}, {self.media_kind})'


class PublishingJob(models.Model):
    STATUS_CHOICES = [
        ('Ready', 'Ready'),
        ('Scheduled', 'Scheduled'),
        ('Publishing', 'Publishing'),
        ('Published', 'Published'),
        ('Failed', 'Failed'),
        ('Draft', 'Draft'),
    ]

    content = models.ForeignKey(ContentItem, on_delete=models.CASCADE, related_name='jobs')
    asset = models.ForeignKey(SocialAsset, on_delete=models.CASCADE, related_name='publishing_jobs')
    video_variant = models.ForeignKey(
        ContentMediaVariant, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='video_jobs'
    )
    thumbnail_variant = models.ForeignKey(
        ContentMediaVariant, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='thumbnail_jobs'
    )
    video_aspect_ratio = models.CharField(max_length=20, blank=True, default='')
    platform = models.CharField(max_length=20)
    caption = models.TextField(blank=True)
    scheduled_time = models.DateTimeField(null=True, blank=True, db_index=True)
    status = models.CharField(max_length=20, choices=STATUS_CHOICES, default='Scheduled', db_index=True)
    progress = models.IntegerField(default=0)
    attempt = models.IntegerField(default=0)
    max_attempts = models.IntegerField(default=3)
    worker_thread = models.CharField(max_length=100, blank=True)
    last_error = models.TextField(blank=True, null=True)
    execution_logs = models.JSONField(default=list, blank=True)
    remote_post_url = models.URLField(blank=True, null=True)
    remote_metrics = models.JSONField(default=dict, blank=True)
    metrics_synced_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True, db_index=True)

    class Meta:
        indexes = [
            models.Index(fields=['status', 'scheduled_time'], name='pubjob_status_sched_idx'),
            models.Index(fields=['asset', 'status'], name='pubjob_asset_status_idx'),
        ]

    def __str__(self):
        return f"{self.content.title} -> {self.asset.name} [{self.status}]"


class AssetMetricSnapshot(models.Model):
    asset = models.ForeignKey(
        SocialAsset, on_delete=models.CASCADE, related_name='metric_snapshots'
    )
    snapshot_date = models.DateField()
    followers_count = models.BigIntegerField(default=0)
    total_views = models.BigIntegerField(default=0)
    total_reach = models.BigIntegerField(default=0)
    total_engagements = models.BigIntegerField(default=0)
    published_count = models.IntegerField(default=0)
    sync_status = models.CharField(max_length=32, default='ok')
    sync_note = models.TextField(blank=True)
    raw_metrics = models.JSONField(default=dict, blank=True)
    captured_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = [('asset', 'snapshot_date')]
        ordering = ['snapshot_date', 'asset_id']

    def __str__(self):
        return f"{self.asset.name} ({self.snapshot_date})"


def default_content_categories():
    return ['News Media', 'Funny Content', 'Business Content', 'General Content']


class WorkspaceSetting(models.Model):
    workspace_name = models.CharField(max_length=150, default='MPVUT')
    timezone = models.CharField(max_length=100, default='Asia/Dhaka')
    default_category = models.CharField(max_length=80, default='News Media')
    require_review = models.BooleanField(default=False)
    retry_temporary_failures = models.BooleanField(default=True)
    notify_on_failure = models.BooleanField(default=True)
    auto_publish = models.BooleanField(default=False)
    enable_online_video_url = models.BooleanField(default=False)
    enable_seo_and_instant_publish = models.BooleanField(default=False)
    content_categories = models.JSONField(default=default_content_categories)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.workspace_name


class PlatformApiConfig(models.Model):
    PLATFORM_CHOICES = [(name, name) for name in ('Facebook', 'YouTube', 'TikTok', 'Instagram')]
    platform = models.CharField(max_length=20, choices=PLATFORM_CHOICES, unique=True)
    client_id = models.CharField(max_length=255, blank=True)
    encrypted_secrets = models.TextField(blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'{self.platform} developer app'


class OAuthCallbackConfig(models.Model):
    callback_base_url = models.CharField(max_length=255, blank=True, null=True, default=None)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return 'OAuth callback base configuration'
