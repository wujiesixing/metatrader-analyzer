import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, call, patch

from bridge.branding import REPOSITORY_URL, WEBSITE_URL
from bridge.bridge_release import DOWNLOAD_BASE, package_names
from bridge.local.terminal_launcher import INSTALL_UPDATE, launch_missing_terminals, serve_launch_requests


class TerminalLauncherTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def terminal(self, name, file="terminal64.exe"):
        path = self.root / name / file
        path.parent.mkdir()
        path.touch()
        return path.resolve()

    def test_worker_opens_only_project_pages(self):
        package = package_names("1.2.3")["windows"]
        download = DOWNLOAD_BASE + package
        requests = [REPOSITORY_URL, WEBSITE_URL, download, *(
            "https://elsewhere.example/" + package,
            DOWNLOAD_BASE + "unrelated.exe",
            DOWNLOAD_BASE + "../" + package,
            download + "?extra=1",
        )]
        channel = MagicMock()
        channel.recv.side_effect = [*requests, EOFError()]
        with patch("bridge.local.terminal_launcher.webbrowser.open_new_tab", return_value=True) as open_tab:
            serve_launch_requests(channel)
        self.assertEqual(open_tab.call_args_list, [call(url) for url in requests[:2]])
        self.assertEqual(channel.send.call_args_list, [call(True)] * 2 + [call(False)] * 5)

    @patch("bridge.local.terminal_launcher.launch_installer")
    def test_the_unguarded_launcher_starts_the_installer_and_reports_handoff_errors(self, launch):
        channel = MagicMock()
        candidate, release, pid = self.root / "download.exe", Mock(), 107
        request = INSTALL_UPDATE, str(candidate), release, pid
        channel.recv.side_effect = [request, request, EOFError()]
        launch.side_effect = [None, OSError("The installer did not start.")]

        serve_launch_requests(channel)

        self.assertEqual(launch.call_args_list, [call(candidate, release, pid)] * 2)
        self.assertEqual(channel.send.call_args_list, [call(""), call("The installer did not start.")])

    def saved_mt4_chart(self, folder):
        profile = folder / "profiles" / "Broker"
        profile.mkdir(parents=True)
        (profile.parent / "lastprofile.ini").write_text("Broker", encoding="ascii")
        chart = profile / "chart01.chr"
        chart.write_bytes(b"<chart>\r\nsymbol=EURUSD.pro\r\nperiod=60\r\n<window>\r\n</chart>\r\n")
        return chart

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes")
    def test_starts_only_a_selected_installation_that_is_not_already_running(self, scan, open_process):
        stopped = self.terminal("Stopped")
        running = self.terminal("Running")
        self.terminal("Not selected")
        scan.return_value = {running: [101, 102]}
        process = open_process.return_value
        process.poll.return_value = None
        launches = {}

        paths = (str(running), str(stopped), str(stopped))
        self.assertEqual(launch_missing_terminals(paths, launches), (1, [], []))
        open_process.assert_called_once_with([str(stopped)], cwd=stopped.parent)
        self.assertEqual(launches, {stopped: process})

        # A newly launched terminal can take time to appear in the process scan.
        self.assertEqual(launch_missing_terminals(paths, launches), (0, [], []))
        open_process.assert_called_once()

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes", return_value={})
    def test_invalid_or_failed_launch_does_not_skip_other_selected_terminals(self, _scan, open_process):
        invalid = self.terminal("Unrelated", "other.exe")
        broken = self.terminal("Broken")
        stopped = self.terminal("Stopped")
        previous = Mock()
        previous.poll.return_value = 1
        launch = Mock()
        open_process.side_effect = [OSError("Access denied"), launch]
        launches = {stopped: previous}

        started, failures, reader_failures = launch_missing_terminals((str(invalid), str(broken), str(stopped)), launches)
        self.assertEqual(started, 1)
        self.assertFalse(reader_failures)
        self.assertEqual(failures, [(str(invalid), None), (str(broken), "Access denied")])
        self.assertEqual(open_process.call_args_list, [call([str(broken)], cwd=broken.parent),
                                                     call([str(stopped)], cwd=stopped.parent)])
        self.assertEqual(launches, {stopped: launch})

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes")
    def test_prepares_selected_mt4_without_launching_or_restarting_it(self, scan, open_process):
        running = self.terminal("MT4 running", "terminal.exe")
        unopened = self.terminal("MT4 closed", "terminal.exe")
        unselected = self.terminal("Other MT4", "terminal.exe")
        for path in (running, unopened, unselected):
            (path.parent / "MQL4").mkdir()
        scan.return_value = {running: [101]}

        with patch.dict("os.environ", {"APPDATA": str(self.root / "data")}):
            self.assertEqual(launch_missing_terminals((str(running), str(unopened)), {}, start_missing=False),
                             (0, [], []))
        installed = Path("MQL4/Indicators/MetaTraderAnalyzerReader.ex4")
        self.assertTrue((running.parent / installed).is_file())
        self.assertTrue((unopened.parent / installed).is_file())
        self.assertFalse((unselected.parent / installed).exists())
        open_process.assert_not_called()

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes", return_value={})
    def test_cold_start_preserves_portable_mode_without_mounting_reader(self, _scan, open_process):
        terminal = self.terminal("Broker MT4", "terminal.exe")
        chart = self.saved_mt4_chart(terminal.parent)
        original_chart = chart.read_bytes()
        (terminal.parent / "MQL4").mkdir()
        config = terminal.parent / "config"
        config.mkdir()
        terminal_settings = config / "terminal.ini"
        terminal_settings.write_bytes(b"Owned by the user's terminal")
        (terminal.parent / "templates").mkdir()
        default_template = terminal.parent / "templates" / "default.tpl"
        default_template.write_bytes(b"Owned by the user's terminal")

        with patch.dict("os.environ", {"APPDATA": str(self.root / "data")}):
            self.assertEqual(launch_missing_terminals((str(terminal),), {}), (1, [], []))
        open_process.assert_called_once_with([str(terminal), "/portable"], cwd=terminal.parent)
        self.assertEqual(list(config.iterdir()), [terminal_settings])
        self.assertEqual(list(default_template.parent.iterdir()), [default_template])
        self.assertTrue((terminal.parent / "MQL4/Indicators/MetaTraderAnalyzerReader.ex4").is_file())
        self.assertEqual(default_template.read_bytes(), b"Owned by the user's terminal")
        self.assertEqual(chart.read_bytes(), original_chart)

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes")
    def test_concurrent_external_start_skips_launch(self, scan, open_process):
        terminal = self.terminal("MT4 starts externally", "terminal.exe")
        (terminal.parent / "MQL4").mkdir()
        scan.side_effect = [{}, {terminal: [101]}]
        with patch.dict("os.environ", {"APPDATA": str(self.root / "data")}):
            self.assertEqual(launch_missing_terminals((str(terminal),), {}), (0, [], []))
        open_process.assert_not_called()

    @patch("bridge.local.terminal_launcher.subprocess.Popen")
    @patch("bridge.local.terminal_launcher.terminal_processes", return_value={})
    def test_unknown_data_folder_keeps_normal_start(self, _scan, open_process):
        terminal = self.terminal("Uninitialized MT4", "terminal.exe")
        with patch.dict("os.environ", {"APPDATA": str(self.root / "data")}):
            self.assertEqual(launch_missing_terminals((str(terminal),), {}), (1, [], []))
        open_process.assert_called_once_with([str(terminal)], cwd=terminal.parent)
