
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0018_oauthcallbackconfig'),
    ]

    operations = [
        migrations.AlterField(
            model_name='workspacesetting',
            name='workspace_name',
            field=models.CharField(default='SMPMT', max_length=150),
        ),
    ]
