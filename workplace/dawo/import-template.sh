#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 4 ]]; then
  echo "Usage: $0 RAW_IMAGE VMID STORAGE BRIDGE" >&2
  exit 2
fi

image=$1
vmid=$2
storage=$3
bridge=$4

[[ -f "$image" && "$vmid" =~ ^[0-9]+$ ]] || {
  echo "Provide an existing raw image and a numeric VMID." >&2
  exit 2
}
[[ "$storage" =~ ^[a-zA-Z0-9_-]+$ && "$bridge" =~ ^[a-zA-Z0-9_.-]+$ ]] || {
  echo "Invalid storage or bridge name." >&2
  exit 2
}

# Proxmox rejects an existing VMID. Never modify an existing VM.
qm create "$vmid" --name twinbox-dawo-template --memory 8192 --cores 4 \
  --scsihw virtio-scsi-single --net0 "virtio,bridge=$bridge" --agent enabled=1 --vga std,memory=128
qm importdisk "$vmid" "$image" "$storage" --format raw
disk=$(qm config "$vmid" | sed -n 's/^unused0: \([^,]*\).*/\1/p')
[[ -n "$disk" ]] || { echo "Imported disk not found; inspect VM $vmid." >&2; exit 1; }
qm set "$vmid" --scsi0 "$disk" --boot order=scsi0
qm template "$vmid"
echo "DAWO template created as VM $vmid."
