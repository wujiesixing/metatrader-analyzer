"""Keep one bridge window per product in the Windows desktop session."""

import ctypes
from ctypes import wintypes

from bridge.branding import BRIDGE_FILE_STEM


def run_desktop(background, create_window):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateEventW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateEventW.restype = wintypes.HANDLE
    kernel.SetEvent.argtypes = (wintypes.HANDLE,)
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)

    ctypes.set_last_error(0)
    event = kernel.CreateEventW(None, False, False, rf"Local\{BRIDGE_FILE_STEM}.Activate")
    result = ctypes.get_last_error()
    if not event:
        raise ctypes.WinError(result)
    try:
        if result == 183:  # ERROR_ALREADY_EXISTS
            if not background:
                kernel.SetEvent(event)
            return

        window = create_window()

        def activate():
            if kernel.WaitForSingleObject(event, 0) == 0:  # WAIT_OBJECT_0
                window.deiconify()
                window.lift()
                window.focus_force()
            window.after(150, activate)

        window.after(150, activate)
        window.mainloop()
    finally:
        kernel.CloseHandle(event)
