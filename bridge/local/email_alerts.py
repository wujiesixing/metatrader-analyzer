"""Send opt-in terminal alerts through a user-configured, encrypted SMTP connection."""

import base64
import re
import smtplib
import ssl
from contextlib import suppress
from dataclasses import dataclass, field
from email.errors import HeaderParseError
from email.headerregistry import Address
from email.message import EmailMessage

import certifi

from bridge.remote.pairing_code import dpapi


ALERT_DELAY = 30
SMTP_RETRY_DELAY = 300
SMTP_MODES = ("TLS", "STARTTLS")
ACCOUNT_ALERT_STATUSES = {
    "offline", "disconnected", "not_signed_in", "terminal_unavailable", "mt4_indicator_required",
    "terminal_mismatch", "account_mismatch",
}


@dataclass(frozen=True)
class SmtpSettings:
    host: str
    port: int
    security: str
    sender: str
    recipient: str
    username: str
    password: str = field(repr=False)


def smtp_settings(values):
    keys = ("host", "port", "security", "sender", "recipient", "username", "password")
    if not all(isinstance(values.get(key), str) for key in keys):
        raise ValueError("Complete the SMTP settings.")
    host, port, security, sender, recipient, username = (values[key].strip() for key in keys[:-1])
    password = values["password"]
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,252}", host) or not re.fullmatch(r"[0-9]{1,5}", port):
        raise ValueError("Enter a valid SMTP host and port.")
    if not 1 <= int(port) <= 65535 or security not in SMTP_MODES:
        raise ValueError("Enter a valid SMTP host and port.")
    try:
        mailboxes = [Address(addr_spec=value) for value in (sender, recipient)]
        if not all(address.username and address.domain for address in mailboxes):
            raise ValueError
    except (HeaderParseError, ValueError, IndexError):
        raise ValueError("Enter one valid sender address and one recipient address.") from None
    if bool(username) != bool(password) or any(ord(char) < 32 or ord(char) > 126 for char in username + password):
        raise ValueError("Enter both the SMTP username and app password, or leave both empty.")
    return SmtpSettings(host, int(port), security, sender, recipient, username, password)


def save_email_settings(values):
    settings = smtp_settings(values)
    protected = base64.b64encode(dpapi(settings.password.encode(), "CryptProtectData")).decode() if settings.password else ""
    return {
        "enabled": True, "host": settings.host, "port": str(settings.port), "security": settings.security,
        "sender": settings.sender, "recipient": settings.recipient, "username": settings.username,
        "protectedPassword": protected,
    }


def read_email_settings(stored):
    stored = stored if isinstance(stored, dict) else {}
    values = {key: stored.get(key, default) for key, default in (
        ("host", ""), ("port", "465"), ("security", "TLS"), ("sender", ""), ("recipient", ""), ("username", ""),
    )}
    values = {key: value if isinstance(value, str) else "" for key, value in values.items()}
    values["password"] = ""
    enabled = stored.get("enabled") is True
    protected = stored.get("protectedPassword")
    if protected:
        try:
            if not isinstance(protected, str) or len(protected) > 8192:
                raise ValueError
            values["password"] = dpapi(base64.b64decode(protected, validate=True), "CryptUnprotectData").decode()
        except (AttributeError, OSError, ValueError):
            enabled = False
    return values, enabled


def send_alert_email(settings, subject, body):
    email = EmailMessage()
    email["From"] = settings.sender
    email["To"] = settings.recipient
    email["Subject"] = subject
    email.set_content(body)
    context = ssl.create_default_context(cafile=certifi.where())
    if settings.security == "TLS":
        connection = smtplib.SMTP_SSL(settings.host, settings.port, timeout=12, context=context)
    elif settings.security == "STARTTLS":
        connection = smtplib.SMTP(settings.host, settings.port, timeout=12)
    else:
        raise ValueError("An encrypted SMTP mode is required.")
    try:
        if settings.security == "STARTTLS":
            connection.starttls(context=context)
        if settings.username:
            connection.login(settings.username, settings.password)
        connection.send_message(email)
    finally:
        # Delivery is decided by the SMTP reply to DATA. A failed QUIT after
        # acceptance must not cause the same alert to be sent again.
        with suppress(OSError):
            connection.quit()
        with suppress(OSError):
            connection.close()


class AccountAlerts:
    """Group concurrent failures and send once per outage until a healthy check."""

    def __init__(self):
        self.since = {}
        self.sent = set()
        self.retry_after = 0

    def due(self, statuses, now):
        unhealthy = {key for key, state in statuses.items() if state in ACCOUNT_ALERT_STATUSES}
        unresolved = {key for key, state in statuses.items() if state != "ready"}
        self.sent.intersection_update(unresolved)
        self.since = {key: self.since[key] for key in unresolved & self.since.keys()}
        for key in unhealthy:
            self.since.setdefault(key, now)
        if now < self.retry_after:
            return {}
        return {key: self.since[key] for key in unhealthy - self.sent if now - self.since[key] >= ALERT_DELAY}

    def complete(self, outages, success, now):
        if success:
            self.sent.update(key for key, since in outages.items() if self.since.get(key) == since)
            self.retry_after = 0
        else:
            self.retry_after = now + SMTP_RETRY_DELAY
