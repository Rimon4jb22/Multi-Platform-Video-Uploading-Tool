
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = []

    operations = [
        migrations.CreateModel(
            name='SocialAsset',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('platform', models.CharField(choices=[('Facebook', 'Facebook'), ('YouTube', 'YouTube'), ('TikTok', 'TikTok'), ('Instagram', 'Instagram')], max_length=20)),
                ('name', models.CharField(max_length=150)),
                ('handle', models.CharField(blank=True, max_length=150)),
                ('status', models.CharField(choices=[('Connected', 'Connected'), ('Reconnect', 'Reconnect'), ('Disconnected', 'Disconnected')], default='Connected', max_length=20)),
                ('followers_count', models.CharField(blank=True, max_length=50)),
                ('credentials', models.JSONField(blank=True, default=dict)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
        ),
        migrations.CreateModel(
            name='TeamMember',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(max_length=120)),
                ('email', models.EmailField(max_length=254, unique=True)),
                ('phone', models.CharField(max_length=30)),
                ('emp_id', models.CharField(blank=True, max_length=50)),
                ('password', models.CharField(max_length=128)),
                ('role', models.CharField(choices=[('Admin', 'Admin'), ('Publisher', 'Publisher'), ('Editor', 'Editor'), ('Analyst', 'Analyst')], default='Publisher', max_length=20)),
                ('is_active', models.BooleanField(default=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('assigned_assets', models.ManyToManyField(blank=True, related_name='assigned_members', to='publisher_api.socialasset')),
            ],
        ),
        migrations.CreateModel(
            name='ContentItem',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('title', models.CharField(max_length=255)),
                ('category', models.CharField(choices=[('News Content', 'News Content'), ('Funny Content', 'Funny Content'), ('Business Content', 'Business Content'), ('General Content', 'General Content')], default='News Content', max_length=30)),
                ('source_type', models.CharField(default='local', max_length=20)),
                ('source_info', models.TextField(blank=True)),
                ('vertical_video', models.FileField(blank=True, null=True, upload_to='videos/vertical/')),
                ('vertical_thumb', models.ImageField(blank=True, null=True, upload_to='thumbs/vertical/')),
                ('youtube_video', models.FileField(blank=True, null=True, upload_to='videos/youtube/')),
                ('youtube_thumb', models.ImageField(blank=True, null=True, upload_to='thumbs/youtube/')),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('asset_captions', models.JSONField(blank=True, default=dict)),
                ('yt_metadata', models.JSONField(blank=True, default=dict)),
                ('created_by', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, to='publisher_api.teammember')),
            ],
        ),
        migrations.CreateModel(
            name='PublishingJob',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('platform', models.CharField(max_length=20)),
                ('caption', models.TextField(blank=True)),
                ('scheduled_time', models.DateTimeField(blank=True, null=True)),
                ('status', models.CharField(choices=[('Scheduled', 'Scheduled'), ('Publishing', 'Publishing'), ('Published', 'Published'), ('Failed', 'Failed'), ('Draft', 'Draft')], default='Scheduled', max_length=20)),
                ('progress', models.IntegerField(default=0)),
                ('attempt', models.IntegerField(default=0)),
                ('max_attempts', models.IntegerField(default=3)),
                ('worker_thread', models.CharField(blank=True, max_length=100)),
                ('last_error', models.TextField(blank=True, null=True)),
                ('execution_logs', models.JSONField(blank=True, default=list)),
                ('remote_post_url', models.URLField(blank=True, null=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
                ('asset', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='publishing_jobs', to='publisher_api.socialasset')),
                ('content', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='jobs', to='publisher_api.contentitem')),
            ],
        ),
    ]
