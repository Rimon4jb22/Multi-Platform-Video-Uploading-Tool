
import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0013_alter_contentitem_category_and_more'),
    ]

    operations = [
        migrations.AddField(
            model_name='publishingjob',
            name='metrics_synced_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='publishingjob',
            name='remote_metrics',
            field=models.JSONField(blank=True, default=dict),
        ),
        migrations.CreateModel(
            name='AssetMetricSnapshot',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('snapshot_date', models.DateField()),
                ('followers_count', models.BigIntegerField(default=0)),
                ('total_views', models.BigIntegerField(default=0)),
                ('total_reach', models.BigIntegerField(default=0)),
                ('total_engagements', models.BigIntegerField(default=0)),
                ('published_count', models.IntegerField(default=0)),
                ('sync_status', models.CharField(default='ok', max_length=32)),
                ('sync_note', models.TextField(blank=True)),
                ('raw_metrics', models.JSONField(blank=True, default=dict)),
                ('captured_at', models.DateTimeField(auto_now=True)),
                ('asset', models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name='metric_snapshots', to='publisher_api.socialasset')),
            ],
            options={
                'ordering': ['snapshot_date', 'asset_id'],
                'unique_together': {('asset', 'snapshot_date')},
            },
        ),
    ]
