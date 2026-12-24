import os
import sys
import subprocess

def main():
    port = sys.argv[1] if len(sys.argv) > 1 else '1028'
    backend_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.environ.get('SMPMT_PROJECT_ROOT', os.path.dirname(os.path.dirname(backend_dir)))
    support_root = os.environ.get('SMPMT_SUPPORT_ROOT', os.path.join(project_root, 'Support'))
    setup_dir = os.path.join(support_root, 'Setup')
    python_exe = os.path.join(setup_dir, 'backend-venv', 'Scripts', 'python.exe')
    if not os.path.isfile(python_exe):
        python_exe = os.path.join(setup_dir, 'backend-venv', 'bin', 'python')
    script = os.path.join(backend_dir, 'run_detached.py')

    CREATE_NO_WINDOW = 0x08000000
    CREATE_NEW_PROCESS_GROUP = 0x00000200
    env = os.environ.copy()
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    env['PYTHONOPTIMIZE'] = '1'
    proc = subprocess.Popen(
        [python_exe, script, port],
        cwd=backend_dir,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
    )
    log_dir = os.path.join(support_root, 'Logs')
    os.makedirs(log_dir, exist_ok=True)
    pid_file = os.path.join(log_dir, f'smpmt-{port}.pid')
    with open(pid_file, 'w', encoding='ascii') as handle:
        handle.write(f'{proc.pid}\n')
    print(f'Server started in background with PID {proc.pid}')

if __name__ == '__main__':
    main()
