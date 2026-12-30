"""Exercise the Proxmox template import command sequence without a hypervisor."""

import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "workplace/dawo/import-template.sh"


def test_template_import_only_sets_the_new_vm(tmp_path):
    log = tmp_path / "commands"
    qm = tmp_path / "qm"
    qm.write_text(
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$QM_LOG"\n'
        'if [ "$1" = config ]; then echo "unused0: test-storage:vm-$2-disk-0"; fi\n'
    )
    qm.chmod(0o755)
    image = tmp_path / "image.raw"
    image.touch()
    subprocess.run(
        ["bash", str(SCRIPT), str(image), "321", "test-storage", "test-bridge"],
        env={**os.environ, "PATH": f"{tmp_path}:{os.environ['PATH']}", "QM_LOG": str(log)},
        check=True,
        capture_output=True,
    )
    commands = log.read_text().splitlines()
    assert commands[0].startswith("create 321 ")
    assert commands[1].startswith("importdisk 321 ")
    assert commands[2] == "config 321"
    assert commands[3] == "set 321 --scsi0 test-storage:vm-321-disk-0 --boot order=scsi0"
    assert commands[4] == "template 321"


def test_invalid_template_input_does_not_run_qm(tmp_path):
    result = subprocess.run(
        ["bash", str(SCRIPT), str(tmp_path / "missing"), "invalid", "storage", "bridge"],
        capture_output=True,
    )
    assert result.returncode == 2
