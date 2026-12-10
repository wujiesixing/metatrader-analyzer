"""Find running MetaTrader terminals and prevent the reader from starting processes."""

import ctypes
import os
from ctypes import wintypes
from functools import lru_cache

from bridge.windows_processes import process_image


class ProcessEntry(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD), ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wintypes.DWORD), ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD), ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD), ("szExeFile", wintypes.WCHAR * 260),
    ]


class JobLimits(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong), ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD),
    ]


@lru_cache(maxsize=1)
def kernel32():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL
    kernel.CreateJobObjectW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR)
    kernel.CreateJobObjectW.restype = wintypes.HANDLE
    kernel.SetInformationJobObject.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
    kernel.SetInformationJobObject.restype = wintypes.BOOL
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    kernel.AssignProcessToJobObject.restype = wintypes.BOOL
    kernel.CreateToolhelp32Snapshot.argtypes = (wintypes.DWORD, wintypes.DWORD)
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    for function in (kernel.Process32FirstW, kernel.Process32NextW):
        function.argtypes = (wintypes.HANDLE, ctypes.POINTER(ProcessEntry))
        function.restype = wintypes.BOOL
    kernel.ProcessIdToSessionId.argtypes = (wintypes.DWORD, ctypes.POINTER(wintypes.DWORD))
    kernel.ProcessIdToSessionId.restype = wintypes.BOOL
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.GetProcessTimes.argtypes = (wintypes.HANDLE, *((ctypes.POINTER(wintypes.FILETIME),) * 4))
    kernel.GetProcessTimes.restype = wintypes.BOOL
    return kernel


def prevent_terminal_launch():
    # initialize() may start MT5. A job limited to this process blocks even
    # a launch attempted after a running terminal closes between checks.
    kernel = kernel32()

    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        limits = JobLimits(LimitFlags=0x8, ActiveProcessLimit=1)  # JOB_OBJECT_LIMIT_ACTIVE_PROCESS
        # JobObjectBasicLimitInformation. No breakaway flags are enabled.
        if not kernel.SetInformationJobObject(job, 2, ctypes.byref(limits), ctypes.sizeof(limits)):
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        # The job and its limits remain active until this process exits.
        kernel.CloseHandle(job)


def terminal_processes():
    kernel = kernel32()
    reader_session = wintypes.DWORD()
    if not kernel.ProcessIdToSessionId(os.getpid(), ctypes.byref(reader_session)):
        raise ctypes.WinError(ctypes.get_last_error())

    processes = kernel.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if processes == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    terminals = {}
    try:
        entry = ProcessEntry(dwSize=ctypes.sizeof(ProcessEntry))
        exists = kernel.Process32FirstW(processes, ctypes.byref(entry))
        while exists:
            if entry.szExeFile.casefold() in ("terminal.exe", "terminal64.exe"):
                pid = entry.th32ProcessID
                session = wintypes.DWORD()
                if (kernel.ProcessIdToSessionId(pid, ctypes.byref(session))
                        and session.value == reader_session.value and (image := process_image(pid))):
                    path = image.resolve()
                    terminals.setdefault(path, []).append(pid)
            exists = kernel.Process32NextW(processes, ctypes.byref(entry))
    finally:
        kernel.CloseHandle(processes)
    return terminals


def running_terminals():
    return {path: pids[0] for path, pids in terminal_processes().items() if len(pids) == 1}


def terminal_started_at(pid):
    kernel = kernel32()
    process = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
    if not process:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        times = [wintypes.FILETIME() for _ in range(4)]
        if not kernel.GetProcessTimes(process, *(ctypes.byref(value) for value in times)):
            raise ctypes.WinError(ctypes.get_last_error())
        created = times[0]
        ticks = (created.dwHighDateTime << 32) | created.dwLowDateTime
        return (ticks - 116444736000000000) / 10_000_000  # NT epoch to Unix seconds
    finally:
        kernel.CloseHandle(process)
