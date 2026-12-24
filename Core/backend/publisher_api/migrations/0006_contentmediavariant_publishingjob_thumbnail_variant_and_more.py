
import django.db.models.deletion
import publisher_api.models
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0005_teammember_username_optional_email'),
    ]

    operations = [
        migrations.CreateModel(
            name='ContentMediaVariant',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('media_kind', models.CharField(choices=[('video', 'Video'), ('thumbnail', 'Thumbnail')], max_length=16)),
                ('aspect_ratio', models.CharField(choices=[('square', '1:1'), ('portrait', '9:16'), ('landscape', '16:9')], max_length=16)),
                ('file', models.FileField(upload_to=publisher_api.models.content_media_upload_to)),
                ('original_name', models.CharField(max_length=255)),
                ('width', models.PositiveIntegerField()),
                ('height', models.PositiveIntegerField()),
                ('sha256', models.CharField(blank=True, max_length=64)),
                ('processing_status', models.CharField(choices=[('Pending', 'Pending'), ('Processing', 'Processing'), ('Ready', 'Ready'), ('Failed', 'Failed')], default='Pending', max_length=16)),
                ('processing_error', models.TextField(blank=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('content', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='media_variants', to='publisher_api.contentitem')),
            ],
        ),
        migrations.AddField(
            model_name='publishingjob',
            name='thumbnail_variant',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='thumbnail_jobs', to='publisher_api.contentmediavariant'),
        ),
        migrations.AddField(
            model_name='publishingjob',
            name='video_variant',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='video_jobs', to='publisher_api.contentmediavariant'),
        ),
    ]
