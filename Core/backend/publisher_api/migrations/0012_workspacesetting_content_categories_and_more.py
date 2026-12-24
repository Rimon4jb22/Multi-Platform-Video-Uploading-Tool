
import publisher_api.models
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0011_workspacesetting_enable_seo_and_instant_publish'),
    ]

    operations = [
        migrations.AddField(
            model_name='workspacesetting',
            name='content_categories',
            field=models.JSONField(default=publisher_api.models.default_content_categories),
        ),
        migrations.AlterField(
            model_name='contentitem',
            name='category',
            field=models.CharField(default='News Media Content', max_length=80),
        ),
        migrations.AlterField(
            model_name='workspacesetting',
            name='default_category',
            field=models.CharField(default='News Media Content', max_length=80),
        ),
    ]
