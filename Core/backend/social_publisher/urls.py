import os
from django.contrib import admin
from django.urls import path, include, re_path
from django.conf import settings
from django.http import HttpResponse, FileResponse, Http404

def serve_react_app(request):
    dist_dir = settings.FRONTEND_DIST_DIR
    index_file = dist_dir / 'index.html'

    if index_file.exists():
        with open(index_file, 'r', encoding='utf-8') as f:
            return HttpResponse(f.read(), content_type='text/html')

    return HttpResponse(
        """<!DOCTYPE html>
        <html>
        <head>
            <title>MPVUT - Unified Server</title>
            <style>
                body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; }
                .card { background: #1e293b; padding: 2.5rem; border-radius: 1rem; border: 1px solid #334155; max-width: 600px; text-align: center; box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); }
                h1 { color: #38bdf8; margin-top: 0; }
                p { color: #94a3b8; line-height: 1.6; }
                code { background: #0f172a; color: #a5f3fc; padding: 0.2rem 0.5rem; border-radius: 0.375rem; font-family: monospace; }
            </style>
        </head>
        <body>
            <div class="card">
                <h1>MPVUT Server is Active</h1>
                <p>The Django API and database are running smoothly on port 1028.</p>
                <p>To view the full React UI on this single URL (<code>http://127.0.0.1:1028/</code>), run <code>npm run build</code> in the project directory.</p>
            </div>
        </body>
        </html>""",
        content_type='text/html'
    )

def serve_dist_asset(request, path):
    dist_dir = settings.FRONTEND_DIST_DIR
    dist_root = dist_dir.resolve()
    target_file = (dist_root / path).resolve()

    try:
        target_file.relative_to(dist_root)
    except ValueError:
        raise Http404("Forbidden")

    if target_file.exists() and target_file.is_file():
        return FileResponse(open(target_file, 'rb'))
    raise Http404(f"Asset not found: {path}")

urlpatterns = [
    path('api/', include('publisher_api.urls')),
]
if os.environ.get('ENABLE_DJANGO_ADMIN') == '1':
    urlpatterns.insert(0, path('admin/', admin.site.urls))

from django.core.signing import BadSignature, SignatureExpired, TimestampSigner
from django.views.static import serve as serve_static_media


def serve_protected_media(request, path):
    from publisher_api.models import TeamMember

    member_id = request.session.get('workspace_member_id')
    is_member = bool(member_id and TeamMember.objects.filter(pk=member_id, is_active=True).exists())
    if not is_member:
        sig = request.GET.get('sig', '')
        if not sig:
            return HttpResponse('Authentication required.', status=401)
        try:
            signed_path = TimestampSigner(salt='smpmt-media').unsign(sig, max_age=3600)
        except (BadSignature, SignatureExpired):
            return HttpResponse('Invalid or expired media token.', status=403)
        if signed_path != path.lstrip('/'):
            return HttpResponse('Media token mismatch.', status=403)
    return serve_static_media(request, path, document_root=settings.MEDIA_ROOT)


urlpatterns += [
    re_path(r'^media/(?P<path>.*)$', serve_protected_media),
    re_path(r'^(?P<path>assets/.+)$', serve_dist_asset),
    re_path(r'^(?P<path>.*\.(?:png|jpg|jpeg|gif|svg|ico|json|txt|webp))$', serve_dist_asset),
    re_path(r'^(?!api/|admin/|media/).*$', serve_react_app),
]
