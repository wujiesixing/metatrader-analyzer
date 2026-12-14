import unittest
from smtplib import SMTPServerDisconnected
from unittest.mock import MagicMock, call, patch

from bridge.local.email_alerts import TerminalAlerts, read_email_settings, save_email_settings, send_alert_email, smtp_settings


EXAMPLE = {
    "host": "smtp.example.com", "port": "587", "security": "STARTTLS", "sender": "bridge@example.com",
    "recipient": "reader@example.com", "username": "bridge@example.com", "password": "synthetic-password",
}


class TerminalAlertTests(unittest.TestCase):
    def test_one_minute_both_ways_and_no_recovery_for_unreported_issues(self):
        alerts = TerminalAlerts()
        def observe(second, state):
            return alerts.due({"one": state}, second)

        self.assertFalse(observe(0, "offline"))
        self.assertFalse(observe(59, "offline"))
        self.assertFalse(observe(60, "ready"))
        self.assertFalse(observe(120, "ready"))
        self.assertFalse(observe(121, "disconnected"))
        self.assertFalse(observe(170, "checking"))
        self.assertFalse(observe(181, "disconnected"))
        self.assertFalse(observe(240, "disconnected"))
        fault = observe(241, "not_signed_in")
        self.assertEqual(fault["one"][1], "Account issue")
        alerts.complete(fault, True, 242)
        self.assertFalse(observe(250, "ready"))
        self.assertFalse(observe(309, "ready"))
        self.assertFalse(observe(310, "disconnected"))
        self.assertFalse(observe(370, "disconnected"))
        self.assertFalse(observe(380, "ready"))
        self.assertFalse(observe(439, "ready"))
        recovery = observe(440, "ready")
        self.assertEqual(recovery["one"][1], "Recovered")
        alerts.complete(recovery, True, 441)
        self.assertFalse(observe(500, "ready"))
        self.assertFalse(observe(510, "offline"))
        self.assertIn("one", observe(570, "offline"))

    def test_grouping_unsharing_and_failed_delivery(self):
        alerts = TerminalAlerts()
        statuses = {"one": "offline", "two": "account_mismatch", "three": "checking"}
        self.assertFalse(alerts.due(statuses, 0))
        due = alerts.due(statuses, 60)
        self.assertEqual(set(due), {"one", "two"})
        alerts.complete(due, False, 60)
        statuses["one"] = "ready"
        self.assertFalse(alerts.due(statuses, 120))
        self.assertFalse(alerts.due(statuses, 359))
        retry = alerts.due(statuses, 360)
        self.assertEqual(set(retry), {"two"})
        alerts.complete(retry, True, 361)
        alerts.retain({"one"})
        self.assertFalse(alerts.due({"two": "ready"}, 370))
        self.assertFalse(alerts.due({"two": "ready"}, 430))

    def test_each_category_once_and_recovery_retry(self):
        alerts = TerminalAlerts()
        terminal = {"a": "mt5_ipc_unavailable"}
        account = {"a": "disconnected"}
        ready = {"a": "ready"}
        self.assertFalse(alerts.due(terminal, 0))
        first = alerts.due(terminal, 60)
        self.assertEqual(first["a"][1], "Terminal issue")
        self.assertFalse(alerts.due(account, 61))
        alerts.complete(first, True, 62)
        self.assertFalse(alerts.due(account, 120))
        second = alerts.due(account, 121)
        self.assertEqual(second["a"][1], "Account issue")
        alerts.complete(second, True, 122)
        self.assertFalse(alerts.due(terminal, 130))
        self.assertFalse(alerts.due(terminal, 190))
        self.assertFalse(alerts.due(ready, 200))
        recovery = alerts.due(ready, 260)
        self.assertEqual(recovery["a"][1], "Recovered")
        alerts.complete(recovery, False, 261)
        self.assertFalse(alerts.due(ready, 560))
        self.assertEqual(alerts.due(ready, 561)["a"][1], "Recovered")

    def test_saved_password_is_protected(self):
        with patch("bridge.local.email_alerts.dpapi", return_value=b"ciphertext") as dpapi:
            saved = save_email_settings(EXAMPLE)
            dpapi.assert_called_once_with(b"synthetic-password", "CryptProtectData")
        self.assertNotIn("password", saved)
        self.assertNotIn(EXAMPLE["password"], repr(saved))
        with patch("bridge.local.email_alerts.dpapi", return_value=b"synthetic-password"):
            self.assertEqual(read_email_settings(saved), (EXAMPLE, True))
        with patch("bridge.local.email_alerts.dpapi", side_effect=OSError):
            values, enabled = read_email_settings(saved)
            self.assertFalse(enabled)
            self.assertEqual(values["password"], "")

    def test_starttls_required_before_smtp_authentication(self):
        settings = smtp_settings(EXAMPLE)
        session = MagicMock()
        with patch("bridge.local.email_alerts.smtplib.SMTP", return_value=session), \
                patch("bridge.local.email_alerts.ssl.create_default_context") as tls:
            send_alert_email(settings, "Test alert", "Connection lost.")
        self.assertEqual(session.method_calls[:2], [
            call.starttls(context=tls.return_value), call.login(settings.username, settings.password),
        ])
        message = session.send_message.call_args.args[0]
        self.assertEqual(message["To"], EXAMPLE["recipient"])
        self.assertNotIn(settings.password, message.as_string())
        with patch("bridge.local.email_alerts.smtplib.SMTP", return_value=session):
            session.reset_mock()
            session.starttls.side_effect = OSError
            with self.assertRaises(OSError):
                send_alert_email(settings, "Test alert", "Connection lost.")
        session.login.assert_not_called()
        session.send_message.assert_not_called()

    def test_rejects_unencrypted_and_invalid_recipient_settings(self):
        for patch_values in ({"security": "None"}, {"recipient": "broken"},
                             {"recipient": "one@example.com, two@example.com"}, {"port": "65536"}):
            with self.subTest(patch_values=patch_values), self.assertRaises(ValueError):
                smtp_settings({**EXAMPLE, **patch_values})

    def test_server_disconnect_on_quit_does_not_retry_an_accepted_message(self):
        settings = smtp_settings({**EXAMPLE, "security": "TLS", "port": "465"})
        session = MagicMock()
        session.quit.side_effect = SMTPServerDisconnected("Connection closed after delivery")
        with patch("bridge.local.email_alerts.smtplib.SMTP_SSL", return_value=session):
            send_alert_email(settings, "Test alert", "Connection lost.")
        session.send_message.assert_called_once()
        session.quit.assert_called_once()
        session.close.assert_called_once()
