from django.middleware.csrf import CsrfViewMiddleware
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed, PermissionDenied

from .models import TeamMember


class SessionMemberAuthentication(BaseAuthentication):

    def authenticate(self, request):
        member_id = request.session.get('workspace_member_id')
        if not member_id:
            return None
        try:
            member = TeamMember.objects.get(pk=member_id, is_active=True)
        except TeamMember.DoesNotExist as exc:
            request.session.flush()
            raise AuthenticationFailed('Your session has expired. Please sign in again.') from exc

        if request.method not in ('GET', 'HEAD', 'OPTIONS', 'TRACE'):
            middleware = CsrfViewMiddleware(lambda req: None)
            rejection = middleware.process_view(request._request, lambda req: None, (), {})
            if rejection:
                raise PermissionDenied('CSRF verification failed. Refresh the page and try again.')
        return member, None

    def authenticate_header(self, request):
        return 'Session'
