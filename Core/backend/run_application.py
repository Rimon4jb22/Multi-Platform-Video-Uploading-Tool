
import os
import signal
import subprocess
import sys
from pathlib import Path


BACKEND_DIR = Path(__file__).resolve().parent


def _server_bind_host():
    return os.environ.get('SMPMT_BIND_HOST', '0.0.0.0').strip() or '0.0.0.0'


def _start_worker(settings):
    if settings.CELERY_TASK_ALWAYS_EAGER:
        print('[INFO] Background tasks use local eager mode; no worker process is needed.')
        return None

    from social_publisher.celery import app

    try:
        with app.connection_for_write() as connection:
            connection.ensure_connection(max_retries=2, interval_start=0.2, interval_step=0.2, interval_max=1)
    except Exception as error:
        raise RuntimeError(
            f'Celery broker is unavailable at {settings.CELERY_BROKER_URL}. '
            'Start/configure Redis, then start SMPMT again.'
        ) from error

    command = [
        sys.executable, '-m', 'celery', '-A', 'social_publisher', 'worker',
        '--loglevel=INFO', '-Q', 'smpmt,media,publishing',
    ]
    if os.name == 'nt':
        command.append('--pool=solo')
    print('[INFO] Starting the background worker with the application.')
    return subprocess.Popen(command, cwd=BACKEND_DIR)


def run_application(port='1028', no_reload=False):
    os.chdir(BACKEND_DIR)
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'social_publisher.settings')

    def handle_termination(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, handle_termination)

    import django
    django.setup()
    from django.conf import settings
    from django.core.management import execute_from_command_line

    worker = _start_worker(settings)
    server_args = ['manage.py', 'runserver', f'{_server_bind_host()}:{port}']
    if no_reload or not settings.DEBUG:
        server_args.append('--noreload')
    if no_reload or not settings.DEBUG or os.environ.get('RUN_MAIN') == 'true':
        from publisher_api.publisher import start_due_job_scheduler
        start_due_job_scheduler()
    try:
        execute_from_command_line(server_args)
    finally:
        if worker and worker.poll() is None:
            print('[INFO] Stopping the background worker.')
            worker.send_signal(signal.SIGTERM)
            try:
                worker.wait(timeout=10)
            except subprocess.TimeoutExpired:
                worker.kill()
                worker.wait()


if __name__ == '__main__':
    cli_args = sys.argv[1:]
    no_reload_arg = '--no-reload' in cli_args
    positional_args = [arg for arg in cli_args if not arg.startswith('--')]
    port_arg = positional_args[0] if positional_args else '1028'
    try:
        run_application(port_arg, no_reload=no_reload_arg)
    except Exception as error:
        print(f'[ERROR] {error}', file=sys.stderr)
        raise
