
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0016_publishingjob_video_aspect_ratio'),
    ]

    operations = [
        migrations.AlterField(
            model_name='contentitem',
            name='created_at',
            field=models.DateTimeField(auto_now_add=True, db_index=True),
        ),
        migrations.AlterField(
            model_name='contentitem',
            name='status',
            field=models.CharField(db_index=True, default='Draft', max_length=32),
        ),
        migrations.AlterField(
            model_name='publishingjob',
            name='created_at',
            field=models.DateTimeField(auto_now_add=True, db_index=True),
        ),
        migrations.AlterField(
            model_name='publishingjob',
            name='scheduled_time',
            field=models.DateTimeField(blank=True, db_index=True, null=True),
        ),
        migrations.AlterField(
            model_name='publishingjob',
            name='status',
            field=models.CharField(choices=[('Ready', 'Ready'), ('Scheduled', 'Scheduled'), ('Publishing', 'Publishing'), ('Published', 'Published'), ('Failed', 'Failed'), ('Draft', 'Draft')], db_index=True, default='Scheduled', max_length=20),
        ),
        migrations.AlterField(
            model_name='publishingjob',
            name='updated_at',
            field=models.DateTimeField(auto_now=True, db_index=True),
        ),
        migrations.AlterField(
            model_name='socialasset',
            name='created_at',
            field=models.DateTimeField(auto_now_add=True, db_index=True),
        ),
        migrations.AddIndex(
            model_name='publishingjob',
            index=models.Index(fields=['status', 'scheduled_time'], name='pubjob_status_sched_idx'),
        ),
        migrations.AddIndex(
            model_name='publishingjob',
            index=models.Index(fields=['asset', 'status'], name='pubjob_asset_status_idx'),
        ),
    ]
