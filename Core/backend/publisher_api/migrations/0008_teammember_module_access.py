from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [('publisher_api', '0007_remove_editorial_approval')]

    operations = [
        migrations.AddField(
            model_name='teammember',
            name='module_access',
            field=models.JSONField(blank=True, default=list),
        ),
    ]
