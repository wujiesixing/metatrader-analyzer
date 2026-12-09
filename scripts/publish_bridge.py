"""Publish one set of versioned bridge downloads to a GitHub tag."""

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from bridge.branding import BRIDGE_NAME
from bridge.bridge_release import VERSION, package_names


def release_assets(directory, tag):
    if tag != f"v{VERSION}":
        raise ValueError(f"The release tag must be v{VERSION}. Received {tag!r}.")
    packages = package_names(VERSION)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest != {"version": VERSION, "profile": "production", **packages}:
        raise ValueError(f"The {BRIDGE_NAME} download manifest must match the production release.")
    files = [directory / name for name in packages.values()]
    missing = [file.name for file in files if not file.is_file() or not file.stat().st_size]
    if missing:
        raise ValueError("The release is missing downloads. " + ", ".join(missing))
    return files


def publish_release(directory, tag):
    files = release_assets(directory, tag)
    command = ["gh", "release"]
    view = command + ["view", tag, "--json", "isDraft,assets"]
    existing = subprocess.run(view, capture_output=True, text=True)
    if existing.returncode == 0:
        release = json.loads(existing.stdout)
        if not release["isDraft"]:
            uploaded = {asset["name"] for asset in release["assets"]}
            missing = [file.name for file in files if file.name not in uploaded]
            if missing:
                raise ValueError(f"Published release {tag} is missing assets. " + ", ".join(missing))
            print(f"Release {tag} is published with all {BRIDGE_NAME} downloads.")
            return
    elif existing.stderr.strip() == "release not found":
        subprocess.run(command + [
            "create", tag, "--verify-tag", "--draft", "--generate-notes", "--title", f"{BRIDGE_NAME} {VERSION}",
        ], check=True)
    else:
        raise RuntimeError(f"Could not check release {tag}. {existing.stderr.strip()}")

    subprocess.run(command + ["upload", tag, *(str(file) for file in files), "--clobber"], check=True)
    subprocess.run(command + ["edit", tag, "--draft=false"], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--packages", required=True, type=Path)
    args = parser.parse_args()
    try:
        publish_release(args.packages, args.tag)
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{BRIDGE_NAME} release failed. {error}\n")


if __name__ == "__main__":
    main()
