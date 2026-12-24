
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0017_alter_contentitem_created_at_and_more'),
    ]

    operations = [
        migrations.CreateModel(
            name='OAuthCallbackConfig',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('callback_base_url', models.CharField(blank=True, default=None, max_length=255, null=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
        ),
    ]
