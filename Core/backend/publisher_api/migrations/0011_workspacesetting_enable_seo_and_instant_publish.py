
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0010_workspacesetting_enable_online_video_url'),
    ]

    operations = [
        migrations.AddField(
            model_name='workspacesetting',
            name='enable_seo_and_instant_publish',
            field=models.BooleanField(default=False),
        ),
    ]
