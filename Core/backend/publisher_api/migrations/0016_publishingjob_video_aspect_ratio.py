
from django.db import migrations, models


def backfill_video_aspect_ratios(apps, schema_editor):
    PublishingJob = apps.get_model('publisher_api', 'PublishingJob')
    for job in PublishingJob.objects.select_related('video_variant').filter(video_variant__isnull=False):
        if job.video_variant and job.video_variant.aspect_ratio:
            job.video_aspect_ratio = job.video_variant.aspect_ratio
            job.save(update_fields=['video_aspect_ratio'])


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0015_rbac_five_tier_roles'),
    ]

    operations = [
        migrations.AddField(
            model_name='publishingjob',
            name='video_aspect_ratio',
            field=models.CharField(blank=True, default='', max_length=20),
        ),
        migrations.RunPython(backfill_video_aspect_ratios, migrations.RunPython.noop),
    ]
