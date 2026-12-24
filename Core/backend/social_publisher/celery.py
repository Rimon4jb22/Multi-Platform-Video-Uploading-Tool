import os
from celery import Celery

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'social_publisher.settings')

app = Celery('social_publisher')
app.config_from_object('django.conf:settings', namespace='CELERY')
app.autodiscover_tasks()
