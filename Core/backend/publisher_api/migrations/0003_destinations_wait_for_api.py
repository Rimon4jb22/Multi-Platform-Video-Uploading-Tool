from django.db import migrations, models


def mark_destinations_disconnected(apps, schema_editor):
    Asset = apps.get_model('publisher_api', 'SocialAsset')
    Asset.objects.filter(status='Connected').update(status='Disconnected')


def move_unverified_jobs_to_ready(apps, schema_editor):
    Job = apps.get_model('publisher_api', 'PublishingJob')
    Content = apps.get_model('publisher_api', 'ContentItem')
    db = schema_editor.connection.alias
    for job in Job.objects.using(db).filter(status__in=['Publishing', 'Published']).iterator():
        job.status = 'Ready'
        job.progress = 0
        job.last_error = None
        logs = job.execution_logs if isinstance(job.execution_logs, list) else []
        logs.append('Previous publish status was not verified by a platform API; moved to the local waiting queue.')
        job.execution_logs = logs
        job.save(update_fields=['status', 'progress', 'last_error', 'execution_logs'], using=db)
    Content.objects.using(db).filter(status__in=['Publishing', 'Published']).update(
        status='Ready', date_display='Waiting for platform connection'
    )


class Migration(migrations.Migration):
    dependencies = [('publisher_api', '0002_local_workflow')]

    operations = [
        migrations.AlterField(
            model_name='socialasset', name='status',
            field=models.CharField(
                choices=[('Connected', 'Connected'), ('Reconnect', 'Reconnect'), ('Disconnected', 'Disconnected')],
                default='Disconnected', max_length=20,
            ),
        ),
        migrations.RunPython(mark_destinations_disconnected, migrations.RunPython.noop),
        migrations.RunPython(move_unverified_jobs_to_ready, migrations.RunPython.noop),
    ]
