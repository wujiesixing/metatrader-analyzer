"""Run desktop subprocesses outside the MT5 reader's process restrictions."""

import ctypes
from ctypes import wintypes
from multiprocessing import get_context
import os
from pathlib import Path
import subprocess
import sys
from threading import Lock
import webbrowser

from bridge.branding import REPOSITORY_URL, WEBSITE_URL
from bridge.local.bridge_update import launch_installer
from bridge.mt4.reader_setup import install_mt4_reader_for_terminal, mt4_reader_payload
from bridge.remote.terminal_reader import terminal_path, terminal_platform
from bridge.remote.windows_terminals import terminal_processes
from bridge.local.windows_firewall import configure_windows_firewall


CONFIGURE_FIREWALL = "configure-firewall"
PREPARE_TERMINALS = "prepare-terminals"
INSTALL_UPDATE = "install-update"


def launch_missing_terminals(paths, launches, *, start_missing=True):
    running = terminal_processes()
    for path, process in list(launches.items()):
        if process.poll() is not None:
            del launches[path]
    started = 0
    failures = []
    reader_failures = []
    for value in dict.fromkeys(paths):
        path = terminal_path(value)
        if path is None:
            failures.append((value, None))
            continue
        should_start = start_missing and path not in running and path not in launches
        args = [str(path)]
        if terminal_platform(path) == "mt4":
            try:
                folder = install_mt4_reader_for_terminal(path, mt4_reader_payload())
                if folder is None and path in running:
                    reader_failures.append((str(path), "Choose the data folder under MT4 reader setup."))
                if should_start and folder == path.parent and (folder / "config" / "terminal.ini").is_file():
                    args.append("/portable")
            except (OSError, ValueError) as error:
                reader_failures.append((str(path), str(error)))
            # Another launcher may have started MT4 while we prepared its files.
            if should_start and path in terminal_processes():
                should_start = False
        if should_start:
            try:
                launches[path] = subprocess.Popen(args, cwd=path.parent)
            except OSError as error:
                failures.append((str(path), str(error)))
            else:
                started += 1
    return started, failures, reader_failures


def serve_launch_requests(channel):
    with channel:
        if getattr(sys, "frozen", False):
            # The installed terminal must load its own DLLs, not the bridge's.
            set_dll_directory = ctypes.WinDLL("kernel32", use_last_error=True).SetDllDirectoryW
            set_dll_directory.argtypes = (wintypes.LPCWSTR,)
            set_dll_directory.restype = wintypes.BOOL
            if not set_dll_directory(None):
                return
        launches = {}
        while True:
            try:
                request = channel.recv()
                if isinstance(request, tuple) and len(request) == 4 and request[0] == INSTALL_UPDATE:
                    try:
                        launch_installer(Path(request[1]), request[2], request[3])
                    except (OSError, ValueError) as error:
                        channel.send(str(error))
                    else:
                        channel.send("")
                    continue
                if isinstance(request, tuple) and len(request) == 3 and request[0] == CONFIGURE_FIREWALL:
                    try:
                        configure_windows_firewall(request[1], request[2])
                    except (OSError, ValueError) as error:
                        channel.send(str(error))
                    else:
                        channel.send("")
                    continue
                if isinstance(request, str):
                    # Open only the bridge's two project links.
                    opened = False
                    if request in (REPOSITORY_URL, WEBSITE_URL):
                        try:
                            opened = webbrowser.open_new_tab(request)
                        except (OSError, webbrowser.Error):
                            pass
                    channel.send(opened)
                    continue
                if isinstance(request, tuple) and len(request) == 3 and request[0] == PREPARE_TERMINALS:
                    try:
                        result = launch_missing_terminals(request[1], launches, start_missing=request[2])
                    except OSError as error:
                        channel.send((0, [], [], str(error)))
                    else:
                        channel.send((*result, ""))
            except (EOFError, OSError):
                return


class TerminalLauncher:
    def __init__(self):
        context = get_context("spawn")
        self.channel, worker_channel = context.Pipe()
        self.lock = Lock()
        self.worker = context.Process(target=serve_launch_requests, args=(worker_channel,), daemon=True)
        try:
            self.worker.start()
        except BaseException:
            self.channel.close()
            raise
        finally:
            worker_channel.close()

    def _request(self, request):
        with self.lock:
            self.channel.send(request)
            return self.channel.recv()

    def launch(self, selected_paths, *, start_missing):
        return self._request((PREPARE_TERMINALS, selected_paths, start_missing))

    def configure_firewall(self, bridge_port, include_http01):
        return self._request((CONFIGURE_FIREWALL, bridge_port, include_http01))

    def open_project_link(self, url):
        return self._request(url)

    def install_update(self, path, release):
        if error := self._request((INSTALL_UPDATE, str(path), release, os.getpid())):
            raise OSError(error)

    def close(self):
        self.channel.close()
        self.worker.join(timeout=1)
        if self.worker.is_alive():
            self.worker.terminate()
            self.worker.join()
        self.worker.close()
