
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0020_alter_workspacesetting_workspace_name'),
    ]

    operations = [
        migrations.AddField(
            model_name='teammember',
            name='second_password',
            field=models.CharField(blank=True, max_length=128),
        ),
    ]
