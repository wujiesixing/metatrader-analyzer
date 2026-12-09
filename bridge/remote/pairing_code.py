"""Save a displayable pairing code using the current Windows user's DPAPI key."""

import base64
import ctypes
import json
import re
import secrets
from ctypes import wintypes
from uuid import uuid4

from bridge.remote.remote_reader import token_digest


class DataBlob(ctypes.Structure):
    _fields_ = [("length", wintypes.DWORD), ("data", ctypes.c_void_p)]


def dpapi(data, name):
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    function = getattr(crypt, name)
    function.argtypes = (
        ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob),
    )
    function.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = (ctypes.c_void_p,)
    kernel.LocalFree.restype = ctypes.c_void_p
    buffer = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.addressof(buffer))
    result = DataBlob()
    if not function(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())  # CRYPTPROTECT_UI_FORBIDDEN
    try:
        return ctypes.string_at(result.data, result.length)
    finally:
        kernel.LocalFree(result.data)


def protect_code(code):
    return base64.b64encode(dpapi(code.encode("ascii"), "CryptProtectData")).decode("ascii")


def recover_code(protected, digest):
    if not isinstance(protected, str) or not protected or len(protected) > 4096:
        return ""
    try:
        code = dpapi(base64.b64decode(protected, validate=True), "CryptUnprotectData").decode("ascii")
        return code if token_digest(code) == digest else ""
    except (OSError, ValueError):
        return ""


def has_pairing_code(settings):
    digest = settings.get("accessDigest")
    return isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest) is not None


def new_pairing_code():
    code = secrets.token_urlsafe(32)
    return code, {"accessDigest": token_digest(code), "protectedPairingCode": protect_code(code)}


def read_preferences(path):
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def save_preferences(path, changes):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"settings-{uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps({**read_preferences(path), **changes}, ensure_ascii=False), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
