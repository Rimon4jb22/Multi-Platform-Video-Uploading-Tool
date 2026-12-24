# syntax=docker/dockerfile:1.7

FROM node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844 AS frontend-build
WORKDIR /workspace/Core/frontend
COPY Core/frontend/package.json Core/frontend/package-lock.json ./
RUN npm ci
COPY Core/frontend/ ./
COPY Core/build-version.txt ../build-version.txt
ARG SMPMT_VERSION=
ARG SMPMT_BUILD=
RUN mkdir -p /out && \
    SMPMT_SUPPORT_ROOT=/out/Support \
    SMPMT_FRONTEND_DIST=/out/frontend-dist \
    SMPMT_VERSION="${SMPMT_VERSION:-$(cat ../build-version.txt)}" \
    SMPMT_BUILD="${SMPMT_BUILD:-image}" \
    npm run build

FROM python:3.13-slim-bookworm@sha256:ed86c82274b3c69b52fb5820f358f0bd7df0b603332063cb5c6e32bd220c3e6e AS application
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    DJANGO_SETTINGS_MODULE=social_publisher.settings \
    SMPMT_ENV=production \
    SMPMT_PROJECT_ROOT=/opt/smpmt \
    SMPMT_SUPPORT_ROOT=/opt/smpmt/Support \
    SMPMT_FRONTEND_DIST=/opt/smpmt/Core/frontend-dist \
    SMPMT_SECRET_KEY_FILE=/opt/smpmt/Support/Data/keys/secret_key
WORKDIR /opt/smpmt
RUN apt-get update && apt-get install -y --no-install-recommends gosu supervisor openssh-client && \
    rm -rf /var/lib/apt/lists/*
COPY Core/backend/requirements.lock /tmp/smpmt-requirements.lock
RUN python -m pip install --no-cache-dir -r /tmp/smpmt-requirements.lock
COPY Core/backend/ ./Core/backend/
COPY Core/database/ ./Core/database/
COPY Core/build-version.txt ./Core/build-version.txt
COPY docker/entrypoint.sh /usr/local/bin/smpmt-entrypoint
COPY docker/supervisord.conf /etc/supervisor/conf.d/smpmt.conf
COPY --from=frontend-build /out/frontend-dist ./Core/frontend-dist
RUN \
    SMPMT_PROJECT_ROOT=/opt/smpmt \
    SMPMT_SUPPORT_ROOT=/opt/smpmt/Support \
    python Core/backend/runtime/manage_runtime.py install && \
    groupadd --system --gid 10001 smpmt && \
    useradd --system --uid 10001 --gid 10001 --home-dir /tmp --shell /usr/sbin/nologin smpmt && \
    mkdir -p Support/Data/media Support/Data/keys Support/Runtime Support/Temp Support/Logs/backend Support/Backup && \
    chown -R 10001:10001 Support && \
    chmod 0755 /usr/local/bin/smpmt-entrypoint
WORKDIR /opt/smpmt/Core/backend
EXPOSE 1028
ENTRYPOINT ["/usr/local/bin/smpmt-entrypoint"]
