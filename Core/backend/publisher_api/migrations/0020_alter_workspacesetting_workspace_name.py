
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0019_alter_workspacesetting_workspace_name'),
    ]

    operations = [
        migrations.AlterField(
            model_name='workspacesetting',
            name='workspace_name',
            field=models.CharField(default='MPVUT', max_length=150),
        ),
    ]
