from rest_framework import serializers
from django.contrib.auth.hashers import make_password
from django.contrib.auth.password_validation import validate_password
from django.core.exceptions import ValidationError as DjangoValidationError
import json
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from .models import SocialAsset, TeamMember, ContentItem, ContentMediaVariant, PublishingJob, WorkspaceSetting
from .crypto import encrypt_text, load_encrypted_json
from .media_validation import MAX_MEDIA_BYTES, validate_video_upload


class JSONListField(serializers.ListField):
    def to_internal_value(self, data):
        if isinstance(data, list) and len(data) == 1 and isinstance(data[0], str):
            candidate = data[0].strip()
            if candidate.startswith('['):
                try:
                    data = json.loads(candidate)
                except json.JSONDecodeError:
                    raise serializers.ValidationError('Enter a valid JSON list.')
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError:
                raise serializers.ValidationError('Enter a valid JSON list.')
        return super().to_internal_value(data)


class JSONDataField(serializers.JSONField):
    def to_internal_value(self, data):
        if isinstance(data, str):
            try:
                data = json.loads(data)
            except json.JSONDecodeError:
                raise serializers.ValidationError('Enter valid JSON.')
        if not isinstance(data, dict):
            raise serializers.ValidationError('Enter a JSON object.')
        return super().to_internal_value(data)


class SocialAssetSerializer(serializers.ModelSerializer):
    id = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    followers = serializers.CharField(source='followers_count', required=False, allow_blank=True)
    connectedAt = serializers.DateTimeField(source='created_at', read_only=True)
    icon = serializers.SerializerMethodField()
    hasCredentials = serializers.SerializerMethodField()
    apiCredentials = serializers.JSONField(write_only=True, required=False)

    def validate_apiCredentials(self, value):
        if not isinstance(value, dict) or any(not isinstance(key, str) or not isinstance(item, str) for key, item in value.items()):
            raise serializers.ValidationError('Credentials must be an object with text values.')
        return value

    def get_icon(self, obj):
        return {'Facebook': 'f', 'YouTube': '▶', 'TikTok': '♪', 'Instagram': '◎'}.get(obj.platform, '')

    def get_hasCredentials(self, obj):
        values = load_encrypted_json(obj.encrypted_credentials)
        return any(str(value).strip() for value in values.values())

    def create(self, validated_data):
        credentials = validated_data.pop('apiCredentials', {})
        validated_data['encrypted_credentials'] = encrypt_text(json.dumps(credentials)) if credentials else ''
        return super().create(validated_data)

    def update(self, instance, validated_data):
        credentials = validated_data.pop('apiCredentials', None)
        if credentials:
            saved = load_encrypted_json(instance.encrypted_credentials)
            saved.update({key: value for key, value in credentials.items() if str(value).strip()})
            instance.encrypted_credentials = encrypt_text(json.dumps(saved))
        return super().update(instance, validated_data)

    class Meta:
        model = SocialAsset
        fields = ['id', 'platform', 'name', 'handle', 'status', 'followers', 'icon', 'connectedAt', 'hasCredentials', 'apiCredentials']


class TeamMemberSerializer(serializers.ModelSerializer):
    id = serializers.CharField(read_only=True)
    username = serializers.CharField(max_length=150)
    email = serializers.EmailField(required=False, allow_blank=True, allow_null=True)
    phone = serializers.CharField(max_length=30, required=True, allow_blank=False)
    empId = serializers.CharField(source='emp_id', required=False, allow_blank=True)
    assignedAssetIds = serializers.PrimaryKeyRelatedField(
        many=True, queryset=SocialAsset.objects.all(), source='assigned_assets', required=False
    )
    moduleAccess = serializers.JSONField(source='module_access', required=False)
    status = serializers.SerializerMethodField()
    avatar = serializers.SerializerMethodField()
    lastActive = serializers.SerializerMethodField()
    password = serializers.CharField(write_only=True, required=False, allow_blank=False)
    secondPassword = serializers.CharField(write_only=True, required=False, allow_blank=True)
    clearSecondPassword = serializers.BooleanField(write_only=True, required=False, default=False)
    hasSecondPassword = serializers.SerializerMethodField()

    def get_hasSecondPassword(self, obj):
        return bool(obj.role == 'Super Admin' and obj.second_password)

    def get_status(self, obj):
        return 'Active' if obj.is_active else 'Inactive'

    def get_avatar(self, obj):
        return ''.join(part[0] for part in obj.name.split()[:2]).upper()

    def get_lastActive(self, obj):
        return 'Active now' if obj.is_active else 'Inactive'

    def validate_username(self, value):
        value = value.strip().lower()
        query = TeamMember.objects.filter(username__iexact=value)
        if self.instance:
            query = query.exclude(pk=self.instance.pk)
        if not value or query.exists():
            raise serializers.ValidationError('Choose a username that is not already in use.')
        return value

    def validate_email(self, value):
        value = value.strip().lower() if value else ''
        if not value:
            return None
        query = TeamMember.objects.filter(email__iexact=value)
        if self.instance:
            query = query.exclude(pk=self.instance.pk)
        if query.exists():
            raise serializers.ValidationError('That email address is already assigned to another user.')
        return value

    def validate_moduleAccess(self, value):
        if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
            raise serializers.ValidationError('Module access must be a list of module IDs.')
        if len(value) > 50 or len(set(value)) != len(value):
            raise serializers.ValidationError('Module access contains duplicates or too many module IDs.')
        return [item.strip().lower() for item in value]

    def _validate_raw_password(self, value):
        if not isinstance(value, str) or not value.strip():
            raise serializers.ValidationError('Password cannot be empty or whitespace.')
        if len(value) < 10:
            raise serializers.ValidationError('Use at least 10 characters.')
        try:
            validate_password(value)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages))
        return value

    def create(self, validated_data):
        raw_password = validated_data.pop('password', None)
        raw_second_password = validated_data.pop('secondPassword', '')
        validated_data.pop('clearSecondPassword', False)
        if not raw_password:
            raise serializers.ValidationError({'password': 'A password is required for a new member.'})
        validated_data['password'] = make_password(raw_password)
        if raw_second_password:
            if validated_data.get('role', 'Uploader') != 'Super Admin':
                raise serializers.ValidationError({'secondPassword': 'Only Super Admin accounts can use a second password.'})
            validated_data['second_password'] = make_password(raw_second_password)
        return super().create(validated_data)

    def validate_password(self, value):
        return self._validate_raw_password(value)

    def validate_secondPassword(self, value):
        if value is None or value == '':
            return ''
        if not isinstance(value, str) or not value.strip():
            raise serializers.ValidationError('Second password cannot be empty or whitespace.')
        if len(value) < 5:
            raise serializers.ValidationError('Use at least 5 characters for the second password.')
        return value

    def update(self, instance, validated_data):
        raw_password = validated_data.pop('password', None)
        raw_second_password = validated_data.pop('secondPassword', '')
        clear_second_password = validated_data.pop('clearSecondPassword', False)
        target_role = validated_data.get('role', instance.role)
        if raw_password:
            validated_data['password'] = make_password(raw_password)
        if target_role != 'Super Admin':
            if raw_second_password:
                raise serializers.ValidationError({'secondPassword': 'Only Super Admin accounts can use a second password.'})
            validated_data['second_password'] = ''
        elif clear_second_password:
            validated_data['second_password'] = ''
        elif raw_second_password:
            validated_data['second_password'] = make_password(raw_second_password)
        return super().update(instance, validated_data)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if user:
            role = getattr(user, 'role', None)
            if role == 'Executive' and instance.role in ('Manager', 'Super Admin'):
                data['assignedAssetIds'] = []
            elif role == 'Manager' and instance.role == 'Super Admin':
                data['assignedAssetIds'] = []
        return data

    class Meta:
        model = TeamMember
        fields = ['id', 'name', 'username', 'email', 'phone', 'empId', 'role', 'assignedAssetIds', 'moduleAccess', 'status', 'avatar', 'lastActive', 'password', 'hasSecondPassword', 'secondPassword', 'clearSecondPassword']


class PublishingJobSerializer(serializers.ModelSerializer):
    id = serializers.CharField(read_only=True)
    contentId = serializers.CharField(source='content_id', read_only=True)
    contentTitle = serializers.CharField(source='content.title', read_only=True)
    contentCategory = serializers.CharField(source='content.category', read_only=True)
    contentStatus = serializers.CharField(source='content.status', read_only=True)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)
    assetId = serializers.CharField(source='asset_id', read_only=True)
    assetName = serializers.CharField(source='asset.name', read_only=True)
    maxAttempts = serializers.IntegerField(source='max_attempts', read_only=True)
    scheduledTime = serializers.SerializerMethodField()
    lastError = serializers.CharField(source='last_error', read_only=True)
    workerThread = serializers.CharField(source='worker_thread', read_only=True)
    executionLogs = serializers.JSONField(source='execution_logs', read_only=True)
    publishedUrl = serializers.CharField(source='remote_post_url', read_only=True)
    videoVariantId = serializers.CharField(source='video_variant_id', read_only=True, allow_null=True)
    thumbnailVariantId = serializers.CharField(source='thumbnail_variant_id', read_only=True, allow_null=True)
    videoAspectRatio = serializers.CharField(source='video_aspect_ratio', read_only=True)

    def get_scheduledTime(self, obj):
        if obj.scheduled_time:
            return obj.scheduled_time.isoformat()
        return 'Ready when platform connection is available' if obj.status == 'Ready' else 'Draft'

    class Meta:
        model = PublishingJob
        fields = ['id', 'contentId', 'contentTitle', 'contentCategory', 'contentStatus', 'createdAt', 'assetId', 'assetName', 'platform', 'caption', 'scheduledTime', 'status', 'progress', 'attempt', 'maxAttempts', 'lastError', 'workerThread', 'executionLogs', 'publishedUrl', 'videoVariantId', 'thumbnailVariantId', 'videoAspectRatio']


class ContentMediaVariantSerializer(serializers.ModelSerializer):
    id = serializers.CharField(read_only=True)
    mediaKind = serializers.CharField(source='media_kind', read_only=True)
    aspectRatio = serializers.CharField(source='aspect_ratio', read_only=True)
    fileName = serializers.CharField(source='original_name', read_only=True)
    processingStatus = serializers.CharField(source='processing_status', read_only=True)
    processingError = serializers.CharField(source='processing_error', read_only=True)

    class Meta:
        model = ContentMediaVariant
        fields = ['id', 'mediaKind', 'aspectRatio', 'fileName', 'width', 'height', 'processingStatus', 'processingError']


class ContentItemSerializer(serializers.ModelSerializer):
    jobs = serializers.SerializerMethodField()
    mediaVariants = ContentMediaVariantSerializer(source='media_variants', many=True, read_only=True)
    id = serializers.CharField(read_only=True)
    status = serializers.CharField(read_only=True)
    createdAt = serializers.DateTimeField(source='created_at', read_only=True)
    createdBy = serializers.CharField(source='created_by.name', read_only=True, allow_null=True)
    sourceType = serializers.CharField(source='source_type', required=False)
    sourceInfo = serializers.CharField(source='source_info', required=False, allow_blank=True)
    verticalVideoName = serializers.SerializerMethodField()
    verticalThumbName = serializers.SerializerMethodField()
    youtubeVideoName = serializers.SerializerMethodField()
    youtubeThumbName = serializers.SerializerMethodField()
    selectedAssetIds = JSONListField(child=serializers.CharField(), source='selected_asset_ids', required=False)
    dateDisplay = serializers.CharField(source='date_display', required=False, allow_blank=True)
    assetCaptions = JSONDataField(source='asset_captions', required=False)
    assetFirstComments = JSONDataField(source='asset_first_comments', required=False)
    ytMetadata = JSONDataField(source='yt_metadata', required=False)
    verticalVideo = serializers.FileField(source='vertical_video', required=False, allow_null=True, write_only=True)
    verticalThumb = serializers.ImageField(source='vertical_thumb', required=False, allow_null=True, write_only=True)
    youtubeVideo = serializers.FileField(source='youtube_video', required=False, allow_null=True, write_only=True)
    youtubeThumb = serializers.ImageField(source='youtube_thumb', required=False, allow_null=True, write_only=True)

    def get_jobs(self, obj):
        from .permissions import has_min_role
        jobs = list(obj.jobs.all())
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if user and getattr(user, 'is_active', False) and not has_min_role(user, 'Manager'):
            if user.role == 'Uploader':
                jobs = [j for j in jobs if obj.created_by_id == user.pk]
            else:
                allowed_ids = getattr(self, '_allowed_asset_ids', None)
                if allowed_ids is None:
                    allowed_ids = set(user.assigned_assets.values_list('pk', flat=True))
                    self._allowed_asset_ids = allowed_ids
                jobs = [j for j in jobs if j.asset_id in allowed_ids]
        return PublishingJobSerializer(jobs, many=True, context=self.context).data

    def validate(self, attrs):
        video_dimensions = {}
        for field_name in ('vertical_video', 'vertical_thumb', 'youtube_video', 'youtube_thumb'):
            upload = attrs.get(field_name)
            if not upload:
                continue
            if upload.size <= 0:
                raise serializers.ValidationError({field_name: 'The selected file is empty.'})
            if upload.size > MAX_MEDIA_BYTES:
                raise serializers.ValidationError({field_name: 'Files must be smaller than 2 GB.'})
            if field_name in ('vertical_video', 'youtube_video'):
                try:
                    _, width, height = validate_video_upload(upload)
                    video_dimensions[field_name] = (width, height)
                except serializers.ValidationError as error:
                    raise serializers.ValidationError({field_name: error.detail}) from error

        from .media_validation import (
            classify_media_aspect,
            has_portrait_thumbnail_for_landscape_video,
            validate_image_upload,
        )

        request = self.context.get('request')

        for slot in ('vertical', 'youtube'):
            video_field, thumbnail_field = f'{slot}_video', f'{slot}_thumb'
            video = attrs.get(video_field) or getattr(self.instance, video_field, None)
            thumbnail = attrs.get(thumbnail_field) or getattr(self.instance, thumbnail_field, None)
            if request and request.data.get(f'remove{slot.title()}Video') == '1':
                video = None
            if request and request.data.get(f'remove{slot.title()}Thumb') == '1':
                thumbnail = None
            if not video or not thumbnail:
                continue

            if video_field in video_dimensions:
                video_width, video_height = video_dimensions[video_field]
            else:
                was_closed = bool(getattr(video, 'closed', False))
                try:
                    video.open('rb')
                    _, video_width, video_height = validate_video_upload(video)
                except serializers.ValidationError as error:
                    raise serializers.ValidationError({video_field: error.detail}) from error
                finally:
                    if was_closed:
                        video.close()

            try:
                thumbnail_width, thumbnail_height, _ = validate_image_upload(thumbnail)
            except serializers.ValidationError as error:
                raise serializers.ValidationError({thumbnail_field: error.detail}) from error

            if has_portrait_thumbnail_for_landscape_video(
                classify_media_aspect(video_width, video_height),
                classify_media_aspect(thumbnail_width, thumbnail_height),
            ):
                raise serializers.ValidationError({
                    thumbnail_field: 'A portrait (9:16) thumbnail cannot be used with a landscape (16:9) video.'
                })
        return attrs

    def get_verticalVideoName(self, obj):
        return obj.vertical_video.name.rsplit('/', 1)[-1] if obj.vertical_video else ''

    def get_verticalThumbName(self, obj):
        return obj.vertical_thumb.name.rsplit('/', 1)[-1] if obj.vertical_thumb else ''

    def get_youtubeVideoName(self, obj):
        return obj.youtube_video.name.rsplit('/', 1)[-1] if obj.youtube_video else ''

    def get_youtubeThumbName(self, obj):
        return obj.youtube_thumb.name.rsplit('/', 1)[-1] if obj.youtube_thumb else ''

    class Meta:
        model = ContentItem
        fields = ['id', 'title', 'category', 'createdAt', 'createdBy', 'sourceType', 'sourceInfo', 'verticalVideoName', 'verticalThumbName', 'youtubeVideoName', 'youtubeThumbName', 'selectedAssetIds', 'platforms', 'status', 'dateDisplay', 'assetCaptions', 'assetFirstComments', 'ytMetadata', 'jobs', 'mediaVariants', 'verticalVideo', 'verticalThumb', 'youtubeVideo', 'youtubeThumb']


class WorkspaceSettingSerializer(serializers.ModelSerializer):
    workspaceName = serializers.CharField(source='workspace_name')
    defaultCategory = serializers.CharField(source='default_category')
    requireReview = serializers.BooleanField(source='require_review', read_only=True)
    retryTemporaryFailures = serializers.BooleanField(source='retry_temporary_failures')
    notifyOnFailure = serializers.BooleanField(source='notify_on_failure')
    autoPublish = serializers.BooleanField(source='auto_publish')
    enableOnlineVideoUrl = serializers.BooleanField(source='enable_online_video_url', required=False)
    enableSeoAndInstantPublish = serializers.BooleanField(source='enable_seo_and_instant_publish', required=False)
    contentCategories = serializers.ListField(
        child=serializers.CharField(max_length=80),
        source='content_categories',
        required=False,
    )

    def validate_workspaceName(self, value):
        cleaned = str(value or '').strip()
        if not cleaned:
            raise serializers.ValidationError('Software brand name cannot be empty.')
        return cleaned

    def validate_contentCategories(self, value):
        cleaned = ['News Media']
        seen = {'news media'}
        for item in value:
            name = item.strip()
            if not name:
                continue
            key = name.lower()
            if key not in seen:
                seen.add(key)
                cleaned.append(name)
        return cleaned

    def validate(self, attrs):
        categories = attrs.get('content_categories')
        if categories is not None and 'default_category' in attrs:
            if attrs['default_category'] not in categories:
                attrs['default_category'] = 'News Media'
        return attrs

    def validate_timezone(self, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, TypeError, ValueError):
            raise serializers.ValidationError('Choose a valid IANA timezone.')
        return value

    class Meta:
        model = WorkspaceSetting
        fields = ['workspaceName', 'timezone', 'defaultCategory', 'requireReview', 'retryTemporaryFailures', 'notifyOnFailure', 'autoPublish', 'enableOnlineVideoUrl', 'enableSeoAndInstantPublish', 'contentCategories']


class OAuthCallbackBaseUrlSerializer(serializers.Serializer):
    callbackBaseUrl = serializers.CharField(allow_blank=True, max_length=255, trim_whitespace=True)

    def validate_callbackBaseUrl(self, value):
        value = value.strip().rstrip('/')
        if not value:
            return ''
        parsed = urlparse(value)
        if (
            parsed.scheme.lower() != 'https'
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or parsed.path not in ('', '/')
            or parsed.query
            or parsed.fragment
        ):
            raise serializers.ValidationError(
                'Enter an HTTPS domain origin only, for example https://oauth.example.com.'
            )
        try:
            parsed.port
        except ValueError:
            raise serializers.ValidationError('Enter a valid HTTPS domain and port.')
        return f'https://{parsed.netloc}'
