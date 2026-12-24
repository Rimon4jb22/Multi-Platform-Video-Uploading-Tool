from django.db import migrations, models


def populate_usernames(apps, schema_editor):
    Member = apps.get_model('publisher_api', 'TeamMember')
    db = schema_editor.connection.alias
    for member in Member.objects.using(db).order_by('pk').iterator():
        email = (member.email or '').strip()
        base = (email.split('@', 1)[0] if email else '').strip().lower()[:140]
        base = base or f'user{member.pk}'
        username = base
        suffix = 1
        while Member.objects.using(db).filter(username__iexact=username).exclude(pk=member.pk).exists():
            suffix += 1
            username = f'{base[:140 - len(str(suffix)) - 1]}-{suffix}'
        Member.objects.using(db).filter(pk=member.pk).update(username=username)


class Migration(migrations.Migration):
    dependencies = [('publisher_api', '0004_platformapiconfig_remove_socialasset_credentials_and_more')]

    operations = [
        migrations.AddField(
            model_name='teammember',
            name='username',
            field=models.CharField(blank=True, max_length=150, null=True),
        ),
        migrations.RunPython(populate_usernames, migrations.RunPython.noop),
        migrations.AlterField(
            model_name='teammember',
            name='username',
            field=models.CharField(max_length=150, unique=True),
        ),
        migrations.AlterField(
            model_name='teammember',
            name='email',
            field=models.EmailField(blank=True, max_length=254, null=True, unique=True),
        ),
    ]
