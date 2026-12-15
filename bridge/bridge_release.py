"""Published version and download metadata for the desktop bridge."""

import json
import re
import socket
import ssl
from dataclasses import dataclass
from http.client import HTTPException
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from bridge.branding import BRIDGE_FILE_STEM, BRIDGE_VERSION as VERSION, WEBSITE_URL

DOWNLOAD_BASE = WEBSITE_URL + "bridge-downloads/"
MANIFEST_LIMIT = 16_384
SHA256 = re.compile(r"[0-9a-f]{64}")
FIXED_PACKAGES = {
    "windows": f"{BRIDGE_FILE_STEM}.exe",
    "mac": f"{BRIDGE_FILE_STEM}-macOS-Wine.zip",
    "linux": f"{BRIDGE_FILE_STEM}-Linux-Wine.tar.gz",
    "python": f"{BRIDGE_FILE_STEM}.py",
}
LEGACY_VERSIONED_PACKAGE = re.compile("|".join(
    rf"{BRIDGE_FILE_STEM}-{platform}-[0-9]+\.[0-9]+\.[0-9]+\.{re.escape(extension)}"
    for platform, extension in (
        ("Windows-x64", "exe"),
        ("macOS-Wine", "zip"),
        ("Linux-Wine", "tar.gz"),
        ("Python", "py"),
    )
))


def package_names(_version=None):
    return dict(FIXED_PACKAGES)


def version_parts(version):
    if isinstance(version, str) and re.fullmatch(r"[0-9]{1,6}(?:\.[0-9]{1,6}){2}", version):
        return tuple(map(int, version.split(".")))
    return None


def remove_previous_packages(directory):
    keep = set(package_names().values())
    for path in directory.glob("*"):
        if path.name not in keep and path.is_file() and LEGACY_VERSIONED_PACKAGE.fullmatch(path.name):
            path.unlink(missing_ok=True)


@dataclass(frozen=True)
class BridgeUpdate:
    version: str
    url: str
    sha256: str


class UpdateCheckError(Exception):
    """The published version could not be verified."""


def update_tls_context():
    # The release publisher imports this module without the desktop dependencies.
    import certifi

    # Some VPS images have very few installed roots. Keep local trust as well.
    context = ssl.create_default_context()
    context.load_verify_locations(cafile=certifi.where())
    return context


def update_network_error(error):
    if isinstance(error, HTTPError):
        return "The update server returned an HTTP error."
    reason = error.reason if isinstance(error, URLError) else error
    if isinstance(reason, ssl.SSLCertVerificationError):
        return "Cannot verify the update server certificate. Check the system clock and network."
    if isinstance(reason, ssl.SSLError):
        return "Could not establish a secure connection to the update server."
    if isinstance(reason, socket.gaierror):
        return "Could not resolve the update server address. Check DNS."
    if isinstance(reason, TimeoutError):
        return "The update server timed out. Try again later."
    return "Could not reach the update server. Check the network and proxy settings."


def check_for_update(download_base):
    manifest_url = download_base + "manifest.json"
    request = Request(manifest_url, headers={"Accept": "application/json", "Cache-Control": "no-cache"})
    try:
        with urlopen(request, timeout=5, context=update_tls_context()) as response:
            if response.geturl() != manifest_url:
                raise UpdateCheckError("Unexpected manifest redirect.")
            body = response.read(MANIFEST_LIMIT + 1)
        if len(body) > MANIFEST_LIMIT:
            raise UpdateCheckError("Oversized manifest.")
        manifest = json.loads(body)
    except (OSError, HTTPException) as error:
        raise UpdateCheckError(update_network_error(error)) from error
    except (ValueError, RecursionError) as error:
        raise UpdateCheckError("Invalid update manifest.") from error

    if not isinstance(manifest, dict):
        raise UpdateCheckError("Invalid update manifest.")
    version = manifest.get("version")
    published = version_parts(version)
    filename = FIXED_PACKAGES["windows"]
    digest = manifest.get("windowsSha256")
    if (published is None or manifest.get("profile") != "production" or manifest.get("windows") != filename
            or not isinstance(digest, str) or not SHA256.fullmatch(digest)):
        raise UpdateCheckError("Invalid release metadata.")
    if published <= version_parts(VERSION):
        return None
    return BridgeUpdate(version, download_base + filename, digest)
