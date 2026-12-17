"""Build the desktop bridge and the two Wine launchers for MetaTrader."""

import argparse
import io
import json
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile
from base64 import b64encode
from hashlib import file_digest
from importlib.metadata import distribution
from os import pathsep
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge"
LOCAL = BRIDGE / "local"
LOGO = ROOT / "public" / "brand" / "mark.png"
MT4_READER = BRIDGE / "mt4" / "MetaTraderAnalyzerReader.ex4"
sys.path.insert(0, str(ROOT))

from bridge.branding import BRIDGE_FILE_STEM, BRIDGE_NAME
from bridge.bridge_release import VERSION, package_names, remove_previous_packages


WINE_GUIDE = f"""{BRIDGE_NAME} {VERSION}

On macOS, open {BRIDGE_FILE_STEM}.command. On Linux, run {BRIDGE_FILE_STEM}.desktop.
You can also run {BRIDGE_FILE_STEM}.sh as a program from the Linux file manager.
The launcher uses the Wine prefix of an existing MT4 or MT5 installation.
Custom Wine setups can specify WINEPREFIX and METATRADER_ANALYZER_BRIDGE_WINE.
Check the terminals to share. The first column's checkbox selects or clears the list.
Use Add terminal for an installation missing from the list. Select terminal.exe for MT4 or terminal64.exe for MT5.
The bridge installs its bundled MT4 reader if it can identify the selected terminal's data folder.
For first-time setup, manually attach MetaTraderAnalyzerReader to one chart in MT4.
Follow this step whether you opened MT4 yourself or the bridge started it.
In each MT5 terminal, enable Python integration under Tools > Options > Community.
Sign in to the terminal, confirm the website address, and start the read-only bridge.
Enter the domain / IP, port, and pairing code under Connect MT4/MT5 on the website.
Loopback connections need no inbound firewall rule. For remote access, allow the
configured TCP port on the host. Allow Wine if prompted by the macOS firewall.
Automatic certificates also need public TCP 80. On a host that restricts Wine
from listening on port 80, forward public TCP 80 to an unprivileged host port
and set METATRADER_ANALYZER_BRIDGE_HTTP01_PORT to that port before running the launcher.
The bridge is stopped on first use. Later launches restore the last start or stop choice.
Enable the tray option to show the icon while the bridge is running or stopped.
Health checks and alerts cover selected terminals. Enable Send email on terminal
issues under Startup and behavior and save your SMTP settings to get alerts for
terminal and account issues.
Use Exit in the tray menu to close {BRIDGE_NAME}.
"""


def write_licenses(target, packages):
    licenses = []
    for name in packages:
        package = distribution(name)
        for item in package.files or []:
            if item.name.lower().startswith(("license", "copying", "notice")):
                source = package.locate_file(item)
                if source.is_file():
                    licenses.append((f"{name} {package.version} / {item}", source))
    python_home = Path(sys.base_prefix)
    for name in ("LICENSE.txt", "LICENSE"):
        license_file = python_home / name
        if license_file.is_file():
            licenses.append(("Python / " + name, license_file))
    for license_file in (python_home / "tcl").glob("*/license.terms"):
        licenses.append((str(license_file.relative_to(python_home)), license_file))

    target.write_text(
        "\n\n".join(f"{label}\n\n{source.read_text(encoding='utf-8', errors='replace')}"
                    for label, source in licenses),
        encoding="utf-8",
    )


def standalone_script(profile):
    source = (LOCAL / "standalone.py").read_text(encoding="utf-8")
    modules = json.loads((LOCAL / "standalone_modules.json").read_text(encoding="utf-8"))
    # Shared modules are inlined. Remove the whole local import, including
    # parenthesized names on subsequent lines, as in vite.config.ts.
    local_import = re.compile(r"^from bridge\.[\w.]+ import (?:\([^)]*\))?[^\n]*\n", re.MULTILINE)
    shared = "\n\n".join(local_import.sub("", (BRIDGE / module).read_text(encoding="utf-8"))
                         for module in modules)
    script, replacements = re.subn(
        r"(?ms)^# Shared bridge imports for the source checkout\.\n.*?^# End shared bridge imports\.\n",
        lambda _: shared, source,
    )
    if replacements != 1:
        raise ValueError("Missing shared bridge import block in the standalone bridge.")
    reader_marker = 'MT4_READER_BASE64 = ""'
    if script.count(reader_marker) != 1:
        raise ValueError("Missing MT4 reader payload marker in the standalone bridge.")
    reader_payload = b64encode(MT4_READER.read_bytes()).decode("ascii")
    script = script.replace(reader_marker, f"MT4_READER_BASE64 = {reader_payload!r}")
    if profile == "production":
        script = script.replace("DEFAULT_PAGE = DEVELOPMENT_PAGE", "DEFAULT_PAGE = PRODUCTION_PAGE")
    license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    header = "\n".join("# " + line if line else "#" for line in license_text.splitlines())
    return header + "\n\n" + script


def write_version_info(build):
    target = build / "version-info.txt"
    version = (*map(int, VERSION.split(".")), 0)
    target.write_text(f"""
VSVersionInfo(
    ffi=FixedFileInfo(filevers={version}, prodvers={version}, mask=0x3f, flags=0,
                      OS=0x40004, fileType=1, subtype=0, date=(0, 0)),
    kids=[
        StringFileInfo([StringTable('040904B0', [
            StringStruct('ProductName', {BRIDGE_NAME!r}),
            StringStruct('FileDescription', {BRIDGE_NAME!r}),
            StringStruct('FileVersion', '{VERSION}'),
            StringStruct('ProductVersion', '{VERSION}'),
        ])]),
        VarFileInfo([VarStruct('Translation', [1033, 1200])]),
    ],
)
""", encoding="utf-8")
    return target


def build_executable(build, profile):
    notices = build / "third-party-notices.txt"
    preferences = build / "build-profile.txt"
    preferences.write_text(profile, encoding="ascii")
    version = write_version_info(build)
    icon = build / f"{BRIDGE_FILE_STEM}.ico"
    with Image.open(LOGO) as image:
        image.save(icon, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    write_bridge_licenses(notices)
    subprocess.run(
        [sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--windowed",
         "--noupx", "--name", BRIDGE_FILE_STEM, "--icon", str(icon), "--version-file", str(version),
         "--paths", str(BRIDGE), "--paths", str(ROOT),
         "--add-data", str(notices) + pathsep + ".", "--collect-all", "MetaTrader5",
         "--add-data", str(ROOT / "LICENSE") + pathsep + ".",
         "--add-data", str(preferences) + pathsep + ".",
         "--add-data", str(LOGO) + pathsep + ".",
         "--add-data", str(MT4_READER) + pathsep + ".",
         "--hidden-import", "numpy",
         "--hidden-import", "pystray._win32",
         "--collect-submodules", "uvicorn",
         "--distpath", str(build / "dist"), "--workpath", str(build / "build"),
         "--specpath", str(build), str(LOCAL / "desktop.py")],
        check=True,
    )
    return build / "dist" / f"{BRIDGE_FILE_STEM}.exe"


def write_bridge_licenses(notices):
    tls_packages = ("acme", "cryptography", "cffi", "pycparser", "josepy", "PyOpenSSL", "pyrfc3339", "requests",
                    "certifi", "charset-normalizer", "idna", "urllib3")
    if sys.version_info < (3, 13):
        tls_packages += ("typing-extensions",)
    write_licenses(notices, ("MetaTrader5", "numpy", "uvicorn", "h11", "click",
                             "Pillow", "pystray", "six", "pyinstaller", *tls_packages))
    with notices.open("a", encoding="utf-8") as output:
        output.write("\n\nUpstream certificate dependency releases and source files\n")
        for name in tls_packages:
            output.write(f"{name} https://pypi.org/project/{name}/{distribution(name).version}/#files\n")


def write_mac(path, files):
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
        for name, data, mode in files:
            entry = zipfile.ZipInfo(f"{BRIDGE_FILE_STEM}/{name}")
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | mode) << 16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=1)


def write_linux(path, files):
    with tarfile.open(path, "w:gz", compresslevel=1) as archive:
        for name, data, mode in files:
            entry = tarfile.TarInfo(f"{BRIDGE_FILE_STEM}/{name}")
            entry.size = len(data)
            entry.mode = mode
            archive.addfile(entry, io.BytesIO(data))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "bridge-downloads")
    parser.add_argument("--profile", choices=("development", "production"), default="production")
    args = parser.parse_args()
    if sys.platform != "win32" or sys.maxsize <= 2**32:
        parser.error("Build these packages with 64-bit Windows Python.")
    if json.loads((ROOT / "package.json").read_text(encoding="utf-8")).get("version") != VERSION:
        parser.error(f"The {BRIDGE_NAME} version must match package.json.")
    packages = package_names(VERSION)
    target = args.output.resolve()
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="metatrader-analyzer-bridge-build-") as temp:
        build = Path(temp)
        script = build / packages["python"]
        script.write_text(standalone_script(args.profile), encoding="utf-8")
        # Exercise imports and the CLI before publishing any of the four files.
        subprocess.run([sys.executable, str(script), "--help"], cwd=build, stdout=subprocess.DEVNULL, check=True)
        executable = build_executable(build, args.profile)
        launchers = LOCAL / "launchers"
        launcher = (launchers / "wine-launcher.sh").read_text(encoding="utf-8").encode("utf-8")
        desktop = (launchers / f"{BRIDGE_FILE_STEM}.desktop").read_text(encoding="utf-8").encode("utf-8")
        shared = [(f"{BRIDGE_FILE_STEM}.exe", executable.read_bytes(), 0o644),
                  ("README.txt", WINE_GUIDE.encode("utf-8"), 0o644),
                  ("LICENSE", (ROOT / "LICENSE").read_bytes(), 0o644)]
        write_mac(build / packages["mac"], shared + [(f"{BRIDGE_FILE_STEM}.command", launcher, 0o755)])
        write_linux(build / packages["linux"], shared + [(f"{BRIDGE_FILE_STEM}.sh", launcher, 0o755),
                                                       (f"{BRIDGE_FILE_STEM}.desktop", desktop, 0o755)])
        for platform, name in packages.items():
            source = executable if platform == "windows" else build / name
            temporary = target / (name + ".tmp")
            try:
                shutil.copyfile(source, temporary)
                temporary.replace(target / name)
            finally:
                temporary.unlink(missing_ok=True)
        with (target / packages["windows"]).open("rb") as windows_package:
            windows_sha256 = file_digest(windows_package, "sha256").hexdigest()
        manifest = target / "manifest.json"
        temporary = manifest.with_suffix(".tmp")
        try:
            temporary.write_text(json.dumps({
                "version": VERSION, "profile": args.profile, **packages, "windowsSha256": windows_sha256,
            }), encoding="utf-8")
            temporary.replace(manifest)
        finally:
            temporary.unlink(missing_ok=True)
        remove_previous_packages(target)
    for name in packages.values():
        print(f"{name} {(target / name).stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
