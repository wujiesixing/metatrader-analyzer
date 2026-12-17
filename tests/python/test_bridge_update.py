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

    def test_install_and_temporary_storage_are_combined_only_on_a_shared_volume(self):
        program, temp = Mock(), Mock()
        program.stat.return_value.st_dev = temp.stat.return_value.st_dev = 9
        mib = bridge_update.MIB
        free = {program: 130 * mib, temp: 260 * mib}
        with patch.object(bridge_update.shutil, "disk_usage", side_effect=lambda directory: Mock(free=free[directory])):
            with self.assertRaisesRegex(OSError, "bridge update"):
                bridge_update.check_volume_space(program, 110 * mib, temp, 220 * mib)
            temp.stat.return_value.st_dev = 12
            bridge_update.check_volume_space(program, 110 * mib, temp, 220 * mib)
            free[temp] = 100 * mib
            with self.assertRaisesRegex(OSError, "temporary drive"):
                bridge_update.check_volume_space(program, 110 * mib, temp, 220 * mib)
            free[program] = 100 * mib
            with self.assertRaisesRegex(OSError, "bridge drive"):
                bridge_update.check_volume_space(program, 110 * mib, temp, 220 * mib)

    def test_space_budget_counts_only_pending_files_and_unpacked_runtimes(self):
        with patch.object(bridge_update.sys, "_MEIPASS", str(self.root / "_MEI123"), create=True), \
                patch.object(bridge_update, "check_volume_space") as check:
            bridge_update.check_update_space(self.executable, len(NEW))
            bridge_update.check_update_space(self.executable, len(NEW), downloaded=True)
            bridge_update.check_update_space(self.executable, len(NEW), downloaded=True, installer_running=True)
        self.assertEqual(check.call_args_list, [
            call(self.root, len(NEW) + 2 * len(OLD), self.root, 192 * bridge_update.MIB),
            call(self.root, 2 * len(OLD), self.root, 192 * bridge_update.MIB),
            call(self.root, len(OLD), self.root, 96 * bridge_update.MIB),
        ])

    def test_low_space_before_download_does_not_read_payload_or_leave_staging_files(self):
        response = self.response(NEW)
        progress = Mock()
        with patch.object(bridge_update.sys, "executable", str(self.executable)), \
                patch.object(bridge_update, "urlopen", return_value=response), \
                patch.object(bridge_update.shutil, "disk_usage", return_value=Mock(free=0)), \
                patch.object(response, "read") as read, self.assertRaisesRegex(OSError, "free space"):
            bridge_update.download_update(self.release, progress=progress)
        read.assert_not_called()
        progress.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.executable])
        self.assertEqual(self.executable.read_bytes(), OLD)

    def test_unknown_download_size_reserves_the_limit_and_rechecks_before_launch(self):
        response = self.response(NEW)
        response.headers.clear()
        with patch.object(bridge_update.sys, "executable", str(self.executable)), \
                patch.object(bridge_update.sys, "frozen", True, create=True), \
                patch.object(bridge_update, "urlopen", return_value=response), \
                patch.object(bridge_update, "check_update_space", side_effect=[None, OSError("low space")]) as check, \
                patch.object(bridge_update, "spawn_bridge") as spawn:
            candidate = bridge_update.download_update(self.release, progress=Mock())
            with self.assertRaisesRegex(OSError, "low space"):
                bridge_update.launch_installer(candidate, self.release, 113)
            bridge_update.discard_update(candidate)
        self.assertEqual(check.call_args_list, [
            call(self.executable, bridge_update.MAX_DOWNLOAD),
            call(self.executable, len(NEW), downloaded=True),
        ])
        spawn.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.executable])
        self.assertEqual(self.executable.read_bytes(), OLD)

    def test_low_space_before_shutdown_keeps_current_version_running(self):
        stage = self.staging()
        with patch.object(bridge_update.sys, "executable", str(stage / bridge_update.INSTALLER)), \
                patch.object(bridge_update.shutil, "disk_usage", return_value=Mock(free=0)), \
                patch.object(bridge_update, "wait_for_exit") as wait, self.assertRaisesRegex(OSError, "free space"):
            bridge_update.apply_update(self.executable, 113, self.release.sha256)
        wait.assert_not_called()
        self.assertFalse((stage / bridge_update.ACCEPTED).exists())
        self.assertFalse((stage / bridge_update.BACKUP).exists())
        self.assertEqual(self.executable.read_bytes(), OLD)

    def test_low_space_after_exit_reopens_current_version_without_replacing_it(self):
        stage = self.staging()
        with patch.object(bridge_update.sys, "executable", str(stage / bridge_update.INSTALLER)), \
                patch.object(bridge_update, "wait_for_exit"), \
                patch.object(bridge_update, "check_update_space", side_effect=[None, OSError("low space")]), \
                patch.object(bridge_update, "spawn_bridge") as reopen, self.assertRaisesRegex(OSError, "low space"):
            bridge_update.apply_update(self.executable, 113, self.release.sha256)
        reopen.assert_called_once_with(self.executable, "--finish-update", stage)
        self.assertEqual(self.executable.read_bytes(), OLD)
        bridge_update.clean_finished_update(stage)
        self.assertEqual(list(self.root.iterdir()), [self.executable])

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
