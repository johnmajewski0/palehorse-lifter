#!/usr/bin/env python3
"""Run on the production server as root, after RC2 is healthy and accounts exist."""
import os
import re
import shutil
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path

if os.geteuid() != 0:
    raise SystemExit("Run with sudo")
p = Path('/etc/caddy/Caddyfile')
old = p.read_text()
key = re.findall(r'^PALEHORSE_API_KEY=([a-fA-F0-9]{64})$', Path('/opt/palehorse-lifter/app/.env.backend').read_text(), re.M)
if len(key) != 1:
    raise SystemExit('Invalid or missing internal API key; no changes')
pattern = r'(?ms)^powerlifting\.palehorsebarbell\.com\s*\{\n.*?^\}[ \t]*$'
found = list(re.finditer(pattern, old))
if len(found) != 1 or 'basic_auth' not in found[0].group():
    raise SystemExit('Expected exactly one existing powerlifting Basic Auth block; no changes')
block = '''powerlifting.palehorsebarbell.com {
    encode zstd gzip
    @entry path /api/auth/login /api/auth/logout /palehorse-emblem.png
    handle @entry {
        reverse_proxy 127.0.0.1:8085 {
            header_up -Authorization
            header_up -X-API-Key
        }
    }
    handle {
        forward_auth 127.0.0.1:8085 {
            uri /api/auth/check
            header_up X-API-Key __KEY__
            header_up -Authorization
        }
        reverse_proxy 127.0.0.1:8085 {
            header_up X-API-Key __KEY__
            header_up -Authorization
        }
    }
}'''.replace('__KEY__', key[0])
new = old[:found[0].start()] + block + old[found[0].end():]
backup = p.with_name('Caddyfile.before-session-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
shutil.copy2(p, backup)
os.chmod(backup, 0o600)
fd, filename = tempfile.mkstemp(prefix='Caddyfile.session-', dir=p.parent)
candidate = Path(filename)
try:
    with os.fdopen(fd, 'w') as f: f.write(new)
    shutil.chown(candidate, user='root', group='caddy')
    os.chmod(candidate, 0o640)
    r = subprocess.run(['runuser','-u','caddy','--','caddy','validate','--config',str(candidate),'--adapter','caddyfile'], capture_output=True)
    if r.returncode:
        raise SystemExit('Caddy validation failed; original unchanged. Inspect locally (may contain secrets).')
    os.replace(candidate,p)
    try:
        subprocess.run(['systemctl','reload','caddy'],check=True)
    except BaseException:
        shutil.copy2(backup,p)
        shutil.chown(p,user='root',group='caddy'); os.chmod(p,0o640)
        subprocess.run(['systemctl','reload','caddy'],check=True)
        raise
    print('Session authentication installed. BearStrong blocks were not modified.')
    print('Rollback Caddyfile:',backup)
finally:
    candidate.unlink(missing_ok=True)
