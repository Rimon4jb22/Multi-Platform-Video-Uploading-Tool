
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0009_contentitem_asset_first_comments'),
    ]

    operations = [
        migrations.AddField(
            model_name='workspacesetting',
            name='enable_online_video_url',
            field=models.BooleanField(default=False),
        ),
    ]
