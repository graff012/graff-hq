#!/usr/bin/env bash
# Run on the host, as graff. Permanently removes the inspected OpenClaw installation.
set -euo pipefail

if [[ "$(id -un)" != "graff" ]]; then
  printf '%s\n' 'Run this script as graff, without sudo.' >&2
  exit 1
fi

if ! systemctl --user show-environment >/dev/null; then
  printf '%s\n' 'Cannot access your user service manager. Run in your normal desktop terminal.' >&2
  exit 1
fi

if systemctl --user cat openclaw-gateway.service >/dev/null 2>&1; then
  systemctl --user disable --now openclaw-gateway.service
fi

python3 - <<'PY'
import os
import re
import shutil
import signal
import subprocess
import time
from pathlib import Path

cleanup_home = Path('/home/graff')
install_roots = [
    cleanup_home / '.local/share/mise/installs/node/24.18.1',
    cleanup_home / '.local/share/mise/installs/node/25.0.0',
]

def matching_processes():
    output = subprocess.check_output(
        ['ps', '-u', str(os.getuid()), '-o', 'pid=,comm=,args='], text=True
    )
    matches = set()
    for line in output.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) < 3:
            continue
        pid, name, args = parts
        installed_command = any(
            str(root / 'lib/node_modules/openclaw') + '/' in args
            for root in install_roots
        )
        if name.lower().startswith(('openclaw', 'clawdbot', 'moltbot')) or installed_command:
            matches.add(int(pid))
    return matches

pending = matching_processes()
for pid in pending:
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        pass
for _ in range(25):
    if not matching_processes():
        break
    time.sleep(0.2)
for pid in matching_processes() & pending:
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
for _ in range(10):
    if not matching_processes():
        break
    time.sleep(0.2)
if matching_processes():
    raise SystemExit('An OpenClaw process is still running; file removal stopped.')

def remove(path):
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)

# These are the inspected service, state, package and CLI locations.
paths = [
    cleanup_home / '.config/systemd/user/openclaw-gateway.service',
    cleanup_home / '.config/systemd/user/openclaw-gateway.service.d',
    cleanup_home / '.config/systemd/user/default.target.wants/openclaw-gateway.service',
    cleanup_home / '.openclaw',
    cleanup_home / '.local/share/mise/shims/openclaw',
    cleanup_home / '.local/bin/openclaw',
]
for root in install_roots:
    paths += [root / 'bin/openclaw', root / 'lib/node_modules/openclaw']
for path in paths:
    remove(path)

# Remove only OpenClaw-owned temporary directories.
for path in [Path('/tmp/openclaw'), Path('/tmp/openclaw-' + str(os.getuid()))]:
    if (path.exists() or path.is_symlink()) and path.lstat().st_uid == os.getuid():
        remove(path)

# Remove the inspected one-line completion hooks. Preserve other shell settings.
for filename in ['.zshrc', '.zprofile', '.bashrc', '.bash_profile', '.profile']:
    path = cleanup_home / filename
    if not path.is_file():
        continue
    original = path.read_text()
    kept = []
    for line in original.splitlines(keepends=True):
        completion = re.search(r'completions/openclaw\.(zsh|bash)|openclaw completion', line)
        comment = line.lstrip().startswith('#') and 'openclaw' in line.lower()
        if not (completion or comment):
            kept.append(line)
    updated = ''.join(kept)
    if updated != original:
        backup = path.with_name(path.name + '.before-openclaw-removal')
        if not backup.exists():
            shutil.copy2(path, backup)
            backup.chmod(0o600)
        path.write_text(updated)
        print('Removed OpenClaw completion hook from', filename)

remaining = [str(p) for p in paths if p.exists() or p.is_symlink()]
if remaining:
    raise SystemExit('Remaining OpenClaw paths: ' + ', '.join(remaining))
if matching_processes():
    raise SystemExit('An OpenClaw process restarted; inspect its launcher.')
print('OpenClaw processes, state, installed packages and CLI links removed.')
PY

systemctl --user daemon-reload
systemctl --user reset-failed openclaw-gateway.service >/dev/null 2>&1 || true
printf '%s\n' 'Cleanup finished. Run: exec zsh'
