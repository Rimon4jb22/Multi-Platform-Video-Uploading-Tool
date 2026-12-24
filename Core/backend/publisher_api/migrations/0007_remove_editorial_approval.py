from django.db import migrations, models


def disable_editorial_review(apps, schema_editor):
    database = schema_editor.connection.alias
    WorkspaceSetting = apps.get_model('publisher_api', 'WorkspaceSetting')
    ContentItem = apps.get_model('publisher_api', 'ContentItem')
    PublishingJob = apps.get_model('publisher_api', 'PublishingJob')

    WorkspaceSetting.objects.using(database).all().update(require_review=False)
    review_items = ContentItem.objects.using(database).filter(status='Review')
    for item in review_items.iterator():
        PublishingJob.objects.using(database).filter(content_id=item.pk).update(status='Draft')
        ContentItem.objects.using(database).filter(pk=item.pk).update(
            status='Draft', date_display='Draft'
        )


class Migration(migrations.Migration):
    dependencies = [('publisher_api', '0006_contentmediavariant_publishingjob_thumbnail_variant_and_more')]

    operations = [
        migrations.AlterField(
            model_name='workspacesetting',
            name='require_review',
            field=models.BooleanField(default=False),
        ),
        migrations.RunPython(disable_editorial_review, migrations.RunPython.noop),
    ]
