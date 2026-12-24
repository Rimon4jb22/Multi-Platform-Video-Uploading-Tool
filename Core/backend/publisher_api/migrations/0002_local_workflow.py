from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [('publisher_api', '0001_initial')]

    operations = [
        migrations.AlterField(
            model_name='teammember',
            name='password',
            field=models.CharField(blank=True, max_length=128),
        ),
        migrations.AddField(
            model_name='contentitem', name='selected_asset_ids',
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name='contentitem', name='platforms',
            field=models.JSONField(blank=True, default=list),
        ),
        migrations.AddField(
            model_name='contentitem', name='status',
            field=models.CharField(default='Draft', max_length=32),
        ),
        migrations.AddField(
            model_name='contentitem', name='date_display',
            field=models.CharField(blank=True, default='', max_length=100),
            preserve_default=False,
        ),
        migrations.AlterField(
            model_name='publishingjob', name='status',
            field=models.CharField(
                choices=[('Ready', 'Ready'), ('Scheduled', 'Scheduled'), ('Publishing', 'Publishing'),
                         ('Published', 'Published'), ('Failed', 'Failed'), ('Draft', 'Draft')],
                default='Scheduled', max_length=20,
            ),
        ),
        migrations.CreateModel(
            name='WorkspaceSetting',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('workspace_name', models.CharField(default='Newsroom Master Workspace', max_length=150)),
                ('timezone', models.CharField(default='Asia/Dhaka', max_length=100)),
                ('default_category', models.CharField(default='News Content', max_length=50)),
                ('require_review', models.BooleanField(default=True)),
                ('retry_temporary_failures', models.BooleanField(default=True)),
                ('notify_on_failure', models.BooleanField(default=True)),
                ('auto_publish', models.BooleanField(default=False)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
        ),
    ]
