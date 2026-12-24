
from django.db import migrations, models


LEGACY_TO_RBAC = {
    'Publisher': 'Uploader',
    'Analyst': 'Analyst',
    'Editor': 'Executive',
    'Admin': 'Super Admin',
}

RBAC_TO_LEGACY = {
    'Uploader': 'Publisher',
    'Analyst': 'Analyst',
    'Executive': 'Editor',
    'Manager': 'Admin',
    'Super Admin': 'Admin',
}


def migrate_roles_forward(apps, schema_editor):
    TeamMember = apps.get_model('publisher_api', 'TeamMember')
    for old_role, new_role in LEGACY_TO_RBAC.items():
        if old_role != new_role:
            TeamMember.objects.filter(role=old_role).update(role=new_role)


def migrate_roles_backward(apps, schema_editor):
    TeamMember = apps.get_model('publisher_api', 'TeamMember')
    for new_role, old_role in RBAC_TO_LEGACY.items():
        if new_role != old_role:
            TeamMember.objects.filter(role=new_role).update(role=old_role)


class Migration(migrations.Migration):

    dependencies = [
        ('publisher_api', '0014_publishingjob_metrics_synced_at_and_more'),
    ]

    operations = [
        migrations.AlterField(
            model_name='teammember',
            name='role',
            field=models.CharField(
                choices=[
                    ('Uploader', 'Uploader'),
                    ('Analyst', 'Analyst'),
                    ('Executive', 'Executive'),
                    ('Manager', 'Manager'),
                    ('Super Admin', 'Super Admin'),
                ],
                default='Uploader',
                max_length=20,
            ),
        ),
        migrations.RunPython(migrate_roles_forward, migrate_roles_backward),
    ]
