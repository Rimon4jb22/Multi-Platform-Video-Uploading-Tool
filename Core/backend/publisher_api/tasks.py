from celery import shared_task
import hashlib
from .models import ContentMediaVariant


@shared_task(bind=True, max_retries=0)
def process_media_variant(self, variant_id):
    try:
        variant = ContentMediaVariant.objects.get(pk=variant_id)
        variant.processing_status = 'Processing'
        variant.processing_error = ''
        variant.save(update_fields=['processing_status', 'processing_error'])
        digest = hashlib.sha256()
        with variant.file.open('rb') as media_file:
            for chunk in iter(lambda: media_file.read(1024 * 1024), b''):
                digest.update(chunk)
        variant.sha256 = digest.hexdigest()
        variant.processing_status = 'Ready'
        variant.save(update_fields=['sha256', 'processing_status'])
        return f'Media variant {variant_id} verified.'
    except ContentMediaVariant.DoesNotExist:
        return f'Media variant {variant_id} not found.'
    except Exception as exc:
        ContentMediaVariant.objects.filter(pk=variant_id).update(
            processing_status='Failed', processing_error=str(exc)[:2000]
        )
        return f'Media variant {variant_id} failed verification.'
