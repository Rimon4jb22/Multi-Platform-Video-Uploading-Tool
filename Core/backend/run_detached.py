import os
import logging
from logging.handlers import RotatingFileHandler
import sys
import traceback

backend_dir = os.path.dirname(os.path.abspath(__file__))
project_dir = os.environ.get('SMPMT_PROJECT_ROOT', os.path.dirname(os.path.dirname(backend_dir)))
support_dir = os.environ.get('SMPMT_SUPPORT_ROOT', os.path.join(project_dir, 'Support'))
log_dir = os.path.join(support_dir, 'Logs', 'backend')
os.makedirs(log_dir, exist_ok=True)
log_path = os.path.join(log_dir, 'server.log')

log_handler = RotatingFileHandler(
    log_path, maxBytes=10 * 1024 * 1024, backupCount=4, encoding='utf-8'
)
log_handler.setFormatter(logging.Formatter('%(asctime)s %(levelname)s %(message)s'))
console_logger = logging.getLogger('smpmt.console')
console_logger.setLevel(logging.INFO)
console_logger.addHandler(log_handler)
console_logger.propagate = False

_port = sys.argv[1] if len(sys.argv) > 1 else '1028'
_pid_dir = os.path.join(support_dir, 'Logs')
os.makedirs(_pid_dir, exist_ok=True)
_pid_file = os.path.join(_pid_dir, f'smpmt-{_port}.pid')
try:
    with open(_pid_file, 'w', encoding='ascii') as _pf:
        _pf.write(f'{os.getpid()}\n')
except Exception as _e:
    console_logger.warning(f'Could not write PID file {_pid_file}: {_e}')


class _LogStream:

    encoding = 'utf-8'

    def __init__(self, logger, level):
        self.logger = logger
        self.level = level
        self.buffer = ''

    def write(self, value):
        self.buffer += str(value)
        lines = self.buffer.splitlines(keepends=True)
        self.buffer = ''
        if lines and not lines[-1].endswith(('\n', '\r')):
            self.buffer = lines.pop()
        for line in lines:
            message = line.rstrip('\r\n')
            if message:
                self.logger.log(self.level, message)
        return len(value)

    def flush(self):
        if self.buffer:
            self.logger.log(self.level, self.buffer)
            self.buffer = ''
        log_handler.flush()


sys.stdout = _LogStream(console_logger, logging.INFO)
sys.stderr = _LogStream(console_logger, logging.ERROR)
try:
    sys.stdin = open(os.devnull, 'r')
except Exception:
    pass

try:
    os.chdir(backend_dir)
    from run_application import run_application
    port = sys.argv[1] if len(sys.argv) > 1 else '1028'
    run_application(port, no_reload=True)
except BaseException:
    traceback.print_exc(file=sys.stderr)
    sys.stderr.flush()
