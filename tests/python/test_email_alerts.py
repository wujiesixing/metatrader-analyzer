import unittest
from smtplib import SMTPServerDisconnected
from unittest.mock import MagicMock, call, patch

from bridge.local.email_alerts import AccountAlerts, read_email_settings, save_email_settings, send_alert_email, smtp_settings


EXAMPLE = {
    "host": "smtp.example.com", "port": "587", "security": "STARTTLS", "sender": "bridge@example.com",
    "recipient": "reader@example.com", "username": "bridge@example.com", "password": "synthetic-password",
}


class AccountAlertTests(unittest.TestCase):
    def test_sends_after_a_stable_issue_and_rearms_on_recovery(self):
        alerts = AccountAlerts()
        self.assertEqual(alerts.due({"terminal": "disconnected"}, 10), {})
        self.assertEqual(alerts.due({"terminal": "ready"}, 30), {})
        self.assertEqual(alerts.due({"terminal": "disconnected"}, 35), {})
        self.assertEqual(alerts.due({"terminal": "checking"}, 80), {})
        due = alerts.due({"terminal": "not_signed_in"}, 85)
        self.assertEqual(due, {"terminal": 35})
        alerts.complete(due, True, 85)
        self.assertEqual(alerts.due({"terminal": "checking"}, 100), {})
        self.assertEqual(alerts.due({"terminal": "offline"}, 120), {})
        self.assertEqual(alerts.due({"terminal": "ready"}, 130), {})
        self.assertEqual(alerts.due({"terminal": "disconnected"}, 135), {})
        self.assertEqual(alerts.due({"terminal": "disconnected"}, 165), {"terminal": 135})

    def test_groups_issues_and_waits_to_retry_smtp_failures(self):
        alerts = AccountAlerts()
        statuses = {"one": "offline", "two": "account_mismatch", "three": "checking"}
        self.assertEqual(alerts.due(statuses, 0), {})
        due = alerts.due(statuses, 30)
        self.assertEqual(due, {"one": 0, "two": 0})
        alerts.complete(due, False, 30)
        self.assertEqual(alerts.due(statuses, 329), {})
        self.assertEqual(alerts.due({"two": "account_mismatch"}, 330), {"two": 0})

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
