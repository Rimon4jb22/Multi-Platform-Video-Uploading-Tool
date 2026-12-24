
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0008_teammember_module_access'),
    ]

    operations = [
        migrations.AddField(
            model_name='contentitem',
            name='asset_first_comments',
            field=models.JSONField(blank=True, default=dict),
        ),
    ]
