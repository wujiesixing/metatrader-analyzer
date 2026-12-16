from pathlib import Path
from queue import SimpleQueue
import sys
from tempfile import TemporaryDirectory
import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch

from bridge.local.desktop_language import display_language
from bridge.local.desktop_settings import endpoint


class DesktopSettingsTests(unittest.TestCase):
    def test_empty_values_use_the_local_defaults(self):
        address = endpoint("", "")
        self.assertTrue(address.local)
        self.assertEqual((address.listen, address.port, address.address), ("127.0.0.1", 8765, "http://127.0.0.1:8765"))
        self.assertEqual(endpoint("localhost", "9100").display, "127.0.0.1:9100")
        self.assertEqual(endpoint("::1", "9100").display, "[::1]:9100")

    def test_external_address_only_uses_https(self):
        address = endpoint("VPS.Example", "443")
        self.assertFalse(address.local)
        self.assertEqual((address.address, address.display), ("https://vps.example", "vps.example:443"))
        for host, port in (("127.1", "8765"), ("http://vps.example", "8765"), ("vps.example:8443", ""), ("", "65536")):
            with self.subTest(host=host, port=port):
                with self.assertRaises(ValueError):
                    endpoint(host, port)

    @patch.dict("os.environ", {"METATRADER_ANALYZER_BRIDGE_HOST": "Linux", "LC_ALL": "zh_CN.UTF-8"})
    def test_language_defaults_to_system_and_accepts_an_override(self):
        self.assertEqual(display_language("system"), "zh")
        self.assertEqual(display_language("en"), "en")


@unittest.skipUnless(sys.platform == "win32", "Windows desktop bridge")
class DesktopLifecycleTests(unittest.TestCase):
    def setUp(self):
        from bridge.local.desktop import ReaderWindow

        self.desktop = ReaderWindow

    def test_mt4_reader_installs_only_into_the_matching_data_folder(self):
        from bridge.mt4.reader_setup import MT4_READER_NAME, install_mt4_reader, mt4_reader_payload

        with TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            terminal = root / "MT4 installation" / "terminal.exe"
            terminal.parent.mkdir()
            terminal.touch()
            appdata = root / "AppData"
            data_root = appdata / "MetaQuotes" / "Terminal"
            matched = data_root / "Matched"
            unrelated = data_root / "Unrelated"
            for folder, origin in ((matched, terminal.parent), (unrelated, root / "Another MT4")):
                (folder / "MQL4").mkdir(parents=True)
                (folder / "origin.txt").write_text(str(origin), encoding="utf-16")

            with patch.dict("os.environ", {"APPDATA": str(appdata)}):
                payload = mt4_reader_payload()
                with self.assertRaisesRegex(ValueError, "highlighted MT4 terminal"):
                    install_mt4_reader(terminal, unrelated, payload)
                self.assertFalse((unrelated / "MQL4" / "Indicators").exists())
                install_mt4_reader(terminal, matched, payload)
                indicators = matched / "MQL4" / "Indicators"
                indicator = indicators / MT4_READER_NAME
                self.assertEqual(indicator.read_bytes(), payload)
                original_mtime = indicator.stat().st_mtime_ns
                install_mt4_reader(terminal, matched, payload)
                self.assertEqual(indicator.stat().st_mtime_ns, original_mtime)
                self.assertEqual(list(indicators.iterdir()), [indicator])

    def test_background_launch_starts_only_a_previously_running_bridge(self):
        for settings in ({}, {"bridgeEnabled": False}, {"bridgeEnabled": True}):
            with self.subTest(settings=settings):
                window = SimpleNamespace(stored=settings, server=None, update_tray=Mock(), minimize=Mock(),
                                         launch_selected_terminals=Mock(), start_at_sign_in=Mock(get=lambda: True),
                                         minimize_to_tray=Mock(get=lambda: True))
                window.start = Mock(side_effect=lambda: setattr(window, "server", object()))
                self.desktop.restore_desktop_state(window, background=True)
                expected_running = settings.get("bridgeEnabled") is True
                self.assertEqual(window.start.called, expected_running)
                self.assertEqual(window.launch_selected_terminals.called, not expected_running)
                window.update_tray.assert_called_once()
                window.minimize.assert_called_once()

    def test_stopping_saves_off_but_exiting_a_running_bridge_keeps_on(self):
        for method, enabled in ((self.desktop.stop, False), (self.desktop.exit, True)):
            with self.subTest(method=method.__name__):
                window = SimpleNamespace(server=SimpleNamespace(started=True, should_exit=False),
                                         update_controls=Mock(), set_status=Mock(), remember_bridge_state=Mock(),
                                         tray_ready=True, tray=Mock(), destroy=Mock())
                method(window)
                self.assertTrue(window.server.should_exit)
                window.remember_bridge_state.assert_called_once_with(enabled)
                self.assertEqual(window.tray.stop.called, method is self.desktop.exit)

    def test_closing_a_stopped_bridge_minimizes_when_the_tray_is_enabled(self):
        window = SimpleNamespace(server=None, minimize_to_tray=Mock(get=lambda: True), minimize=Mock(), exit=Mock())
        window.update_in_progress = False
        self.desktop.close(window)
        window.minimize.assert_called_once()
        window.exit.assert_not_called()

    def update_window(self):
        window = SimpleNamespace(
            check_updates=Mock(get=lambda: True), checking_release=False, manual_check=False,
            update_in_progress=False, update_dialog=None, offered_updates=set(), events=SimpleQueue(),
            update_link=Mock(), grab_current=Mock(return_value=None), after=Mock(), offer_update=Mock(),
            launcher=Mock(), t=lambda text, **fields: text.format(**fields),
        )
        window.refresh_update_link = self.desktop.refresh_update_link.__get__(window)
        window.finish_update_check = self.desktop.finish_update_check.__get__(window)
        return window

    @patch.object(sys, "frozen", True, create=True)
    def test_update_prompt_waits_for_an_open_dialog_and_skips_seen_versions(self):
        release = SimpleNamespace(version="42.0.0")
        window = self.update_window()
        window.grab_current.return_value = object()
        window.finish_update_check(release, None)
        window.after.assert_called_once_with(250, window.finish_update_check, release, None)
        window.grab_current.return_value = None
        window.offered_updates = {release.version}
        window.finish_update_check(release, None)
        window.offer_update.assert_not_called()
        window.check_updates.get = lambda: False
        window.manual_check = True
        window.finish_update_check(release, None)
        window.offer_update.assert_called_once_with(release)

    @patch("bridge.local.desktop.messagebox")
    @patch("bridge.local.desktop.check_for_update", return_value=None)
    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    def test_manual_check_joins_startup_check_and_reports_success_or_error(self, thread, check, dialogs):
        from bridge.bridge_release import UpdateCheckError
        window = self.update_window()
        self.desktop.start_update_check(window, manual=False)
        self.desktop.start_update_check(window)
        self.desktop.start_update_check(window)
        check.assert_called_once()
        self.assertTrue(window.checking_release)
        window.update_link.configure.assert_called_with(text="Checking for updates…", state="disabled")
        event, result = window.events.get_nowait()
        self.assertEqual(event, "update-checked")
        window.finish_update_check(*result)
        dialogs.showinfo.assert_called_once()
        self.assertEqual(dialogs.showinfo.call_args.args[0], "Check for updates")
        self.assertFalse(window.checking_release)
        window.update_link.configure.assert_called_with(text="Check for updates", state="normal")
        check.side_effect = UpdateCheckError("Could not establish a secure connection to the update server.")
        self.desktop.start_update_check(window)
        window.finish_update_check(*window.events.get_nowait()[1])
        dialogs.showwarning.assert_called_once_with(
            "Check for updates", "Could not establish a secure connection to the update server.", parent=window,
        )
        self.desktop.start_update_check(window, manual=False)
        window.finish_update_check(*window.events.get_nowait()[1])
        dialogs.showwarning.assert_called_once()
        window.update_in_progress = True
        self.desktop.start_update_check(window)
        self.assertEqual(thread.call_count, 3)

    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    @patch("bridge.local.desktop.download_update")
    def test_antivirus_block_is_not_installed(self, download, _thread):
        error = OSError("blocked")
        error.winerror = 225
        download.side_effect = error
        window = self.update_window()
        window.update_later, window.update_now, window.update_note, window.update_progress = Mock(), Mock(), Mock(), Mock()
        window.update_heading, window.update_summary, window.update_note_label = Mock(), Mock(), Mock()
        self.desktop.begin_update(window, Mock())
        event, detail = window.events.get_nowait()
        self.assertEqual(event, "update-blocked")
        self.desktop.update_failed(window, detail, blocked=True)
        self.assertIn("Do not restore", window.update_summary.configure.call_args.kwargs["text"])
        window.update_now.pack_forget.assert_called_once()
        window.update_later.configure.assert_called_once_with(text="Close")
        window.launcher.install_update.assert_not_called()

    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    @patch("bridge.local.desktop.discard_update")
    @patch("bridge.local.desktop.download_update")
    def test_failed_update_handoff_discards_the_download_and_allows_retry(self, download, discard, _thread):
        release = SimpleNamespace(version="42.0.0")
        staged = Path("fixture.exe")
        launcher = Mock()
        launcher.install_update.side_effect = OSError("Launcher unavailable")

        def stage(_release, *, progress):
            progress(100, 200)
            return staged

        download.side_effect = stage
        window = SimpleNamespace(update_in_progress=False, update_later=Mock(), update_now=Mock(),
                                 update_note=Mock(), update_note_label=Mock(), update_progress=Mock(), t=lambda text: text,
                                 launcher=launcher, events=SimpleQueue())

        self.desktop.begin_update(window, release)
        self.desktop.begin_update(window, release)

        launcher.install_update.assert_called_once_with(staged, release)
        download.assert_called_once()
        discard.assert_called_once_with(staged)
        self.assertEqual(window.events.get_nowait(), ("update-progress", (100, 200)))
        self.assertEqual(window.events.get_nowait(), ("update-installing", None))
        event, detail = window.events.get_nowait()
        self.assertEqual(event, "update-error")
        self.desktop.update_failed(window, detail)
        self.assertFalse(window.update_in_progress)
        window.update_now.configure.assert_called_once_with(text="Retry")
        window.update_now.state.assert_called_with(["!disabled"])
        window.update_later.state.assert_called_with(["!disabled"])

    def test_update_handoff_uses_normal_exit_to_keep_the_bridge_state(self):
        window = SimpleNamespace(update_in_progress=True, events=SimpleQueue(), exit=Mock(), stop=Mock())
        window.events.put(("exit", None))  # An earlier tray request must not interrupt the handoff.
        window.events.put(("update-installed", None))
        self.desktop.poll(window)
        self.assertFalse(window.update_in_progress)
        window.exit.assert_called_once_with()
        window.stop.assert_not_called()

    def test_terminal_order_uses_the_installation_name_and_numeric_suffix(self):
        from bridge.local.desktop import terminal_sort_key

        root = Path.cwd()
        first = root / "Z installations" / "Example MT5 1" / "terminal64.exe"
        second = root / "A installations" / "Example MT5 2" / "terminal64.exe"
        tenth = root / "A installations" / "Example MT5 10" / "terminal64.exe"
        eleventh = root / "A installations" / "Example MT5 11" / "terminal64.exe"
        self.assertEqual(sorted([tenth, eleventh, first, second], key=terminal_sort_key),
                         [first, second, tenth, eleventh])

    def test_mail_checkbox_waits_for_successful_save(self):
        window = self.selection_window()
        window.email_alerts_enabled = Mock(get=lambda: True)
        window.email_config = None
        window.stored = {}
        window.edit_email_alerts = Mock()

        window.toggle_email_alerts()

        window.email_alerts_enabled.set.assert_called_once_with(False)
        window.edit_email_alerts.assert_called_once_with()
        window.save_changes.assert_not_called()
        self.assertIsNone(window.email_config)

        settings = {
            "enabled": True, "host": "smtp.example.com", "port": "465", "security": "TLS",
            "sender": "sender@example.com", "recipient": "recipient@example.com",
        }
        window.save_changes.return_value = False
        self.assertFalse(window.save_email_alerts(settings))
        self.assertIsNone(window.email_config)
        window.email_alerts_enabled.set.assert_called_once_with(False)

        window.save_changes.return_value = True
        self.assertTrue(window.save_email_alerts(settings))
        self.assertIsNotNone(window.email_config)
        window.email_alerts_enabled.set.assert_called_with(True)

    def test_unchecking_mail_keeps_the_saved_settings(self):
        window = self.selection_window()
        window.email_alerts_enabled = Mock(get=lambda: False)
        window.email_config = object()
        window.edit_email_alerts = Mock()
        stored = {"enabled": True, "host": "smtp.example.com", "protectedPassword": "fixture"}
        window.stored = {"emailAlerts": stored}

        window.save_changes.return_value = False
        window.toggle_email_alerts()
        self.assertIsNotNone(window.email_config)
        window.email_alerts_enabled.set.assert_called_once_with(True)

        window.save_changes.return_value = True
        window.toggle_email_alerts()
        window.save_changes.assert_called_with({"emailAlerts": {**stored, "enabled": False}})
        self.assertTrue(stored["enabled"])
        self.assertIsNone(window.email_config)
        window.email_alerts_enabled.set.assert_called_with(False)
        window.edit_email_alerts.assert_not_called()

    def selection_window(self):
        window = object.__new__(self.desktop)
        window.local = False
        window.language = "en"
        window.local_sources = {}
        window.remote_sources = {}
        window.remote_pending = set()
        window.pending_terminals = None
        window.next_terminal_probe = 0
        window.events = SimpleQueue()
        window.bridge_id = "selection-test"
        window.installed = set()
        window.manual_terminals = set()
        window.running = {}
        window.terminals = Mock()
        window.server = SimpleNamespace(started=True, should_exit=False, config=SimpleNamespace(app=SimpleNamespace(sources={})))
        window.startup_registered = True
        window.after = Mock()
        window.watch_terminal_health = Mock()
        window.terminal_health = {}
        window.email_alerts = Mock()
        window.update_table = Mock()
        window.save_changes = Mock(return_value=True)
        window.set_status = Mock()
        return window

    def test_checked_terminals_follow_login_and_server_changes_in_one_save(self):
        from time import monotonic
        from bridge.local.desktop import remote_source
        from bridge.remote.terminal_reader import ReadOnlyTerminals, TerminalHealth

        window = self.selection_window()
        window.email_config = None
        terminals = ReadOnlyTerminals(Mock(), lambda: window.running.copy())
        for pid, name in enumerate(("terminal.exe", "terminal64.exe"), 100):
            path = Path.cwd() / name
            window.running[path] = pid
            details = dict(terminal=str(path), data_path=str(path.parent), login="123", server="Broker")
            window.remote_sources[path] = remote_source(window.bridge_id, path, details)
            changed = {**details, "login": "456"} if pid == 100 else {**details, "server": "Other"}
            terminals.health[path] = TerminalHealth(pid, monotonic() + 25, 123, "ready", changed)

        original = window.remote_sources.copy()
        changes = {}
        rows = terminals.roster(original.values(), allow_stale=False, changed_accounts=changes)
        self.assertTrue(all(row["login"] == "123" and row["status"] == "account_mismatch" for row in rows))
        window.update_terminal_health(original, {row["id"]: row for row in rows}, changes)
        self.assertEqual(window.selected_terminals, set(original))
        window.save_changes.assert_called_once()
        self.assertEqual(len(window.save_changes.call_args.args[0]["remoteSources"]), 2)
        for path, old in original.items():
            source = window.remote_sources[path]
            self.assertNotIn(old.id, window.server.config.app.sources)
            self.assertIs(window.server.config.app.sources[source.id], source)
            self.assertTrue(source.matches(terminals.health[path].identity))
            self.assertEqual(window.terminal_health[path][1]["status"], "ready")
        self.assertTrue(all(row["status"] == "ready" for row in terminals.roster(window.remote_sources.values())))

    def test_account_change_never_revives_an_unchecked_or_unconfirmed_terminal(self):
        from time import monotonic
        from bridge.local.desktop import remote_source
        from bridge.remote.terminal_reader import ReadOnlyTerminals, TerminalHealth

        path = Path.cwd() / "terminal64.exe"
        details = dict(terminal=str(path), data_path=str(path.parent), login="123", server="Broker")
        for reason in ("uncheck", "restart", "new_folder", "disconnected", "save_failed"):
            with self.subTest(reason=reason):
                window = self.selection_window()
                window.email_config = None
                window.running[path] = 100
                old = remote_source(window.bridge_id, path, details)
                window.remote_sources[path] = old
                original = window.remote_sources.copy()
                terminals = ReadOnlyTerminals(Mock(), lambda: window.running.copy())
                identity = {**details, "login": "456"}
                if reason == "new_folder":
                    identity["data_path"] = str(path.parent / "other")
                status = "disconnected" if reason == "disconnected" else "ready"
                terminals.health[path] = TerminalHealth(100, monotonic() + 25, 123, status, identity)
                changes = {}
                rows = terminals.roster([old], allow_stale=False, changed_accounts=changes)
                if reason == "uncheck":
                    window.remote_sources.clear()
                elif reason == "restart":
                    window.running[path] += 1
                elif reason == "save_failed":
                    window.save_changes.return_value = False
                window.update_terminal_health(original, {row["id"]: row for row in rows}, changes)
                self.assertEqual(window.remote_sources, {} if reason == "uncheck" else original)
                self.assertEqual(window.save_changes.call_count, int(reason == "save_failed"))

    def test_checked_mt4_keeps_setup_visible_and_usable_with_mt5_highlighted(self):
        mt4 = Path.cwd() / "MT4 fixture" / "terminal.exe"
        mt5 = Path.cwd() / "MT5 fixture" / "terminal64.exe"
        for local in (True, False):
            with self.subTest(local=local):
                window = self.selection_window()
                window.local = local
                if local:
                    window.local_sources = {mt4: Mock(), mt5: Mock()}
                else:
                    window.remote_pending = {mt4, mt5}
                window.table = Mock()
                window.table.selection.return_value = (str(mt5),)
                window.terminal_detail = Mock()
                window.mt4_update_notice = Mock()
                window.install_reader_button = Mock()
                window.install_mt4_reader_for_terminal = Mock()

                window.update_details()
                window.install_reader_button.grid.assert_called_once_with()
                window.terminal_detail.configure.assert_called_once_with(text=str(mt5.parent))
                window.install_selected_mt4_reader()
                window.install_mt4_reader_for_terminal.assert_called_once_with(mt4)

                window.local_sources.pop(mt4, None)
                window.remote_pending.discard(mt4)
                window.update_details()
                window.install_reader_button.grid_remove.assert_called_once_with()

    @patch("bridge.local.desktop.monotonic")
    def test_terminal_health_emails_confirmed_faults_and_masks_account_numbers(self, clock):
        from bridge.local.email_alerts import TerminalAlerts
        from bridge.remote.terminal_reader import LocalSource

        window = self.selection_window()
        terminal = Path.cwd() / "Test Terminal" / "terminal64.exe"
        source = LocalSource.from_path(terminal)
        window.local = True
        window.local_sources = {terminal: source}
        window.email_config = object()
        window.email_alerts = TerminalAlerts()
        window.sending_email = False
        window.send_email = Mock()
        rows = {source.id: {"status": "disconnected", "label": source.label, "platform": "mt5", "login": "12345678"}}

        clock.return_value = -10
        window.update_terminal_health(window.local_sources, {source.id: {"status": "checking"}})
        self.assertEqual(window.next_health_check, -9)
        clock.return_value = 0
        window.update_terminal_health(window.local_sources, rows)
        window.send_email.assert_not_called()
        clock.return_value = 60
        window.update_terminal_health(window.local_sources, rows)
        config, _, body, complete = window.send_email.call_args.args
        self.assertIs(config, window.email_config)
        self.assertIn("Account issue", body)
        self.assertIn("5678", body)
        self.assertNotIn("12345678", body)
        complete(True)
        clock.return_value = 60
        window.update_terminal_health(window.local_sources, rows)
        window.send_email.assert_called_once()

        rows[source.id]["status"] = "mt5_ipc_unavailable"
        window.update_terminal_health(window.local_sources, rows)
        clock.return_value = 120
        window.update_terminal_health(window.local_sources, rows)
        self.assertEqual(window.send_email.call_count, 2)
        body = window.send_email.call_args.args[2]
        self.assertIn("Terminal issue", body)
        self.assertIn("Tools > Options > Community", body)

        window.send_email.call_args.args[3](True)
        rows[source.id]["status"] = "ready"
        clock.return_value = 135
        window.update_terminal_health(window.local_sources, rows)
        self.assertEqual(window.send_email.call_count, 2)
        clock.return_value = 195
        window.update_terminal_health(window.local_sources, rows)
        _, subject, body, complete = window.send_email.call_args.args
        self.assertIn("recovered", subject)
        self.assertIn("Recovered", body)
        self.assertNotIn("12345678", body)
        complete(True)
        window.local_sources.clear()
        clock.return_value = 210
        window.update_terminal_health({terminal: source}, rows)
        self.assertEqual(window.send_email.call_count, 3)
        self.assertEqual(window.terminal_health, {})

    def test_multiple_checked_mt4_readers_can_be_chosen_with_mt5_highlighted(self):
        first = Path.cwd() / "MT4 fixture 2" / "terminal.exe"
        second = Path.cwd() / "MT4 fixture 10" / "terminal.exe"
        mt5 = Path.cwd() / "MT5 fixture" / "terminal64.exe"
        window = self.selection_window()
        window.remote_pending = {first, second, mt5}
        window.table = Mock()
        window.table.selection.return_value = (str(mt5),)
        window.mt4_reader_menu = Mock()
        window.install_reader_button = Mock()
        window.install_reader_button.winfo_rootx.return_value = 10
        window.install_reader_button.winfo_rooty.return_value = 20
        window.install_reader_button.winfo_height.return_value = 24
        window.install_mt4_reader_for_terminal = Mock()

        window.install_selected_mt4_reader()

        window.install_mt4_reader_for_terminal.assert_not_called()
        options = [call.kwargs for call in window.mt4_reader_menu.add_command.call_args_list]
        self.assertEqual([option["label"] for option in options], [str(first.parent), str(second.parent)])
        window.mt4_reader_menu.tk_popup.assert_called_once_with(10, 44)
        options[1]["command"]()
        window.install_mt4_reader_for_terminal.assert_called_once_with(second)

        window.install_mt4_reader_for_terminal.reset_mock()
        window.table.selection.return_value = (str(first),)
        window.install_selected_mt4_reader()
        window.install_mt4_reader_for_terminal.assert_called_once_with(first)
        window.mt4_reader_menu.tk_popup.assert_called_once_with(10, 44)

    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    def test_offline_selection_waits_for_a_verified_account(self, _thread):
        window = self.selection_window()
        terminal = Path.cwd() / "Test Terminal" / "terminal64.exe"
        window.installed = {terminal}
        window.toggle_terminal(terminal)
        self.assertEqual(window.selected_terminals, {terminal})
        self.assertEqual(window.remote_sources, {})
        self.assertEqual(window.server.config.app.sources, {})
        self.assertEqual(len(window.server.config.app.pending_sources), 1)
        window.save_changes.assert_called_with({"remoteSources": [], "remotePendingTerminals": [str(terminal)]})
        window.terminals.identify.assert_not_called()

        window.running = {terminal: 101}
        identity = {"login": "123", "server": "Fixture", "terminal": str(terminal), "data_path": str(terminal.parent)}
        window.terminals.identify.side_effect = [ValueError("Waiting for sign-in"), identity]
        window.check_pending_terminals()
        window.poll()
        self.assertEqual(window.remote_pending, {terminal})
        self.assertEqual(window.server.config.app.sources, {})
        window.next_terminal_probe = 0
        window.check_pending_terminals()
        window.poll()
        self.assertEqual(window.remote_sources[terminal].login, "123")
        self.assertEqual(window.remote_pending, set())
        self.assertEqual(len(window.server.config.app.sources), 1)
        self.assertEqual(window.server.config.app.pending_sources, {})
        self.assertEqual(window.save_changes.call_args.args[0]["remotePendingTerminals"], [])

        window.check_pending_terminals(immediate=True)
        self.assertEqual(window.terminals.identify.call_count, 2)

    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    def test_clearing_the_roster_discards_an_in_flight_account(self, _thread):
        window = self.selection_window()
        online = Path.cwd() / "Test Online" / "terminal64.exe"
        offline = Path.cwd() / "Test Offline" / "terminal64.exe"
        window.installed = {online, offline}
        window.running = {online: 101}
        window.terminals.identify.return_value = {
            "login": "123", "server": "Fixture", "terminal": str(online), "data_path": str(online.parent),
        }
        window.toggle_all_terminals()
        self.assertEqual(window.selected_terminals, {online, offline})
        window.terminals.identify.assert_called_once_with(online)
        window.toggle_all_terminals()
        window.poll()
        self.assertEqual(window.selected_terminals, set())
        self.assertEqual(window.server.config.app.sources, {})

    @patch("bridge.local.desktop.Thread", side_effect=lambda *, target, daemon: Mock(start=target))
    def test_auto_start_includes_selected_offline_terminals(self, _thread):
        window = self.selection_window()
        terminal = Path.cwd() / "Test Offline" / "terminal64.exe"
        window.remote_pending.add(terminal)
        window.start_selected_terminals = Mock(get=lambda: True)
        window.launcher = Mock()
        window.launching_terminals = False
        window.show_launch_message = Mock()
        window.launch_selected_terminals()
        window.launcher.launch.assert_called_once_with((str(terminal),), start_missing=True)

    def test_mt4_reader_version_matches_source_and_desktop_warns_when_outdated(self):
        from bridge.branding import MT4_READER_VERSION

        source = (Path(__file__).resolve().parents[2] / "bridge" / "mt4" / "MetaTraderAnalyzerReader.mq4").read_text(encoding="utf-8")
        self.assertIn(f'const string ReaderVersion = "{MT4_READER_VERSION}";', source)

        mt4 = Path.cwd() / "MT4 Alpha" / "terminal.exe"
        window = SimpleNamespace(
            checked_mt4_terminals=lambda: {mt4},
            terminal_health={mt4: (object(), {"status": "ready", "readerOutdated": True, "readerVersion": "1.00"})},
            selected_terminals={mt4},
            sources={},
            table=Mock(selection=lambda: ()),
            terminal_detail=Mock(),
            mt4_update_notice=Mock(),
            install_reader_button=Mock(),
            t=lambda text, **fields: text.format(**fields),
        )
        window.outdated_mt4_terminals = lambda: self.desktop.outdated_mt4_terminals(window)
        with patch("bridge.local.desktop.is_mt4_reader_file_current", return_value=True):
            self.desktop.update_details(window)
        window.mt4_update_notice.grid.assert_called_once()
        self.assertIn("MT4 Alpha", window.mt4_update_notice.configure.call_args.kwargs["text"])
        self.assertIn(MT4_READER_VERSION, window.mt4_update_notice.configure.call_args.kwargs["text"])

        window.terminal_health[mt4] = (object(), {"status": "ready", "readerVersion": MT4_READER_VERSION})
        window.mt4_update_notice.reset_mock()
        with patch("bridge.local.desktop.is_mt4_reader_file_current", return_value=True):
            self.desktop.update_details(window)
        window.mt4_update_notice.grid_remove.assert_called_once()
