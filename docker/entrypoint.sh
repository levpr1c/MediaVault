#!/bin/sh
# MediaVault container entrypoint.
#
# Seeds the two files the app expects under $HOME on first start, applies the
# container-specific overrides from the environment, then execs the real
# command (PID 1 stays the app, so SIGTERM reaches Granian).
#
# Nothing here touches application code: the app already reads settings.json
# and VAULT_PASSWORD, this script only writes the file once.
set -eu

CONFIG_DIR="${HOME}/.config/MediaVault"
DATA_DIR="${HOME}/.local/share/MediaVault"
SETTINGS="${CONFIG_DIR}/settings.json"

mkdir -p "$CONFIG_DIR" "$DATA_DIR"

# No keyring inside the container (owner decision 2026-11-28): the vault
# password comes from VAULT_PASSWORD, site API keys live in settings.json on a
# 0600 volume. `credential_backend: plain` is what makes that explicit.
python - "$SETTINGS" <<'PY'
import json
import os
import sys

path = sys.argv[1]
try:
    with open(path) as fh:
        settings = json.load(fh)
except (OSError, ValueError):
    settings = {}

# media_dir is owned by the compose service (the volume mapping is fixed at
# container creation), not by the settings UI: always apply it.
settings['media_dir'] = os.environ.get('MV_MEDIA_DIR', '/media')
settings.setdefault('deployment', os.environ.get('MV_DEPLOYMENT', 'personal'))
settings.setdefault('theme', 'dark')
settings['credential_backend'] = 'plain'

# In-container vault profile: the encrypted vault directory and the FUSE
# mountpoint are explicit env values. Only applied when MV_VAULT_PATH is set,
# so the default host-mount lane never rewrites vault keys.
vault_path = os.environ.get('MV_VAULT_PATH', '').strip()
if vault_path:
    settings['vault_path'] = vault_path
    mountpoint = os.environ.get('MV_VAULT_MOUNTPOINT', '/media')
    settings['vault_mountpoint'] = mountpoint
    settings['media_dir'] = mountpoint
    cli = os.environ.get('MV_CRYPTOMATOR_CLI', '/opt/cryptomator-cli/bin/cryptomator-cli')
    settings['cryptomator_cli_path'] = cli

with open(path, 'w') as fh:
    json.dump(settings, fh, indent=2)
PY

chmod 0600 "$SETTINGS" 2>/dev/null || true
[ -f "${CONFIG_DIR}/session.key" ] && chmod 0600 "${CONFIG_DIR}/session.key" 2>/dev/null || true

exec "$@"
