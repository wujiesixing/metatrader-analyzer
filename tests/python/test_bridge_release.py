import io
import json
import socket
import ssl
import subprocess
import tempfile
import unittest
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch
from urllib.error import URLError

from bridge.bridge_release import BridgeUpdate, UpdateCheckError, VERSION, check_for_update, package_names, remove_previous_packages
from scripts.publish_bridge import publish_release, release_assets


DOWNLOAD_BASE = "https://test.example/bridge-downloads/"
major, minor, _ = map(int, VERSION.split("."))
NEWER_VERSION = f"{major}.{minor + 10}.0"


class BridgeReleaseTests(unittest.TestCase):
    manifest = {"version": NEWER_VERSION, "profile": "production", **package_names(NEWER_VERSION),
                "windowsSha256": sha256(b"executable").hexdigest()}

    def response(self, manifest, url=DOWNLOAD_BASE + "manifest.json"):
        stream = io.BytesIO(json.dumps(manifest).encode("utf-8"))
        stream.geturl = lambda: url
        return stream

    @patch.object(ssl.SSLContext, "load_default_certs", autospec=True)
    @patch("bridge.bridge_release.urlopen")
    def test_update_trusts_bundled_roots_even_with_empty_windows_store(self, open_url, load_default):
        open_url.return_value = self.response(self.manifest)
        check_for_update(DOWNLOAD_BASE)
        load_default.assert_called_once()
        context = open_url.call_args.kwargs["context"]
        self.assertGreater(context.cert_store_stats()["x509_ca"], 0)
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)

    @patch("bridge.bridge_release.urlopen")
    def test_failure_messages_distinguish_tls_dns_and_timeout_without_leaking_details(self, open_url):
        for reason, hint in (
            (ssl.SSLCertVerificationError("private"), "certificate"),
            (socket.gaierror("private"), "DNS"),
            (TimeoutError("private"), "timed out"),
        ):
            with self.subTest(reason=reason):
                open_url.side_effect = URLError(reason)
                with self.assertRaisesRegex(UpdateCheckError, hint) as error:
                    check_for_update(DOWNLOAD_BASE)
                self.assertNotIn("private", str(error.exception))

    @patch("bridge.bridge_release.urlopen")
    def test_newer_production_release_offers_the_verified_portable_executable(self, open_url):
        open_url.return_value = self.response(self.manifest)
        self.assertEqual(check_for_update(DOWNLOAD_BASE), BridgeUpdate(
            NEWER_VERSION, DOWNLOAD_BASE + self.manifest["windows"], self.manifest["windowsSha256"],
        ))
        request = open_url.call_args.args[0]
        self.assertEqual(request.full_url, DOWNLOAD_BASE + "manifest.json")
        self.assertEqual(request.get_method(), "GET")
        self.assertIsNone(request.data)

    @patch("bridge.bridge_release.urlopen")
    def test_current_or_older_versions_do_not_offer_a_download(self, open_url):
        for version in (VERSION, "0.9.9"):
            open_url.return_value = self.response({**self.manifest, "version": version, **package_names(version)})
            self.assertIsNone(check_for_update(DOWNLOAD_BASE))

    @patch("bridge.bridge_release.urlopen")
    def test_invalid_manifests_and_offline_checks_are_distinct_from_no_update(self, open_url):
        for fields in ({"windows": "my-backup.exe"}, {"windowsSha256": None}, {"profile": "development"},
                       {"version": "broken"}, {"version": VERSION, "windowsSha256": ""}):
            open_url.return_value = self.response({**self.manifest, **fields})
            with self.subTest(fields=fields), self.assertRaises(UpdateCheckError):
                check_for_update(DOWNLOAD_BASE)
        open_url.return_value = self.response(self.manifest, "https://other.example/manifest.json")
        with self.assertRaises(UpdateCheckError):
            check_for_update(DOWNLOAD_BASE)
        open_url.side_effect = URLError("offline")
        with self.assertRaises(UpdateCheckError):
            check_for_update(DOWNLOAD_BASE)

    def test_build_cleanup_keeps_current_packages_and_unrelated_files(self):
        keep = {*package_names(VERSION).values(), "my-backup.exe", "manifest.json"}
        previous = {
            "MetaTraderAnalyzerBridge-Windows-x64-0.9.0.exe",
            "MetaTraderAnalyzerBridge-macOS-Wine-0.9.0.zip",
            "MetaTraderAnalyzerBridge-Linux-Wine-0.9.0.tar.gz",
            "MetaTraderAnalyzerBridge-Python-0.9.0.py",
        }
        package = Path(__file__).resolve().parents[2] / "package.json"
        self.assertEqual(VERSION, json.loads(package.read_text(encoding="utf-8"))["version"])
        self.assertEqual(package_names(VERSION), {
            "windows": "MetaTraderAnalyzerBridge.exe",
            "mac": "MetaTraderAnalyzerBridge-macOS-Wine.zip",
            "linux": "MetaTraderAnalyzerBridge-Linux-Wine.tar.gz",
            "python": "MetaTraderAnalyzerBridge.py",
        })
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory)
            for filename in keep | previous:
                (target / filename).touch()
            remove_previous_packages(target)
            self.assertEqual({file.name for file in target.iterdir()}, keep)


class PublishBridgeTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.tag = f"v{VERSION}"
        packages = package_names(VERSION)
        self.files = [self.directory / name for name in packages.values()]
        self.manifest = self.directory / "manifest.json"
        self.manifest.write_text(json.dumps({
            "version": VERSION, "profile": "production", **packages, "windowsSha256": sha256(b"package").hexdigest(),
        }), encoding="utf-8")
        for file in self.files:
            file.write_bytes(b"package")

    def test_release_requires_the_current_tag_and_all_four_files(self):
        self.assertEqual(release_assets(self.directory, self.tag), self.files)
        with self.assertRaisesRegex(ValueError, "release tag must be"):
            release_assets(self.directory, f"v{NEWER_VERSION}")
        self.files[3].unlink()
        with self.assertRaisesRegex(ValueError, r"missing downloads.*MetaTraderAnalyzerBridge\.py"):
            release_assets(self.directory, self.tag)

    def test_release_rejects_development_downloads_with_the_same_version(self):
        manifest = json.loads(self.manifest.read_text(encoding="utf-8"))
        self.manifest.write_text(json.dumps({**manifest, "profile": "development"}), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "production release"):
            release_assets(self.directory, self.tag)

    def test_release_rejects_a_windows_package_that_no_longer_matches_the_manifest(self):
        (self.directory / package_names(VERSION)["windows"]).write_bytes(b"changed package")
        with self.assertRaisesRegex(ValueError, "does not match the SHA-256"):
            release_assets(self.directory, self.tag)

    @patch("scripts.publish_bridge.subprocess.run")
    def test_release_publishes_after_all_assets_upload(self, run):
        run.return_value = subprocess.CompletedProcess([], 1, "", "release not found")
        publish_release(self.directory, self.tag)
        commands = [call.args[0] for call in run.call_args_list]
        self.assertEqual([command[2] for command in commands], ["view", "create", "upload", "edit"])
        self.assertIn("--draft", commands[1])
        self.assertIn("--verify-tag", commands[1])
        self.assertEqual(commands[1][-1], f"MetaTrader Analyzer Bridge {VERSION}")
        self.assertEqual(commands[2][4:-1], list(map(str, self.files)))
        self.assertEqual(commands[3][4], "--draft=false")

    @patch("scripts.publish_bridge.subprocess.run")
    def test_upload_failure_leaves_the_existing_draft(self, run):
        run.side_effect = [subprocess.CompletedProcess([], 0, json.dumps({"isDraft": True})),
                           subprocess.CalledProcessError(1, "gh release upload")]
        with self.assertRaises(subprocess.CalledProcessError):
            publish_release(self.directory, self.tag)
        self.assertEqual([call.args[0][2] for call in run.call_args_list], ["view", "upload"])

    @patch("builtins.print")
    @patch("scripts.publish_bridge.subprocess.run")
    def test_published_files_are_not_replaced_on_rerun(self, run, _print):
        assets = [{"name": file.name} for file in self.files]
        run.return_value = subprocess.CompletedProcess([], 0, json.dumps({"isDraft": False, "assets": assets}))
        publish_release(self.directory, self.tag)
        self.assertEqual(run.call_count, 1)
