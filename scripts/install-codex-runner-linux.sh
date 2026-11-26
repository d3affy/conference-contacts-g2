#!/usr/bin/env bash
set -euo pipefail
umask 077
root=/opt/beforehi-agent
stage="${3:-/home/beforehi/beforehi}"
runner_sha="${1:?expected runner SHA-256}"
catalog_sha="${2:?expected catalog SHA-256}"
[[ $(id -u) = 0 && "$runner_sha" =~ ^[0-9a-f]{64}$ && "$catalog_sha" =~ ^[0-9a-f]{64}$ ]]
install -d -o root -g root -m 0755 "$root"
pending=$(mktemp -d /root/beforehi-agent.XXXXXX)
trap 'rm -rf -- "$pending"' EXIT
cp -- "$stage/runtime/codex-pkg/openai-codex-0.172.0-linux-x64.tgz" "$pending/codex.tgz"
expected='YJq6Wz3PFXV5LZ0OQc3/o+gpM3pLmQ/8n8uM2zF/m0O/8zED+uSPT8Ln1KGRrqR8Q6eon9YdWlhueAunVTZ+eg=='
[[ $(openssl dgst -sha512 -binary "$pending/codex.tgz" | openssl base64 -A) = "$expected" ]]
tar -xOf "$pending/codex.tgz" package/vendor/x86_64-unknown-linux-musl/bin/codex >"$pending/codex"
cp -- "$stage/run/codex-agent.mjs" "$pending/runner.mjs"
cp -- "$stage/run/codex-models.json" "$pending/models.json"
[[ $(sha256sum "$pending/runner.mjs" | awk '{print $1}') = "$runner_sha" ]]
[[ $(sha256sum "$pending/models.json" | awk '{print $1}') = "$catalog_sha" ]]
install -o root -g root -m 0755 "$pending/codex" "$root/codex"
install -o root -g root -m 0755 "$stage/runtime/node/bin/node" "$root/node"
install -o root -g root -m 0644 "$pending/runner.mjs" "$root/runner.mjs"
install -o root -g root -m 0644 "$pending/models.json" "$root/models.json"
getent group beforehi-gateway >/dev/null || groupadd --system beforehi-gateway
id beforehi-codex >/dev/null 2>&1 || useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin beforehi-codex
cat >/etc/tmpfiles.d/beforehi-agent.conf <<'EOF'
d /run/beforehi-agent          0755 root     root             -
d /run/beforehi-agent/gateways 2770 beforehi beforehi-gateway -
EOF
chmod 0644 /etc/tmpfiles.d/beforehi-agent.conf
systemd-tmpfiles --create /etc/tmpfiles.d/beforehi-agent.conf
cat >/etc/systemd/system/beforehi-codex.socket <<'EOF'
[Unit]
Description=Scoped BeforeHi Codex runner
[Socket]
ListenStream=/run/beforehi-agent/runner.sock
SocketUser=beforehi
SocketMode=0600
Accept=yes
MaxConnections=3
Backlog=12
[Install]
WantedBy=sockets.target
EOF
cat >/etc/systemd/system/beforehi-codex@.service <<'EOF'
[Unit]
Description=Isolated BeforeHi Codex turn
[Service]
Type=exec
User=beforehi-codex
Group=beforehi-codex
SupplementaryGroups=beforehi-gateway
ExecStart=/opt/beforehi-agent/node /opt/beforehi-agent/runner.mjs
StandardInput=socket
StandardOutput=socket
StandardError=null
NoNewPrivileges=yes
PrivateNetwork=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectHome=yes
ProtectSystem=strict
ProtectProc=invisible
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
UMask=0077
CapabilityBoundingSet=
AmbientCapabilities=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
TemporaryFileSystem=/run:ro
BindReadOnlyPaths=/run/beforehi-agent/gateways
StateDirectory=beforehi-codex
StateDirectoryMode=0700
InaccessiblePaths=-/etc/ssh -/etc/caddy -/var/lib/postgresql -/var/lib/caddy -/var/log -/srv
TasksMax=48
CPUQuota=125%
MemoryMax=640M
LimitFSIZE=10485760
RuntimeMaxSec=48
TimeoutStopSec=3
EOF
chmod 0644 /etc/systemd/system/beforehi-codex.socket /etc/systemd/system/beforehi-codex@.service
systemd-analyze verify beforehi-codex.socket beforehi-codex@.service
systemctl daemon-reload
systemctl enable --now beforehi-codex.socket
systemctl is-active --quiet beforehi-codex.socket
runuser -u beforehi -- python3 -c '
import json,socket
with socket.socket(socket.AF_UNIX) as connection:
    connection.settimeout(7)
    connection.connect("/run/beforehi-agent/runner.sock")
    connection.sendall(b"{\"self_test\":true}\n")
    row=json.loads(connection.makefile().readline())
    assert row==dict(status="ready",isolated=True,egressBlocked=True,unprivileged=True,secretAbsent=True),row
    print(json.dumps(row))
'
