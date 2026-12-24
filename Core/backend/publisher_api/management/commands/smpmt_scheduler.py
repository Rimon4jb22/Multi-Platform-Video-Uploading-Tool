
from __future__ import annotations

import logging
import time

import psycopg2
from django.core.management.base import BaseCommand, CommandError
from django.db import connections

from publisher_api.publisher import advance_due_jobs
from publisher_api.time_sync import sync_network_time


logger = logging.getLogger("publisher_api.scheduler")
SCHEDULER_LOCK_ID = 0x534D504D54534348


class Command(BaseCommand):
    help = "Run SMPMT's singleton due-job scheduler."

    def add_arguments(self, parser):
        parser.add_argument("--poll-interval", type=int, default=30)

    def handle(self, *args, **options):
        if connections["default"].vendor != "postgresql":
            raise CommandError("The distribution scheduler requires PostgreSQL.")
        poll_interval = options["poll_interval"]
        if poll_interval < 5:
            raise CommandError("--poll-interval must be at least 5 seconds.")

        db = connections["default"].settings_dict
        lock_connection = psycopg2.connect(
            dbname=db["NAME"],
            user=db["USER"],
            password=db["PASSWORD"],
            host=db["HOST"],
            port=db["PORT"],
            connect_timeout=10,
            application_name="smpmt-scheduler-lock",
        )
        lock_connection.autocommit = True
        try:
            with lock_connection.cursor() as cursor:
                cursor.execute("SELECT pg_try_advisory_lock(%s)", (SCHEDULER_LOCK_ID,))
                if not cursor.fetchone()[0]:
                    raise CommandError("Another SMPMT scheduler already owns the database lock.")
            self.stdout.write(self.style.SUCCESS("SMPMT scheduler started."))
            sync_info = sync_network_time(force=True)
            if sync_info and abs(float(sync_info.get("offset_seconds", 0.0))) > 60.0:
                logger.warning(
                    "Host OS clock drift detected (%+.1fs via %s); using software network-synced UTC clock.",
                    float(sync_info["offset_seconds"]),
                    sync_info.get("source"),
                )
            while True:
                with lock_connection.cursor() as cursor:
                    cursor.execute("SELECT 1")
                connections.close_all()
                sync_network_time(force=False)
                processed = advance_due_jobs()
                if processed:
                    logger.info("Hybrid scheduler processed %s due job(s).", processed)
                connections.close_all()
                time.sleep(poll_interval)
        except psycopg2.Error as exc:
            raise CommandError("The scheduler database connection was lost.") from exc
        finally:
            try:
                if not lock_connection.closed:
                    with lock_connection.cursor() as cursor:
                        cursor.execute("SELECT pg_advisory_unlock(%s)", (SCHEDULER_LOCK_ID,))
            finally:
                lock_connection.close()
