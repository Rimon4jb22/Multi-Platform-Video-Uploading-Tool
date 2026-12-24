
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0012_workspacesetting_content_categories_and_more'),
    ]

    operations = [
        migrations.AlterField(
            model_name='contentitem',
            name='category',
            field=models.CharField(default='News Media', max_length=80),
        ),
        migrations.AlterField(
            model_name='workspacesetting',
            name='default_category',
            field=models.CharField(default='News Media', max_length=80),
        ),
    ]
