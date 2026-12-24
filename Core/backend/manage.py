#!/usr/bin/env python
import os
import sys
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[4]
if str(REPOSITORY_ROOT) not in sys.path:
    sys.path.insert(0, str(REPOSITORY_ROOT))

def main():
    os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'social_publisher.settings')
    if sys.stdout is None:
        sys.stdout = open(os.path.join(os.path.dirname(__file__), 'server.log'), 'a', encoding='utf-8', buffering=1)
    if sys.stderr is None:
        sys.stderr = open(os.path.join(os.path.dirname(__file__), 'server_err.log'), 'a', encoding='utf-8', buffering=1)
    try:
        from django.core.management import execute_from_command_line
    except ImportError as exc:
        raise ImportError(
            "Couldn't import Django. Are you sure it's installed and available on your PYTHONPATH?"
        ) from exc
    execute_from_command_line(sys.argv)

if __name__ == '__main__':
    main()
