import hashlib
import io
import ssl
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, call, patch
from urllib.error import URLError

from bridge.bridge_release import BridgeUpdate, DOWNLOAD_BASE, VERSION, package_names, version_parts
from bridge.local import bridge_update


OLD = b"MZ previous bridge"
NEW = b"MZ newer bridge"


class BridgeUpdateTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.executable = self.root / "My bridge (1).exe"
        self.executable.write_bytes(OLD)
        major, minor, _ = version_parts(VERSION)
        version = f"{major}.{minor + 1}.0"
        self.release = BridgeUpdate(version, DOWNLOAD_BASE + package_names(version)["windows"],
                                    hashlib.sha256(NEW).hexdigest())

    def response(self, payload, url=None, content_length=None):
        stream = io.BytesIO(payload)
        stream.geturl = lambda: url or self.release.url
        stream.headers = {"Content-Length": str(len(payload) if content_length is None else content_length)}
        return stream

    def staging(self):
        path = self.root / (bridge_update.STAGE_PREFIX + "test")
        path.mkdir()
        (path / bridge_update.DOWNLOAD).write_bytes(NEW)
        (path / bridge_update.INSTALLER).write_bytes(OLD)
        return path

    @patch.object(ssl.SSLContext, "load_default_certs", autospec=True)
    def test_download_checks_integrity_and_never_edits_the_running_executable(self, load_default):
        progress = Mock()
        with patch.object(bridge_update.sys, "executable", str(self.executable)), \
                patch.object(bridge_update, "urlopen", return_value=self.response(NEW)) as get:
            candidate = bridge_update.download_update(self.release, progress=progress)
            self.assertEqual(candidate.read_bytes(), NEW)
            self.assertEqual(candidate.parent.parent, self.root)
            self.assertEqual(get.call_args.args[0].full_url, self.release.url)
            load_default.assert_called_once()
            context = get.call_args.kwargs["context"]
            self.assertTrue(context.check_hostname)
            self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
            self.assertGreater(context.cert_store_stats()["x509_ca"], 0)
            self.assertEqual(progress.call_args_list, [call(0, len(NEW)), call(len(NEW), len(NEW))])
            bridge_update.discard_update(candidate)
        self.assertEqual(list(self.root.iterdir()), [self.executable])
        self.assertEqual(self.executable.read_bytes(), OLD)

    def test_bad_checksum_incomplete_download_and_redirect_discard_the_staged_file(self):
        bad_checksum = self.response(b"MZ unexpected")
        incomplete = self.response(NEW, content_length=len(NEW) + 1)
        redirect = self.response(NEW, url="https://other.example/update.exe")
        with patch.object(bridge_update.sys, "executable", str(self.executable)):
            for response in (bad_checksum, incomplete, redirect):
                with patch.object(bridge_update, "urlopen", return_value=response), self.assertRaises(ValueError):
                    bridge_update.download_update(self.release, progress=Mock())
                self.assertEqual(list(self.root.iterdir()), [self.executable])

    def test_untrusted_download_is_not_retried_or_installed(self):
        failure = URLError(ssl.SSLCertVerificationError("untrusted"))
        with patch.object(bridge_update.sys, "executable", str(self.executable)), \
                patch.object(bridge_update, "urlopen", side_effect=failure) as get:
            with self.assertRaisesRegex(OSError, "certificate"):
                bridge_update.download_update(self.release, progress=Mock())
            get.assert_called_once()
        self.assertEqual(list(self.root.iterdir()), [self.executable])
        self.assertEqual(self.executable.read_bytes(), OLD)

    def test_worker_replaces_at_the_original_path_after_shutdown_and_cleans_previous_version(self):
        stage = self.staging()

        def reopened(executable, *_args):
            self.assertEqual(executable, self.executable)
            self.assertEqual(executable.read_bytes(), NEW)
            self.assertEqual((stage / bridge_update.BACKUP).read_bytes(), OLD)
            self.assertTrue((stage / bridge_update.ACCEPTED).is_file())
            (stage / bridge_update.READY).touch()
            return Mock()

        with patch.object(bridge_update.sys, "executable", str(stage / bridge_update.INSTALLER)), \
                patch.object(bridge_update, "wait_for_exit") as wait, \
                patch.object(bridge_update, "spawn_bridge", side_effect=reopened):
            bridge_update.apply_update(self.executable, 113, self.release.sha256)
            wait.assert_called_once_with(113)
        bridge_update.clean_finished_update(stage)
        self.assertEqual(list(self.root.iterdir()), [self.executable])
        self.assertEqual(self.executable.read_bytes(), NEW)

    def test_old_executable_is_restored_if_the_new_process_cannot_start(self):
        stage = self.staging()
        failed_process = Mock()
        failed_process.poll.return_value = 1
        with patch.object(bridge_update.sys, "executable", str(stage / bridge_update.INSTALLER)), \
                patch.object(bridge_update, "wait_for_exit"), \
                patch.object(bridge_update, "spawn_bridge", side_effect=[failed_process, Mock()]) as launch:
            with self.assertRaisesRegex(OSError, "did not start"):
                bridge_update.apply_update(self.executable, 113, self.release.sha256)
        self.assertEqual(self.executable.read_bytes(), OLD)
        self.assertEqual(launch.call_args_list, [call(self.executable, "--finish-update", stage)] * 2)
        bridge_update.clean_finished_update(stage)
        self.assertEqual(list(self.root.iterdir()), [self.executable])
