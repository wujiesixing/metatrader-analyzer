"""Download and replace the portable bridge while its executable is closed."""

import ctypes
from ctypes import wintypes
import hashlib
from http.client import HTTPException
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError
from urllib.request import Request, urlopen

from bridge.bridge_release import (
    DOWNLOAD_BASE, SHA256, VERSION, package_names, update_network_error, update_tls_context, version_parts,
)


STAGE_PREFIX = ".metatrader-analyzer-update-"
DOWNLOAD = "download.exe"
INSTALLER = "installer.exe"
BACKUP = "previous.exe"
ACCEPTED = "accepted"
CANCELLED = "cancelled"
READY = "ready"
COMPLETE = "complete"
MIB = 1024 * 1024
MAX_DOWNLOAD = 150 * MIB


def check_volume_space(program_dir, program_bytes, temp_dir, temp_bytes):
    # Stage files live alongside the EXE. PyInstaller expands each one-file
    # process on the temporary volume, which can be the same underlying disk.
    if program_dir.stat().st_dev == temp_dir.stat().st_dev:
        if shutil.disk_usage(program_dir).free < program_bytes + temp_bytes + 4 * MIB:
            raise OSError("Not enough free space for the bridge update.")
        return
    if shutil.disk_usage(program_dir).free < program_bytes + 4 * MIB:
        raise OSError("Not enough free space on the bridge drive.")
    if shutil.disk_usage(temp_dir).free < temp_bytes + 4 * MIB:
        raise OSError("Not enough free space on the temporary drive.")


def check_update_space(executable, candidate_size, *, downloaded=False, installer_running=False):
    old_size = executable.stat().st_size
    # Allow for the installer copy, rollback copy and candidate. A rename
    # installs the candidate in place. Already staged files cost no extra space.
    program_bytes = old_size if installer_running else 2 * old_size
    if not downloaded:
        program_bytes += candidate_size
    runtime_dir = getattr(sys, "_MEIPASS", None)
    temp_dir = Path(runtime_dir).resolve().parent if runtime_dir else Path(tempfile.gettempdir()).resolve()
    # A current ~37 MiB build expands to ~76 MiB. The next build's expanded
    # size is unknown. Budget for the installer and a new or rolled-back app.
    temp_bytes = max(96 * MIB, 3 * max(candidate_size, old_size))
    if not installer_running:
        temp_bytes += max(96 * MIB, 3 * old_size)
    check_volume_space(executable.parent, program_bytes, temp_dir, temp_bytes)


def stage_directory(directory, executable):
    directory = Path(directory)
    if (not directory.name.startswith(STAGE_PREFIX) or directory.resolve() != directory
            or directory.parent != executable.parent or not directory.is_dir()):
        raise ValueError("Invalid bridge update directory.")
    return directory


def check_release(release):
    version = version_parts(release.version)
    if (version is None or version <= version_parts(VERSION) or not SHA256.fullmatch(release.sha256)
            or release.url != DOWNLOAD_BASE + package_names(release.version)["windows"]):
        raise ValueError("Invalid bridge update release.")


def verify_download(path, digest):
    if not SHA256.fullmatch(digest) or path.resolve() != path or not path.is_file():
        raise ValueError("Invalid bridge update file.")
    with path.open("rb") as file:
        if file.read(2) != b"MZ":
            raise ValueError("The update is not a Windows executable.")
        file.seek(0)
        if hashlib.file_digest(file, "sha256").hexdigest() != digest:
            raise ValueError("The update checksum does not match.")


def download_update(release, *, progress):
    check_release(release)
    executable = Path(sys.executable).resolve()
    directory = Path(tempfile.mkdtemp(prefix=STAGE_PREFIX, dir=executable.parent))
    path = directory / DOWNLOAD
    try:
        request = Request(release.url, headers={"Accept": "application/octet-stream", "Cache-Control": "no-cache"})
        with urlopen(request, timeout=20, context=update_tls_context()) as response, path.open("xb") as file:
            if response.geturl() != release.url:
                raise ValueError("The bridge download was redirected.")
            raw_size = response.headers.get("Content-Length")
            total = int(raw_size) if raw_size is not None else None
            if total is not None and not 0 < total <= MAX_DOWNLOAD:
                raise ValueError("Invalid bridge download size.")
            check_update_space(executable, total or MAX_DOWNLOAD)
            received = 0
            progress(received, total)
            while chunk := response.read(1024 * 1024):
                received += len(chunk)
                if received > (total or MAX_DOWNLOAD):
                    raise ValueError("The bridge download is too large.")
                file.write(chunk)
                progress(received, total)
            if total is not None and received != total:
                raise ValueError("The bridge download is incomplete.")
        verify_download(path, release.sha256)
        return path
    except (OSError, ValueError, HTTPException) as error:
        discard_update(path)
        if isinstance(error, URLError):
            raise OSError(update_network_error(error)) from error
        if isinstance(error, HTTPException):
            raise OSError("The bridge download was interrupted.") from error
        raise


def remove_stage(directory):
    # A failed rollback may leave the only copy of the previous executable here.
    if (directory / BACKUP).exists() and not (directory / COMPLETE).is_file():
        return False
    try:
        for name in (INSTALLER, DOWNLOAD, BACKUP, ACCEPTED, CANCELLED, READY, COMPLETE):
            (directory / name).unlink(missing_ok=True)
        directory.rmdir()
    except OSError:
        return False
    return True


def discard_update(path):
    executable = Path(sys.executable).resolve()
    if path.name == DOWNLOAD:
        remove_stage(stage_directory(path.parent, executable))


def spawn_bridge(executable, *arguments):
    return subprocess.Popen([str(executable), *map(str, arguments)], cwd=executable.parent,
                            env={**os.environ, "PYINSTALLER_RESET_ENVIRONMENT": "1"})


def await_signal(path, process, timeout):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if path.is_file():
            return True
        if process.poll() is not None:
            return path.is_file()
        time.sleep(0.1)
    return False


def launch_installer(path, release, pid):
    if not getattr(sys, "frozen", False):
        raise ValueError("Use the packaged bridge to install updates.")
    check_release(release)
    executable = Path(sys.executable).resolve()
    directory = stage_directory(path.parent, executable)
    if path != directory / DOWNLOAD:
        raise ValueError("Invalid bridge update file.")
    verify_download(path, release.sha256)
    check_update_space(executable, path.stat().st_size, downloaded=True)
    installer = directory / INSTALLER
    with executable.open("rb") as source, installer.open("xb") as output:
        shutil.copyfileobj(source, output)
    worker = spawn_bridge(installer, "--apply-update", executable, pid, release.sha256)
    if not await_signal(directory / ACCEPTED, worker, 20):
        (directory / CANCELLED).touch()
        raise OSError("The bridge installer could not start.")


def wait_for_exit(pid):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if not handle:
        error = ctypes.get_last_error()
        if error == 87:  # The process has already exited.
            return
        raise ctypes.WinError(error)
    try:
        if kernel.WaitForSingleObject(handle, 25_000) != 0:
            raise OSError("The running bridge did not exit for the update.")
    finally:
        kernel.CloseHandle(handle)


def move_executable(source, target):
    # The one-file bootloader can still hold the image briefly after Python exits.
    deadline = time.monotonic() + 10
    while True:
        try:
            source.replace(target)
            return
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.2)


def apply_update(executable, pid, digest):
    installer = Path(sys.executable).resolve()
    executable = Path(executable)
    directory = stage_directory(installer.parent, executable)
    if (installer.name != INSTALLER or executable.resolve() != executable or executable.suffix.lower() != ".exe"
            or not executable.is_file() or not 0 < pid < 2**32):
        raise ValueError("Invalid bridge installation.")
    candidate = directory / DOWNLOAD
    backup = directory / BACKUP
    if backup.exists():
        raise ValueError("A bridge update is already in progress.")
    with installer.open("rb") as file:
        installed_digest = hashlib.file_digest(file, "sha256").hexdigest()
    verify_download(executable, installed_digest)
    verify_download(candidate, digest)
    check_update_space(executable, candidate.stat().st_size, downloaded=True, installer_running=True)
    (directory / ACCEPTED).touch()
    wait_for_exit(pid)
    if (directory / CANCELLED).exists():
        return

    replaced = False
    try:
        check_update_space(executable, candidate.stat().st_size, downloaded=True, installer_running=True)
        shutil.copyfile(executable, backup)
        move_executable(candidate, executable)
        replaced = True
        process = spawn_bridge(executable, "--finish-update", directory)
        if not await_signal(directory / READY, process, 25):
            raise OSError("The updated bridge did not start.")
    except OSError:
        if replaced:
            move_executable(backup, executable)
        else:
            backup.unlink(missing_ok=True)
        spawn_bridge(executable, "--finish-update", directory)
        (directory / COMPLETE).touch()
        raise

    (directory / COMPLETE).touch()


def mark_update_ready(directory):
    directory = stage_directory(directory, Path(sys.executable).resolve())
    (directory / READY).touch()
    return directory


def clean_finished_update(directory):
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        if (directory / COMPLETE).is_file() and remove_stage(directory):
            return
        time.sleep(0.2)
