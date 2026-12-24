import logging
from uuid import uuid4

from django.conf import settings
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler


logger = logging.getLogger('publisher_api.errors')


def api_exception_handler(exc, context):
    response = drf_exception_handler(exc, context)
    if response is not None and response.status_code < 500:
        return response

    request = context.get('request')
    incident_code = f'SMP-ERR-{uuid4().hex[:10].upper()}'
    request_description = f'{request.method} {request.path}' if request else 'unknown request'
    logger.error(
        'Unhandled API exception %s for %s', incident_code, request_description,
        exc_info=(type(exc), exc, exc.__traceback__),
    )

    error_type = type(exc).__name__
    if settings.DEBUG:
        detail = f'Backend error: {error_type}. Look up {incident_code} in Support/Logs/backend/api-errors.log.'
    else:
        detail = f'Internal server error. Reference: {incident_code}.'
    response_data = {
        'detail': detail,
        'error_code': incident_code,
    }
    if response is None:
        return Response(response_data, status=500)
    response.data = response_data
    return response
