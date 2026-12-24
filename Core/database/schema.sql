-- Application schema is owned by Django ORM migrations, not by a second DDL copy.
-- The .bat and .sh launchers run:
--   python backend/manage.py makemigrations --check --dry-run
--   python backend/manage.py migrate --noinput
--
-- This file is intentionally a valid no-op SQL marker so an old manual `psql -f`
-- invocation cannot create tables that conflict with Django's migration history.
SELECT 'Use Django migrations to create or update the SMPMT schema.' AS notice;
