"""Published version and download metadata for the desktop bridge."""

import json
import re
from dataclasses import dataclass
from http.client import HTTPException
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


def check_for_update(download_base):
    manifest_url = download_base + "manifest.json"
    request = Request(manifest_url, headers={"Accept": "application/json", "Cache-Control": "no-cache"})
    try:
        with urlopen(request, timeout=5) as response:
            if response.geturl() != manifest_url:
                return None
            body = response.read(MANIFEST_LIMIT + 1)
        if len(body) > MANIFEST_LIMIT:
            return None
        manifest = json.loads(body)
    except (OSError, HTTPException, ValueError):
        return None

    if not isinstance(manifest, dict):
        return None
    version = manifest.get("version")
    published = version_parts(version)
    if published is None or published <= version_parts(VERSION):
        return None

    filename = package_names(version)["windows"]
    digest = manifest.get("windowsSha256")
    if manifest.get("profile") == "production" and manifest.get("windows") == filename and (
        isinstance(digest, str) and SHA256.fullmatch(digest)
    ):
        return BridgeUpdate(version, download_base + filename, digest)
    return None
