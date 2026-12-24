
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0003_destinations_wait_for_api'),
    ]

    operations = [
        migrations.CreateModel(
            name='PlatformApiConfig',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('platform', models.CharField(choices=[('Facebook', 'Facebook'), ('YouTube', 'YouTube'), ('TikTok', 'TikTok'), ('Instagram', 'Instagram')], max_length=20, unique=True)),
                ('client_id', models.CharField(blank=True, max_length=255)),
                ('encrypted_secrets', models.TextField(blank=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
        ),
        migrations.RemoveField(
            model_name='socialasset',
            name='credentials',
        ),
        migrations.AddField(
            model_name='socialasset',
            name='encrypted_credentials',
            field=models.TextField(blank=True),
        ),
    ]
