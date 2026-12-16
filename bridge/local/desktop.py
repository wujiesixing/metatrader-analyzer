"""Run the MetaTrader Analyzer Bridge desktop reader and its connection settings."""

import argparse
import json
from multiprocessing import freeze_support
import os
import queue
import re
import sys

if __name__ == "__main__":
    freeze_support()

import tkinter as tk
import webbrowser
from dataclasses import asdict
from http.client import HTTPException
from pathlib import Path
from threading import Event, Thread
from time import monotonic
from tkinter import filedialog, messagebox, ttk
from tkinter.font import Font
from tkinter.scrolledtext import ScrolledText
from uuid import NAMESPACE_URL, uuid4, uuid5

import pystray
import uvicorn
from PIL import Image, ImageDraw, ImageTk

if not getattr(sys, "frozen", False):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from bridge.branding import BRIDGE_FILE_STEM, BRIDGE_NAME, MT4_READER_VERSION, REPOSITORY_URL, WEBSITE_URL
from bridge.bridge_release import DOWNLOAD_BASE, VERSION, UpdateCheckError, check_for_update
from bridge.desktop_instance import run_desktop
from bridge.local.bridge_update import apply_update, clean_finished_update, discard_update, download_update, mark_update_ready
from bridge.local.desktop_email import show_email_settings
from bridge.local.desktop_language import LANGUAGES, display_language, message
from bridge.local.desktop_settings import AUTOMATIC, CERTIFICATE_MODES, NONE, PEM, endpoint
from bridge.local.email_alerts import (
    ALERT_CATEGORIES, RECOVERED, TerminalAlerts, read_email_settings, send_alert_email, smtp_settings,
)
from bridge.local.startup import configure_startup
from bridge.local.terminal_launcher import TerminalLauncher
from bridge.local.windows_firewall import FIREWALL_ERROR, supports_windows_firewall
from bridge.mt4.reader_setup import install_mt4_reader, is_mt4_reader_file_current, mt4_reader_payload
from bridge.remote.automatic_certificate import AutomaticCertificate, CHALLENGE_PORT, TERMS, challenge_listen_port
from bridge.remote.pairing_code import has_pairing_code, new_pairing_code, read_preferences, recover_code, save_preferences
from bridge.remote.remote_reader import (LOCAL_HOST, LOCAL_PORT, MAX_SOURCES, LocalReader, ReloadableCertificate,
                                        RemoteReader, index_sources)
from bridge.remote.terminal_reader import (
    LocalSource, Source, installed_terminals, mt4_data_folders, open_windows_reader, terminal_path, terminal_platform,
)


TITLE = BRIDGE_NAME
SETTINGS_ROOT = Path(os.environ.get("LOCALAPPDATA", Path.home()))
SETTINGS = SETTINGS_ROOT / BRIDGE_FILE_STEM / "settings.json"
ASSETS = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
LOGO = ASSETS / "mark.png" if getattr(sys, "frozen", False) else ASSETS.parents[1] / "public" / "brand" / "mark.png"
DEVELOPMENT_PAGE = "http://127.0.0.1:5173/"
CERTIFICATE_LABELS = ("None", "Automatic (Let's Encrypt)", "Existing PEM files")
ACCOUNT_CHECK_INTERVAL = 15
TERMINAL_STATUS = {
    "ready": "Connected", "offline": "Offline", "disconnected": "Disconnected",
    "not_signed_in": "Not signed in", "terminal_unavailable": "Read unavailable",
    "mt5_ipc_unavailable": "MT5 connection failed",
    "mt4_indicator_required": "MT4 reader inactive", "terminal_mismatch": "Terminal mismatch",
    "account_mismatch": "Account changed", "connection_unknown": "Connection unknown",
    "checking": "Checking…",
}
MT5_IPC_HINT = "In MT5, check Python integration under Tools > Options > Community."


def build_profile():
    try:
        profile = (ASSETS / "build-profile.txt").read_text(encoding="ascii").strip()
    except OSError:
        profile = "development"
    return "production" if profile == "production" else "development"


def sources_from(entries, source_type):
    sources = {}
    for item in entries if isinstance(entries, list) else ():
        try:
            source = source_type(**item)
            sources[Path(source.terminal)] = source
        except (TypeError, ValueError):
            continue
    return sources


def remote_source(bridge_id, path, details):
    identity = json.dumps((bridge_id, os.path.normcase(details["terminal"]),
                           os.path.normcase(details["data_path"]), details["login"], details["server"].strip().casefold()))
    label = (path.parent.name or str(path.parent))[:80]
    return Source(id=uuid5(NAMESPACE_URL, identity).hex, label=label, **details)


def terminal_sort_key(path):
    name = path.parent.name or str(path.parent)
    parts = re.split(r"([0-9]+)", name.casefold())
    return tuple(int(part) if index % 2 else part for index, part in enumerate(parts)), str(path).casefold()


class ReaderWindow(tk.Tk):
    def __init__(self, background, terminals, *, terminal=None, origin=None, launcher=None, launcher_error="",
                 finishing_update=False):
        super().__init__()
        self.title(f"{TITLE} {VERSION}")
        self.icon = tk.PhotoImage(file=str(LOGO))
        self.iconphoto(True, self.icon)
        self.minsize(790, 560)
        self.geometry(f"920x{min(710, max(560, self.winfo_screenheight() - 90))}")
        self.protocol("WM_DELETE_WINDOW", self.close)
        self.bind("<Unmap>", self.window_minimized)
        self.terminals = terminals
        self.launcher = launcher
        self.launcher_error = launcher_error
        self.launching_terminals = False
        self.terminal_launch_requested = None
        self.launch_message = ("", "", {})
        self.events = queue.SimpleQueue()
        self.server = None
        self.certificate = None
        self.managed = None
        self.renewal_worker = None
        self.next_certificate_check = 0
        self.tray = None
        self.tray_ready = False
        self.minimize_pending = False
        self.update_dialog = None
        self.checking_release = False
        self.manual_check = False
        self.offered_updates = set()
        self.update_in_progress = False
        self.startup_registered = False
        self.pending_terminals = None
        self.next_terminal_probe = 0
        self.next_health_check = 0
        self.health_worker = None
        self.terminal_health = {}
        self.email_config = None
        self.email_window = None
        self.sending_email = False
        self.email_alerts = TerminalAlerts()
        self.running = {}
        self.installed = set()
        self.status_message = ("", "", {})
        self.firewall_warning = ""

        self.stored = stored = read_preferences(SETTINGS)
        self.language_choice = stored.get("language") if stored.get("language") in LANGUAGES else "system"
        self.language = display_language(self.language_choice)
        email_preferences = stored.get("emailAlerts")
        email_values, email_enabled = read_email_settings(email_preferences)
        if email_enabled:
            try:
                self.email_config = smtp_settings(email_values)
            except ValueError:
                pass
        if self.email_config is None and isinstance(email_preferences, dict) and email_preferences.get("enabled") is True:
            self.status_message = ("Check the email alert settings.", "", {})
        self.email_alerts_enabled = tk.BooleanVar(value=self.email_config is not None)
        self.bridge_id = stored.get("bridgeId") or str(uuid4())
        if not has_pairing_code(stored):
            try:
                _, credentials = new_pairing_code()
                saved = {**stored, "bridgeId": self.bridge_id, **credentials}
                save_preferences(SETTINGS, saved)
                stored.update(saved)
            except OSError as error:
                self.status_message = ("Could not save bridge settings.", str(error), {})
        self.access_digest = stored.get("accessDigest", "")
        self.pairing_code = tk.StringVar(value=recover_code(stored.get("protectedPairingCode"), self.access_digest))
        self.accepted_terms = stored.get("acceptedLetsEncryptTerms") is True
        manual = stored.get("manualTerminals")
        self.manual_terminals = {path for value in manual if (path := terminal_path(value))} if isinstance(manual, list) else set()
        self.local_sources = sources_from(stored.get("localSources"), LocalSource)
        self.remote_sources = sources_from(stored.get("remoteSources"), Source)
        waiting = stored.get("remotePendingTerminals")
        self.remote_pending = {path for entry in waiting if (path := terminal_path(entry))} if isinstance(waiting, list) else set()
        self.remote_pending.difference_update(self.remote_sources)
        if path := terminal_path(terminal):
            self.local_sources[path] = LocalSource.from_path(path)
        self.profile = build_profile()
        page = WEBSITE_URL if self.profile == "production" else DEVELOPMENT_PAGE
        host = stored.get("host") or LOCAL_HOST
        self.local = True
        try:
            self.local = endpoint(host, "").local
        except ValueError:
            pass
        allowed = stored.get("origin") or page
        previous_default = WEBSITE_URL if stored.get("profile") == "production" else DEVELOPMENT_PAGE
        if self.local and allowed in (previous_default, previous_default.rstrip("/")):
            allowed = page
        self.fields = {
            "host": tk.StringVar(value=host),
            "port": tk.StringVar(value=stored.get("port") or LOCAL_PORT),
            "origin": tk.StringVar(value=origin or allowed),
            "cert": tk.StringVar(value=stored.get("cert", "")),
            "key": tk.StringVar(value=stored.get("key", "")),
        }
        self.certificate_mode = stored.get("certificateMode") if stored.get("certificateMode") in CERTIFICATE_MODES else NONE
        self.start_at_sign_in = tk.BooleanVar(value=stored.get("startup", True))
        self.start_selected_terminals = tk.BooleanVar(value=stored.get("start_selected_terminals") is True)
        self.minimize_to_tray = tk.BooleanVar(value=stored.get("tray", True))
        self.check_updates = tk.BooleanVar(value=stored.get("check_updates") is not False)
        self.status = tk.StringVar()
        self.content = None
        self.style_widgets()
        self.build_form()
        self.fields["host"].trace_add("write", self.address_changed)
        self.fields["port"].trace_add("write", self.address_changed)
        self.after(0, self.discover_terminals)
        self.after(150, self.poll)
        self.after(10_000, self.reload_certificate)
        if self.check_updates.get() and getattr(sys, "frozen", False) and self.launcher and not finishing_update:
            self.start_update_check(manual=False)
        self.after_idle(lambda: self.restore_desktop_state(background))

    @property
    def sources(self):
        return self.local_sources if self.local else self.remote_sources

    @property
    def selected_terminals(self):
        return set(self.local_sources) if self.local else self.remote_sources.keys() | self.remote_pending

    def t(self, text, **fields):
        return message(self.language, text, **fields)

    def set_status(self, text, detail="", **fields):
        self.status_message = (text, detail, fields)
        self.show_status()

    def show_status(self):
        text, detail, fields = self.status_message
        parts = (self.t(text, **fields), self.t(detail), self.t(self.firewall_warning))
        status = " ".join(part for part in parts if part)
        self.status.set(status)
        if status:
            self.connection_status.pack(fill="x", pady=(8, 0))
        else:
            self.connection_status.pack_forget()
        self.after_idle(self.fit_window)

    def style_widgets(self):
        style = ttk.Style(self)
        themes = style.theme_names()
        for theme in ("vista", "xpnative", "winnative"):
            if theme in themes:
                style.theme_use(theme)
                break
        font = ("Microsoft YaHei UI", 10) if self.language == "zh" else ("Segoe UI", 10)
        background, surface = "#f4f5f7", "#ffffff"
        text, muted = "#20242a", "#515a69"
        style.configure(".", font=font)
        self.configure(background=background)
        style.configure("TFrame", background=background)
        style.configure("Card.TFrame", background=surface)
        style.configure("Field.TFrame", background=surface)
        style.configure("Preferences.TFrame", background=surface)
        style.configure("TLabel", background=background, foreground=text, font=font)
        style.configure("Card.TLabel", background=surface, foreground=text)
        style.configure("Hint.TLabel", background=surface, foreground=muted, font=(font[0], 9))
        style.configure("Title.TLabel", font=(font[0], 21, "bold"))
        style.configure("Heading.TLabel", background=surface, font=(font[0], 13, "bold"))
        style.configure("Version.TLabel", foreground=muted)
        style.configure("Preferences.TCheckbutton", background=surface, padding=4)
        style.map("Preferences.TCheckbutton", background=[("active", "#eaf1fb")])
        self.size_form_controls(style)
        style.configure("Terminals.Treeview", rowheight=max(26, round(self.winfo_fpixels("22p"))), font=font,
                        background=surface, fieldbackground=surface)
        style.map("Terminals.Treeview", background=[("selected", "#e6effb")], foreground=[("selected", "#183858")])
        style.configure("Terminals.Treeview.Heading", font=(font[0], 10, "bold"), padding=(6, 4))
        style.layout("Terminals.Treeview.Item", [
            ("Treeitem.padding", {"sticky": "nswe", "children": [("Treeitem.image", {"sticky": ""})]})
        ])

    def size_form_controls(self, style):
        horizontal_padding = {"TEntry": 7, "Pairing.TEntry": 7, "TCombobox": 6, "TButton": 11, "Primary.TButton": 18}
        vertical_padding = 4
        for name, horizontal in horizontal_padding.items():
            style.configure(name, padding=(horizontal, vertical_padding))

        # Native borders and fonts contribute different heights even with identical padding.
        probes = (
            ("TEntry", ttk.Entry(self)),
            ("Pairing.TEntry", ttk.Entry(self, style="Pairing.TEntry", state="readonly", font=("Consolas", 10))),
            ("TCombobox", ttk.Combobox(self, state="readonly")),
            ("TButton", ttk.Button(self, text=self.t("Browse"))),
            ("Primary.TButton", ttk.Button(self, style="Primary.TButton", default="active",
                                           text=self.t("Start bridge"))),
        )
        heights = {name: widget.winfo_reqheight() for name, widget in probes}
        height = max(heights.values())
        for name, widget in probes:
            widget.destroy()
            extra = height - heights[name]
            horizontal = horizontal_padding[name]
            top = vertical_padding + extra // 2
            bottom = vertical_padding + extra - extra // 2
            style.configure(name, padding=(horizontal, top, horizontal, bottom))

    def add_link(self, parent, text, command):
        style = ttk.Style(self)
        background = style.lookup("TFrame", "background")
        font = style.lookup(".", "font")
        link_font = Font(root=self, font=font)
        link_font.configure(underline=True)
        link = tk.Button(parent, text=self.t(text), command=command, font=link_font,
                         foreground="#175b9a", activeforeground="#0a3c68",
                         background=background, activebackground=background,
                         highlightbackground=background, highlightcolor="#175b9a", highlightthickness=1,
                         relief="flat", borderwidth=0, padx=4, pady=3, cursor="hand2", takefocus=True)
        link.link_font = link_font
        link.bind("<Return>", lambda _event: link.invoke())
        return link

    def build_form(self):
        if self.content:
            self.content.destroy()
        self.content = ttk.Frame(self, padding=(20, 16))
        self.content.pack(fill="both", expand=True)
        self.content.columnconfigure(0, weight=1)
        self.content.rowconfigure(1, weight=1)
        heading = ttk.Frame(self.content)
        heading.grid(row=0, column=0, sticky="ew", pady=(0, 14))
        self.header_mark = self.icon.subsample(max(1, self.icon.width() // 36))
        ttk.Label(heading, image=self.header_mark).pack(side="left", padx=(0, 10))
        ttk.Label(heading, text=TITLE, style="Title.TLabel").pack(side="left")
        ttk.Label(heading, text=VERSION, style="Version.TLabel").pack(side="left", padx=(10, 0))
        language = ttk.Combobox(heading, state="readonly", width=15,
                                values=(self.t("System language"), "English", "简体中文"))
        language.current(LANGUAGES.index(self.language_choice))
        language.pack(side="right")
        language.bind("<<ComboboxSelected>>", self.change_language)

        body = ttk.Frame(self.content)
        body.grid(row=1, column=0, sticky="nsew")
        body.columnconfigure(0, minsize=420, weight=4)
        body.columnconfigure(1, minsize=320, weight=3)
        body.rowconfigure(0, weight=1)
        self.build_connection(body)
        self.build_terminals(body)
        self.build_preferences()

        footer = ttk.Frame(self.content)
        footer.grid(row=3, column=0, sticky="ew")
        footer.columnconfigure(0, weight=1)
        links = ttk.Frame(footer)
        links.grid(row=1, column=0, sticky="w")
        self.add_link(links, "Licenses", self.show_licenses).pack(side="left", padx=(0, 8))
        self.add_link(links, "GitHub", lambda: self.open_project_link(REPOSITORY_URL)).pack(side="left", padx=(0, 8))
        self.add_link(links, "MetaTrader Analyzer website", lambda: self.open_project_link(WEBSITE_URL)).pack(side="left")
        self.update_link = self.add_link(footer, "Check for updates", self.start_update_check)
        self.update_link.grid(row=1, column=1, sticky="e")
        self.refresh_update_link()
        self.update_table()
        self.update_controls()
        self.show_status()
        # Keep the four preferences in one row at the current language and display scale.
        self.update_idletasks()
        self.fit_window()

    def fit_window(self):
        self.update_idletasks()
        minimum = (max(790, self.content.winfo_reqwidth()), max(560, self.content.winfo_reqheight()))
        if self.minsize() != minimum:
            self.minsize(*minimum)

    def build_preferences(self):
        panel = ttk.Frame(self.content, style="Preferences.TFrame", padding=(16, 9))
        panel.grid(row=2, column=0, sticky="ew", pady=(12, 12))
        ttk.Label(panel, text=self.t("Startup and behavior"), style="Heading.TLabel").grid(
            row=0, column=0, columnspan=5, sticky="w", pady=(0, 3))
        preferences = (
            ("Send email on terminal issues", self.email_alerts_enabled, self.toggle_email_alerts),
            ("Start selected MT4/MT5", self.start_selected_terminals, self.save_desktop_preferences),
            ("Start at sign-in", self.start_at_sign_in, self.save_desktop_preferences),
            ("Minimize to tray", self.minimize_to_tray, self.save_desktop_preferences),
            ("Check for updates at startup", self.check_updates, self.save_desktop_preferences),
        )
        for column, (text, variable, command) in enumerate(preferences):
            ttk.Checkbutton(panel, text=self.t(text), variable=variable, style="Preferences.TCheckbutton",
                            command=command).grid(row=1, column=column, sticky="w", padx=(0, 8))
        panel.columnconfigure(4, weight=1)

    def toggle_email_alerts(self):
        if self.email_alerts_enabled.get():
            self.email_alerts_enabled.set(self.email_config is not None)
            self.edit_email_alerts()
        else:
            stored = self.stored.get("emailAlerts")
            settings = stored.copy() if isinstance(stored, dict) else {}
            settings["enabled"] = False
            if not self.save_email_alerts(settings):
                self.email_alerts_enabled.set(self.email_config is not None)

    def edit_email_alerts(self):
        if self.email_window and self.email_window.winfo_exists():
            self.email_window.lift()
            return
        self.email_window = show_email_settings(self, self.stored.get("emailAlerts"), self.save_email_alerts,
                                                self.send_test_email)

    def save_email_alerts(self, stored):
        values, enabled = read_email_settings(stored)
        if stored.get("enabled") and not enabled:
            self.set_status("Could not protect the SMTP password.")
            return False
        config = smtp_settings(values) if enabled else None
        if not self.save_changes({"emailAlerts": stored}):
            return False
        self.email_config = config
        self.email_alerts = TerminalAlerts()
        self.email_alerts_enabled.set(config is not None)
        return True

    def send_email(self, config, subject, body, complete):
        if self.sending_email:
            return False
        self.sending_email = True

        def send():
            success = False
            try:
                send_alert_email(config, subject, body)
                success = True
            except (OSError, ValueError):
                pass
            finally:
                self.events.put(("email-sent", (complete, success)))

        Thread(target=send, daemon=True).start()
        return True

    def send_test_email(self, config, complete):
        return self.send_email(config, self.t("MetaTrader Analyzer Bridge test email"),
                               self.t("This email verifies your terminal alert settings."), complete)

    def watch_terminal_health(self):
        if self.health_worker or monotonic() < self.next_health_check:
            return
        sources = {path: self.sources.get(path) or LocalSource.from_path(path) for path in self.selected_terminals}
        if not sources:
            self.terminal_health = {}
            self.email_alerts.due({}, monotonic())
            self.next_health_check = monotonic() + ACCOUNT_CHECK_INTERVAL
            return

        def probe():
            by_id = {}
            changed_accounts = {}
            try:
                rows = self.terminals.roster(sources.values(), allow_stale=False, changed_accounts=changed_accounts)
                by_id = {row["id"]: row for row in rows}
            except (OSError, ValueError):
                pass
            finally:
                self.events.put(("terminal-health", (sources, by_id, changed_accounts)))

        self.health_worker = Thread(target=probe, daemon=True)
        self.health_worker.start()

    def follow_account_changes(self, latest, changed_accounts):
        if self.local or (self.server and self.server.should_exit):
            return
        replacements = {}
        for path, (source, row) in latest.items():
            sample = changed_accounts.get(source.id)
            if (not sample or row["status"] != "account_mismatch" or self.remote_sources.get(path) is not source
                    or self.running.get(path) != sample.pid or sample.valid_until <= monotonic()
                    or Path(sample.identity["terminal"]) != path or Path(sample.identity["data_path"]) != Path(source.data_path)):
                continue
            try:
                replacements[path] = remote_source(self.bridge_id, path, sample.identity)
            except ValueError:
                continue
        if replacements and self.save_sources({**self.remote_sources, **replacements}, False):
            for path, source in replacements.items():
                _, row = latest[path]
                latest[path] = (source, {**row, "id": source.id, "login": source.login,
                                         "server": source.server, "status": "ready"})

    def update_terminal_health(self, sources, by_id, changed_accounts=None):
        self.health_worker = None
        self.next_health_check = monotonic() + ACCOUNT_CHECK_INTERVAL
        latest = {
            path: (source, by_id[source.id]) for path, source in sources.items()
            if path in self.selected_terminals and source == (self.sources.get(path) or LocalSource.from_path(path))
            and source.id in by_id
        }
        if changed_accounts:
            self.follow_account_changes(latest, changed_accounts)
        # Continue a budget-limited scan promptly instead of waiting another
        # full monitoring interval for every batch of slow terminals.
        if any(row["status"] == "checking" for _, row in latest.values()):
            self.next_health_check = monotonic() + 1
        for path, (source, row) in latest.items():
            previous = self.terminal_health.get(path)
            if (row["status"] == "checking" and previous and previous[0] == source
                    and previous[1]["status"] in ALERT_CATEGORIES):
                continue
            self.terminal_health[path] = (source, row)
        self.terminal_health = {path: health for path, health in self.terminal_health.items() if path in latest}
        self.update_table()
        if not self.email_config:
            return
        statuses = {path: "checking" for path in self.selected_terminals}
        statuses.update((path, row["status"]) for path, (_, row) in latest.items())
        tracker = self.email_alerts
        due = tracker.due(statuses, monotonic())
        if not due or self.sending_email:
            return
        phases = {phase for _, phase in due.values()}
        if phases == {RECOVERED}:
            subject = "MetaTrader terminal recovered"
        elif RECOVERED in phases:
            subject = "MetaTrader terminal status changes"
        else:
            subject = "MetaTrader terminal alert"
        lines = []
        for path in sorted(due, key=terminal_sort_key):
            _, row = latest[path]
            status = row["status"]
            account = f"#…{row['login'][-4:]}" if len(row.get("login", "")) > 4 else ""
            if lines:
                lines.append("")
            phase = due[path][1]
            lines.append(" · ".join(filter(None, (row["label"], row["platform"].upper(), account,
                                                 self.t(phase), self.t(TERMINAL_STATUS[status])))))
            if status == "mt5_ipc_unavailable":
                lines.append(self.t(MT5_IPC_HINT))

        def complete(success):
            tracker.complete(due, success, monotonic())
            if not success and tracker is self.email_alerts:
                self.set_status("Could not send email. Check the SMTP settings.")

        self.send_email(self.email_config, self.t(subject), "\n".join(lines), complete)

    def build_connection(self, body):
        panel = ttk.Frame(body, style="Card.TFrame", padding=(16, 12))
        panel.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        hint_width = round(self.winfo_fpixels("270p"))
        top = ttk.Frame(panel, style="Field.TFrame")
        top.pack(fill="x", pady=(0, 8))
        ttk.Label(top, text=self.t("Connection"), style="Heading.TLabel").pack(side="left", anchor="n", padx=(0, 8))
        self.start_button = ttk.Button(top, style="Primary.TButton", default="active", width=-1, command=self.toggle_bridge)
        self.start_button.pack(side="right", anchor="n")

        row = ttk.Frame(panel, style="Field.TFrame")
        row.pack(fill="x")
        row.columnconfigure(0, weight=1)
        host = ttk.Frame(row, style="Field.TFrame")
        host.grid(row=0, column=0, sticky="ew", padx=(0, 8))
        port = ttk.Frame(row, style="Field.TFrame")
        port.grid(row=0, column=1, sticky="ew")
        self.fields_to_lock = []
        self.add_field(host, "host", "Bridge address (domain / IP)", width=16)
        port_entry = self.add_field(port, "port", "Port", width=7)
        notes = ttk.Frame(panel, style="Field.TFrame")
        notes.pack(fill="x", pady=(0, 8))
        ttk.Label(notes, style="Hint.TLabel", wraplength=hint_width, justify="left", text=self.t(
            "Use localhost or 127.0.0.1 here, or this computer's IP or domain for remote access."
        )).pack(fill="x")
        self.port_hint = ttk.Label(notes, style="Hint.TLabel", wraplength=hint_width, justify="left")
        self.certificate_fields = ttk.Frame(panel, style="Field.TFrame")
        self.certificate_row = ttk.Frame(self.certificate_fields, style="Field.TFrame")
        self.certificate_row.pack(fill="x", pady=(0, 5))
        ttk.Label(self.certificate_row, text=self.t("HTTPS certificate"), style="Card.TLabel").pack(anchor="w")
        self.certificate_picker = ttk.Combobox(self.certificate_row, state="readonly", width=20,
                                               values=tuple(self.t(label) for label in CERTIFICATE_LABELS))
        self.certificate_picker.pack(fill="x", pady=(3, 0))
        self.certificate_picker.bind("<<ComboboxSelected>>", self.change_certificate)
        self.certificate_hint = ttk.Label(self.certificate_fields, style="Hint.TLabel", wraplength=hint_width,
                                          justify="left")
        self.pem_fields = ttk.Frame(self.certificate_fields, style="Field.TFrame")
        self.pem_fields.columnconfigure(0, weight=1)
        pem_buttons = []
        for index, (name, label) in enumerate((("cert", "Certificate chain (PEM)"), ("key", "Private key (PEM)"))):
            input_row = index * 2 + 1
            ttk.Label(self.pem_fields, text=self.t(label), style="Card.TLabel").grid(
                row=input_row - 1, column=0, columnspan=2, sticky="w")
            entry = ttk.Entry(self.pem_fields, textvariable=self.fields[name], width=12)
            entry.grid(row=input_row, column=0, sticky="ew", padx=(0, 8), pady=(3, 5))
            button = ttk.Button(self.pem_fields, text=self.t("Browse"), width=-1,
                                command=lambda name=name, label=label: self.pick_certificate(name, label))
            button.grid(row=input_row, column=1, sticky="ew", pady=(3, 5))
            pem_buttons.append(button)
            self.fields_to_lock.extend((entry, button))

        self.origin_fields = ttk.Frame(panel, style="Field.TFrame")
        self.origin_fields.pack(fill="x")
        self.add_field(self.origin_fields, "origin", "Allowed website addresses")
        ttk.Label(self.origin_fields, style="Hint.TLabel", wraplength=hint_width, justify="left", text=self.t(
            "Separate URLs with commas. Enter * alone to allow any site with the pairing code."
        )).pack(fill="x")

        pairing = ttk.Frame(panel, style="Field.TFrame")
        pairing.pack(fill="x", pady=(8, 0))
        pairing_row = self.build_pairing(pairing)
        action_width = max(widget.winfo_reqwidth() for widget in (port_entry, *pem_buttons, self.generate_button))
        row.columnconfigure(1, minsize=action_width)
        self.pem_fields.columnconfigure(1, minsize=action_width)
        pairing_row.columnconfigure(1, minsize=action_width)

        self.connection_status = ttk.Label(panel, textvariable=self.status, style="Hint.TLabel", wraplength=hint_width,
                                           justify="left")

    def build_pairing(self, panel):
        ttk.Label(panel, text=self.t("Pairing code"), style="Card.TLabel").pack(anchor="w")
        row = ttk.Frame(panel, style="Field.TFrame")
        row.pack(fill="x", pady=(3, 0))
        row.columnconfigure(0, weight=1)
        ttk.Entry(row, textvariable=self.pairing_code, style="Pairing.TEntry", state="readonly", width=43,
                  font=("Consolas", 10)).grid(row=0, column=0, sticky="ew", padx=(0, 8))
        self.generate_button = ttk.Button(row, text=self.t("Reset"), width=-1,
                                          command=self.generate_pairing_code)
        self.generate_button.grid(row=0, column=1, sticky="ew")
        self.pairing_hint = ttk.Label(panel, style="Hint.TLabel", wraplength=round(self.winfo_fpixels("270p")),
                                      text=self.t("Pairing code unavailable. Select Reset to create a new one."))
        if self.access_digest and not self.pairing_code.get():
            self.pairing_hint.pack(fill="x", pady=(6, 0))
        return row

    def add_field(self, parent, name, label, width=22):
        ttk.Label(parent, text=self.t(label), style="Card.TLabel").pack(anchor="w")
        entry = ttk.Entry(parent, textvariable=self.fields[name], width=width)
        entry.pack(fill="x", pady=(3, 5))
        self.fields_to_lock.append(entry)
        return entry

    def share_icons(self):
        size = round(self.winfo_fpixels("11p"))
        icons = {}
        for state in ("empty", "mixed", "checked"):
            image = Image.new("RGBA", (48, 48))
            draw = ImageDraw.Draw(image)
            accent = "#2464a8"
            outline = "#748398" if state == "empty" else accent
            draw.rounded_rectangle((3, 3, 44, 44), radius=8, outline=outline,
                                   fill="white" if state == "empty" else accent, width=3)
            if state == "mixed":
                draw.line((13, 24, 34, 24), fill="white", width=5)
            elif state == "checked":
                draw.line(((13, 24), (21, 32), (35, 16)), fill="white", width=5, joint="curve")
            icons[state] = ImageTk.PhotoImage(image.resize((size, size), Image.Resampling.LANCZOS), master=self)
        return icons

    def build_terminals(self, body):
        panel = ttk.Frame(body, style="Card.TFrame", padding=(16, 12))
        panel.grid(row=0, column=1, sticky="nsew", padx=(6, 0))
        panel.columnconfigure(0, weight=1)
        panel.rowconfigure(2, weight=1)
        top = ttk.Frame(panel, style="Field.TFrame")
        top.grid(row=0, column=0, sticky="ew", pady=(0, 8))
        heading = ttk.Frame(top, style="Field.TFrame")
        heading.pack(side="left", anchor="n")
        ttk.Label(heading, text=self.t("MT4/MT5 terminals"), style="Heading.TLabel").pack(anchor="w")
        self.selection_count = ttk.Label(heading, style="Hint.TLabel")
        self.selection_count.pack(anchor="w", pady=(2, 0))
        self.browse_button = ttk.Button(top, text=self.t("Add terminal"), width=-1, command=self.browse_terminal)
        self.browse_button.pack(side="right", anchor="n")
        self.roster_hint = ttk.Label(panel, style="Hint.TLabel", justify="left", wraplength=315)
        self.roster_hint.grid(row=1, column=0, sticky="ew", pady=(0, 9))
        table_frame = ttk.Frame(panel, style="Field.TFrame")
        table_frame.grid(row=2, column=0, sticky="nsew")
        self.share_images = self.share_icons()
        self.table = ttk.Treeview(table_frame, columns=("terminal", "platform", "status"), show=("tree", "headings"),
                                  style="Terminals.Treeview", selectmode="browse", height=6)
        self.table.heading("#0", image=self.share_images["empty"],
                           command=self.toggle_all_terminals)
        self.table.heading("terminal", text=self.t("Installation"), anchor="w")
        self.table.heading("platform", text=self.t("Platform"), anchor="w")
        self.table.heading("status", text=self.t("Status"), anchor="w")
        font = Font(root=self, font=ttk.Style(self).lookup("Terminals.Treeview.Heading", "font"))
        self.table.column("#0", width=self.share_images["empty"].width() + 24, stretch=False, anchor="center")
        self.table.column("terminal", width=140, minwidth=88)
        self.table.column("platform", width=max(46, font.measure(self.t("Platform")) + 14), stretch=False)
        status_width = max(font.measure(self.t(status)) for status in TERMINAL_STATUS.values())
        self.table.column("status", width=max(92, status_width + 14), stretch=False)
        self.table.tag_configure("offline", foreground="#617086")
        self.table.tag_configure("issue", foreground="#ac4a16")
        scrollbar = ttk.Scrollbar(table_frame, orient="vertical", command=self.table.yview)
        self.table.configure(yscrollcommand=scrollbar.set)
        scrollbar.pack(side="right", fill="y")
        self.table.pack(side="left", fill="both", expand=True)
        self.table.bind("<Button-1>", self.click_share)
        self.table.bind("<space>", self.toggle_focused_terminal)
        self.table.bind("<Control-a>", self.toggle_all_from_keyboard)
        self.table.bind("<<TreeviewSelect>>", self.update_details)
        self.terminal_detail = ttk.Label(panel, style="Hint.TLabel", wraplength=315, justify="left")
        self.terminal_detail.grid(row=3, column=0, sticky="ew")
        self.mt4_update_notice = ttk.Label(panel, style="Hint.TLabel", foreground="#ac4a16", wraplength=315, justify="left")
        self.mt4_update_notice.grid(row=4, column=0, sticky="ew", pady=(4, 0))
        self.mt4_update_notice.grid_remove()
        self.install_reader_button = ttk.Button(panel, text=self.t("MT4 reader setup"), width=-1,
                                                command=self.install_selected_mt4_reader)
        self.install_reader_button.grid(row=5, column=0, sticky="w", pady=(6, 0))
        self.mt4_reader_menu = tk.Menu(self.install_reader_button, tearoff=False)
        self.launch_note = ttk.Label(panel, style="Hint.TLabel", wraplength=315, justify="left")
        self.launch_note.grid(row=6, column=0, sticky="ew", pady=(6, 0))
        self.show_launch_message()

    def change_language(self, event):
        preference = LANGUAGES[event.widget.current()]
        if self.save_changes({"language": preference}):
            self.language_choice = preference
            self.language = display_language(preference)
        self.style_widgets()
        self.build_form()
        if self.tray_ready:
            self.tray.menu = self.tray_menu()

    def address_changed(self, *_):
        try:
            local = endpoint(self.fields["host"].get(), "").local
        except ValueError:
            self.update_connection_fields()
            return
        if local != self.local:
            self.local = local
            if local:
                self.cancel_terminal_probe()
            else:
                self.check_pending_terminals(immediate=True)
            self.update_table()
        self.update_connection_fields()

    def change_certificate(self, event):
        self.certificate_mode = CERTIFICATE_MODES[event.widget.current()]
        self.update_connection_fields()

    def update_connection_fields(self):
        mode = NONE if self.local else self.certificate_mode
        firewall = self.firewall_hint() if mode != NONE else ""
        if firewall:
            self.port_hint.configure(text=firewall)
            self.port_hint.pack(fill="x", pady=(3, 0))
        else:
            self.port_hint.pack_forget()
        if self.local:
            self.certificate_fields.pack_forget()
            self.after_idle(self.fit_window)
            return
        self.certificate_fields.pack(fill="x", before=self.origin_fields, pady=(0, 6))
        self.certificate_picker.current(CERTIFICATE_MODES.index(mode))
        self.certificate_picker.configure(state="readonly" if self.can_edit() else "disabled")
        if mode == PEM:
            self.certificate_hint.pack_forget()
            self.pem_fields.pack(fill="x", after=self.certificate_row)
        else:
            self.pem_fields.pack_forget()
            notice = self.automatic_certificate_hint() if mode == AUTOMATIC else self.t("Remote access needs HTTPS.")
            self.certificate_hint.configure(text=notice)
            self.certificate_hint.pack(fill="x", after=self.certificate_row)
        self.after_idle(self.fit_window)

    def firewall_hint(self):
        try:
            address = endpoint(self.fields["host"].get(), self.fields["port"].get())
        except ValueError:
            return ""
        if address.local:
            return ""
        if supports_windows_firewall():
            return self.t("Windows may ask to allow TCP {port}.", port=address.port)
        if os.environ.get("METATRADER_ANALYZER_BRIDGE_HOST") == "Darwin":
            return self.t("Allow inbound TCP {port} on the Mac. Allow Wine if prompted.", port=address.port)
        return self.t("Allow inbound TCP {port} on the host.", port=address.port)

    def automatic_certificate_hint(self):
        try:
            verification = challenge_listen_port()
        except ValueError as error:
            return self.t(str(error))
        if verification == CHALLENGE_PORT:
            return self.t("Free certificates and renewal. Allow public TCP 80 for verification.")
        return "\n".join((
            self.t("Free certificates and renewal."),
            self.t("Allow local TCP {port} and forward public TCP 80 to it.", port=verification),
        ))

    def outdated_mt4_terminals(self):
        mt4_paths = sorted(self.checked_mt4_terminals(), key=terminal_sort_key)
        if not mt4_paths:
            return []
        try:
            payload = mt4_reader_payload()
        except OSError:
            payload = None
        outdated = []
        for path in mt4_paths:
            health = self.terminal_health.get(path)
            row = health[1] if health else None
            running_outdated = bool(row and row.get("readerOutdated"))
            file_outdated = False
            if payload is not None:
                try:
                    file_outdated = not is_mt4_reader_file_current(path, payload)
                except OSError:
                    file_outdated = False
            if running_outdated or file_outdated:
                outdated.append((path, running_outdated))
        return outdated

    def update_details(self, _event=None):
        selected = self.table.selection()
        detail = ""
        if selected:
            path = Path(selected[0])
            source = self.sources.get(path)
            detail = str(path.parent)
            if isinstance(source, Source):
                detail += f"\n#{source.login} · {source.server}"
        if any(path in self.selected_terminals and row["status"] == "mt5_ipc_unavailable"
               for path, (_, row) in self.terminal_health.items()):
            detail = "\n".join(filter(None, (detail, self.t(MT5_IPC_HINT))))
        if detail:
            self.terminal_detail.configure(text=detail)
            self.terminal_detail.grid()
        else:
            self.terminal_detail.grid_remove()
        outdated = self.outdated_mt4_terminals()
        if outdated:
            names = ", ".join(path.parent.name or str(path.parent) for path, _ in outdated)
            has_running = any(running for _, running in outdated)
            notice_key = (
                "Outdated MT4 reader ({version}) detected for {terminals}. Update via MT4 reader setup and reattach MetaTraderAnalyzerReader to the chart."
                if has_running else
                "MT4 reader update ({version}) available for {terminals}. Select MT4 reader setup to install the latest version."
            )
            self.mt4_update_notice.configure(text=self.t(notice_key, version=MT4_READER_VERSION, terminals=names))
            self.mt4_update_notice.grid()
        else:
            self.mt4_update_notice.grid_remove()
        if self.checked_mt4_terminals():
            self.install_reader_button.grid()
        else:
            self.install_reader_button.grid_remove()

    def checked_mt4_terminals(self):
        return {path for path in self.selected_terminals if terminal_platform(path) == "mt4"}

    def listed_terminals(self):
        return self.installed | self.manual_terminals | self.running.keys() | self.selected_terminals

    def update_table(self):
        paths = sorted(self.listed_terminals(), key=terminal_sort_key)
        rows = {str(path) for path in paths}
        selected = self.selected_terminals
        pending_paths = set(self.pending_terminals[0]) if self.pending_terminals else set()
        for item in set(self.table.get_children()) - rows:
            self.table.delete(item)
        for index, path in enumerate(paths):
            item = str(path)
            status = "Offline"
            code = ""
            if path in self.running:
                status = "Awaiting account" if not self.local and path in self.remote_pending else "Running"
                health = self.terminal_health.get(path) if path in selected else None
                if health and health[0] == (self.sources.get(path) or LocalSource.from_path(path)):
                    code = health[1]["status"]
                    if code not in ("ready", "offline") or status == "Running":
                        status = TERMINAL_STATUS.get(code, "Checking…") if code != "offline" else "Checking…"
                if path in pending_paths and code not in ALERT_CATEGORIES:
                    status = "Checking…"
            platform = terminal_platform(path)
            values = (path.parent.name or str(path.parent), platform.upper() if platform else "", self.t(status))
            image = self.share_images["checked" if path in selected else "empty"]
            tags = ("offline",) if status == "Offline" else ("issue",) if code in ALERT_CATEGORIES else ()
            if self.table.exists(item):
                self.table.item(item, image=image, values=values, tags=tags)
                self.table.move(item, "", index)
            else:
                self.table.insert("", index, iid=item, image=image, values=values, tags=tags)
        master = "empty"
        if selected:
            master = "checked" if len(selected) == len(paths) or len(selected) >= MAX_SOURCES else "mixed"
        self.table.heading("#0", image=self.share_images[master])
        self.selection_count.configure(text=self.t("{count} selected", count=len(selected)))
        hint = "Checked terminals also share accounts you switch to." if rows else "No MT4/MT5 terminals found."
        self.roster_hint.configure(text=self.t(hint))
        self.roster_hint.grid()
        self.update_details()

    def update_controls(self):
        for widget in (*self.fields_to_lock, self.generate_button):
            widget.state(["!disabled" if self.can_edit() else "disabled"])
        stopping = self.server is not None and self.server.should_exit
        self.browse_button.state(["disabled" if stopping else "!disabled"])
        self.start_button.configure(text=self.t("Stop bridge" if self.server else "Start bridge"))
        self.start_button.state(["disabled" if stopping else "!disabled"])
        self.update_connection_fields()

    def discover_terminals(self):
        def scan():
            try:
                self.events.put(("terminals", (self.terminals.processes(), installed_terminals())))
            except OSError as error:
                self.events.put(("discovery-error", str(error)))

        Thread(target=scan, daemon=True).start()

    def show_launch_message(self):
        text, detail, fields = self.launch_message
        if text:
            self.launch_note.configure(text=" ".join(part for part in (self.t(text, **fields), self.t(detail)) if part))
            self.launch_note.grid()
        else:
            self.launch_note.grid_remove()

    def launch_selected_terminals(self, *, allow_start=True):
        start_missing = allow_start and self.start_selected_terminals.get()
        selected = tuple(sorted(str(path) for path in self.selected_terminals
                                if start_missing or terminal_platform(path) == "mt4"))
        if not selected:
            return
        if self.launcher is None:
            if self.launcher_error:
                self.launch_message = ("Could not start the selected terminals.", self.launcher_error, {})
                self.show_launch_message()
            return
        if self.launching_terminals:
            self.terminal_launch_requested = start_missing or bool(self.terminal_launch_requested)
            return
        self.launching_terminals = True
        self.launch_message = ("Starting terminals…" if start_missing else "Preparing MT4 readers…", "", {})
        self.show_launch_message()

        def launch():
            try:
                result = self.launcher.launch(selected, start_missing=start_missing)
            except (EOFError, OSError) as error:
                result = (0, [], [], str(error) or "The terminal launcher is unavailable.")
            self.events.put(("terminal-launch", result))

        Thread(target=launch, daemon=True).start()

    def terminal_launch_finished(self, result):
        self.launching_terminals = False
        _, failures, reader_failures, error = result
        note = ("", "", {})
        if error:
            note = ("Could not start the selected terminals.", error, {})
        elif failures:
            path, reason = failures[0]
            detail = self.t(reason or "The terminal executable could not be found.")
            note = ("Could not start {count} terminal(s).", f"{Path(path).parent.name} · {detail}",
                    {"count": len(failures)})
        elif reader_failures:
            path, reason = reader_failures[0]
            note = ("Could not prepare the MT4 reader.", f"{Path(path).parent.name} · {self.t(reason)}", {})
        self.launch_message = note
        self.show_launch_message()
        if self.terminal_launch_requested is not None:
            allow_start = self.terminal_launch_requested
            self.terminal_launch_requested = None
            self.launch_selected_terminals(allow_start=allow_start)

    def can_edit(self):
        return self.server is None

    def pick_certificate(self, field, label):
        if self.can_edit() and (path := filedialog.askopenfilename(parent=self, title=self.t(label))):
            self.fields[field].set(path)

    def browse_terminal(self):
        if self.server and self.server.should_exit:
            return
        value = filedialog.askopenfilename(parent=self, title=self.t("Choose an MT4 or MT5 terminal"),
                                           filetypes=[("MT4/MT5", ("terminal.exe", "terminal64.exe"))])
        if not value:
            return
        path = terminal_path(value)
        if not path:
            self.set_status("Select terminal.exe for MT4 or terminal64.exe for MT5.")
            return
        choices = self.manual_terminals | {path}
        if self.save_changes({"manualTerminals": sorted(map(str, choices))}):
            self.manual_terminals = choices
            self.update_table()
            self.table.selection_set(str(path))
            self.table.focus(str(path))
            self.table.see(str(path))

    def install_selected_mt4_reader(self):
        terminals = self.checked_mt4_terminals()
        if not terminals:
            return
        selected = self.table.selection()
        highlighted = Path(selected[0]) if selected else None
        if highlighted in terminals:
            self.install_mt4_reader_for_terminal(highlighted)
        elif len(terminals) == 1:
            self.install_mt4_reader_for_terminal(next(iter(terminals)))
        else:
            menu = self.mt4_reader_menu
            menu.delete(0, "end")
            for path in sorted(terminals, key=terminal_sort_key):
                menu.add_command(label=str(path.parent), command=lambda path=path: self.install_mt4_reader_for_terminal(path))
            button = self.install_reader_button
            try:
                menu.tk_popup(button.winfo_rootx(), button.winfo_rooty() + button.winfo_height())
            finally:
                menu.grab_release()

    def install_mt4_reader_for_terminal(self, path):
        if path not in self.checked_mt4_terminals():
            return
        terminal = terminal_path(path)
        if terminal != path:
            self.set_status("The terminal executable could not be found.")
            return
        try:
            folders = mt4_data_folders(terminal)
            if not folders:
                self.set_status("Open this MT4 terminal once so it creates its data folder.")
                return
            if len(folders) == 1:
                folder = folders[0]
            else:
                choice = filedialog.askdirectory(
                    parent=self, title=self.t("Choose the MT4 data folder shown under File > Open Data Folder"),
                    initialdir=folders[0], mustexist=True,
                )
                if not choice:
                    return
                folder = Path(choice)
            install_mt4_reader(terminal, folder, mt4_reader_payload())
        except (OSError, ValueError) as error:
            self.set_status("Could not install the MT4 reader.", str(error))
            return
        self.update_details()
        messagebox.showinfo(TITLE, self.t(
            "In MT4, refresh Navigator > Indicators and attach MetaTraderAnalyzerReader to one chart. "
            "Select All History in Account History to read the full available history."
        ), parent=self)

    def click_share(self, event):
        item = self.table.identify_row(event.y)
        if item and self.table.identify_column(event.x) == "#0":
            self.table.focus_set()
            self.table.focus(item)
            self.table.selection_set(item)
            self.toggle_terminal(Path(item))
            return "break"

    def toggle_focused_terminal(self, _event):
        if item := self.table.focus():
            self.toggle_terminal(Path(item))
        return "break"

    def save_sources(self, sources, local, *, pending=None):
        key = "localSources" if local else "remoteSources"
        reader = self.server.config.app if self.server else None
        pending = set() if local else self.remote_pending if pending is None else pending
        try:
            if len(sources) + len(pending) > MAX_SOURCES:
                raise ValueError("The bridge supports up to 100 shared terminals.")
            indexed = index_sources(sources.values())
            pending_sources = index_sources([LocalSource.from_path(path) for path in pending])
        except ValueError as error:
            self.set_status(str(error))
            self.update_table()
            return False
        changes = {key: [asdict(source) for source in sources.values()]}
        if not local:
            changes["remotePendingTerminals"] = sorted(map(str, pending))
        saved = self.save_changes(changes)
        if saved:
            if reader is not None:
                reader.sources = indexed
                reader.pending_sources = pending_sources
            if local:
                self.local_sources = sources
            else:
                self.remote_sources = sources
                self.remote_pending = pending
                if self.pending_terminals and not pending.issuperset(self.pending_terminals[0]):
                    self.cancel_terminal_probe()
        self.update_table()
        return saved

    def save_selection(self, selected):
        added_mt4 = any(terminal_platform(path) == "mt4" for path in selected - self.selected_terminals)
        if self.local:
            sources = {path: source for path, source in self.local_sources.items() if path in selected}
            sources.update((path, LocalSource.from_path(path)) for path in sorted(selected - sources.keys(), key=str))
            saved = self.save_sources(sources, True)
        else:
            bound = {path: source for path, source in self.remote_sources.items() if path in selected}
            saved = self.save_sources(bound, False, pending=selected - bound.keys())
            if saved:
                self.check_pending_terminals(immediate=True)
        if saved:
            self.email_alerts.retain(selected)
        if saved and added_mt4:
            self.launch_selected_terminals(allow_start=False)

    def toggle_all_terminals(self):
        if self.server and self.server.should_exit:
            return
        listed = self.listed_terminals()
        if not listed:
            return
        selected = self.selected_terminals
        limit = MAX_SOURCES - len(selected)
        if selected == listed or limit <= 0:
            self.save_selection(set())
        else:
            remaining = sorted(listed - selected, key=terminal_sort_key)[:limit]
            self.save_selection(selected | set(remaining))

    def toggle_all_from_keyboard(self, _event):
        self.toggle_all_terminals()
        return "break"

    def cancel_terminal_probe(self):
        if self.pending_terminals:
            self.pending_terminals[1].set()
            self.pending_terminals = None

    def toggle_terminal(self, path):
        if self.server and self.server.should_exit:
            return
        self.save_selection(self.selected_terminals ^ {path})

    def check_pending_terminals(self, *, immediate=False):
        if self.local or self.pending_terminals or (self.server and self.server.should_exit):
            return
        if not immediate and monotonic() < self.next_terminal_probe:
            return
        paths = tuple(sorted(self.remote_pending & self.running.keys(), key=str))
        if not paths:
            return

        cancel = Event()
        pending = (paths, cancel)

        def probe():
            additions = {}
            for path in paths:
                if cancel.is_set():
                    break
                try:
                    details = self.terminals.identify(path)
                    additions[path] = remote_source(self.bridge_id, path, details)
                except (OSError, ValueError):
                    # A selected terminal can still be starting or waiting for sign-in.
                    continue
            if not cancel.is_set():
                self.events.put(("terminal-probe", (pending, additions)))

        self.pending_terminals = pending
        self.update_table()
        Thread(target=probe, daemon=True).start()

    def save_changes(self, changes):
        try:
            save_preferences(SETTINGS, {**self.stored, **changes, "bridgeId": self.bridge_id})
        except OSError as error:
            self.set_status("Could not save bridge settings.", str(error))
            return False
        self.stored.update(changes)
        return True

    def show_licenses(self):
        license_file = ASSETS / "LICENSE" if getattr(sys, "frozen", False) else ASSETS.parents[1] / "LICENSE"
        notices = ASSETS / "third-party-notices.txt"
        sections = [file.read_text(encoding="utf-8") for file in (license_file, notices) if file.is_file()]
        dialog = tk.Toplevel(self, padx=12, pady=12)
        dialog.title(self.t("Licenses"))
        dialog.transient(self)
        contents = ScrolledText(dialog, width=84, height=24, wrap="word")
        contents.pack(fill="both", expand=True)
        contents.insert("1.0", "\n\n".join(sections))
        contents.configure(state="disabled")

    def generate_pairing_code(self):
        if not self.can_edit():
            return
        if self.access_digest and not messagebox.askyesno(TITLE, self.t(
            "Reset the pairing code? Saved connections need the new code."), parent=self, default=messagebox.NO):
            return
        try:
            code, credentials = new_pairing_code()
        except OSError as error:
            self.set_status("Could not save the pairing code.", str(error))
            return
        if self.save_changes(credentials):
            self.access_digest = credentials["accessDigest"]
            self.pairing_code.set(code)
            self.pairing_hint.pack_forget()
            self.update_controls()
            self.set_status("New pairing code saved.")

    def copy_code(self):
        if code := self.pairing_code.get():
            self.clipboard_clear()
            self.clipboard_append(code)
            self.set_status("Pairing code copied.")

    def toggle_bridge(self):
        if self.server is None:
            self.start()
        else:
            self.stop()

    def remember_bridge_state(self, enabled):
        if self.stored.get("bridgeEnabled") is not enabled:
            self.save_changes({"bridgeEnabled": enabled})

    def save_desktop_preferences(self):
        if self.save_changes({
            "startup": self.start_at_sign_in.get(), "tray": self.minimize_to_tray.get(),
            "start_selected_terminals": self.start_selected_terminals.get(),
            "check_updates": self.check_updates.get(),
        }) and self.stored.get("origin"):
            self.register_startup()
        self.update_tray()

    def register_startup(self):
        try:
            configure_startup(self.start_at_sign_in.get())
        except OSError as error:
            self.set_status("Could not register startup.", str(error))

    def refresh_update_link(self):
        self.update_link.configure(
            text=self.t("Checking for updates…" if self.manual_check else "Check for updates"),
            state="disabled" if self.manual_check else "normal",
        )

    def start_update_check(self, manual=True):
        if self.update_dialog or self.update_in_progress:
            return
        # A click during the startup check shares its request and asks for visible feedback.
        if manual:
            self.manual_check = True
            self.refresh_update_link()
        if self.checking_release:
            return
        self.checking_release = True

        def check():
            try:
                release = check_for_update(DOWNLOAD_BASE)
            except UpdateCheckError as error:
                self.events.put(("update-checked", (None, str(error))))
            else:
                self.events.put(("update-checked", (release, None)))

        try:
            Thread(target=check, daemon=True).start()
        except RuntimeError:
            self.finish_update_check(None, "Could not check for updates. Try again later.")

    def finish_update_check(self, release, error):
        if self.grab_current():
            self.after(250, self.finish_update_check, release, error)
            return
        manual = self.manual_check
        self.checking_release = self.manual_check = False
        self.refresh_update_link()
        title = self.t("Check for updates")
        if error:
            if manual:
                messagebox.showwarning(title, self.t(error), parent=self)
        elif not release:
            if manual:
                messagebox.showinfo(title, self.t("No newer version found. Current version: {version}", version=VERSION),
                                    parent=self)
        elif not self.launcher or not getattr(sys, "frozen", False):
            if manual:
                messagebox.showinfo(title, self.t("Version {version} is available. Update this installation manually.",
                                                  version=release.version), parent=self)
        elif manual or (self.check_updates.get() and release.version not in self.offered_updates):
            self.offer_update(release)

    def offer_update(self, release):
        if self.update_dialog:
            return
        self.offered_updates.add(release.version)
        previous_window_state = self.state()
        self.minimize_pending = False
        self.deiconify()
        self.lift()

        self.update_dialog = dialog = tk.Toplevel(self)
        dialog.title(self.t("Check for updates"))
        dialog.transient(self)
        dialog.resizable(False, False)
        panel = ttk.Frame(dialog, style="Card.TFrame", padding=18)
        panel.pack(fill="both", expand=True)
        wrap = round(self.winfo_fpixels("270p"))
        panel.columnconfigure(0, weight=1, minsize=wrap)
        self.update_heading = ttk.Label(panel, text=self.t("Version {version} is available.", version=release.version),
                                        style="Heading.TLabel", wraplength=wrap)
        self.update_heading.grid(row=0, column=0, sticky="ew")
        self.update_summary = ttk.Label(panel, text=self.t("The bridge will restart after the update."),
                                        style="Card.TLabel", wraplength=wrap, justify="left")
        self.update_summary.grid(row=1, column=0, sticky="ew", pady=(4, 12))

        self.update_progress = ttk.Progressbar(panel, length=wrap, mode="indeterminate")
        self.update_progress.grid(row=2, column=0, sticky="ew", pady=(0, 8))
        self.update_progress.grid_remove()
        self.update_note = tk.StringVar(dialog)
        self.update_note_label = ttk.Label(panel, textvariable=self.update_note, style="Hint.TLabel",
                                           wraplength=wrap, justify="left")
        self.update_note_label.grid(row=3, column=0, sticky="ew")
        self.update_note_label.grid_remove()
        actions = ttk.Frame(panel, style="Field.TFrame")
        actions.grid(row=4, column=0, sticky="e", pady=(8, 0))

        def later():
            if self.update_in_progress:
                return
            dialog.destroy()
            self.update_dialog = None
            if previous_window_state == "withdrawn":
                self.withdraw()
            elif previous_window_state == "iconic":
                self.iconify()

        self.update_later = ttk.Button(actions, text=self.t("Later"), width=-1, command=later)
        self.update_later.pack(side="left", padx=(0, 8))
        self.update_now = ttk.Button(actions, text=self.t("Update now"), width=-1,
                                     style="Primary.TButton", default="active", command=lambda: self.begin_update(release))
        self.update_now.pack(side="left")
        dialog.protocol("WM_DELETE_WINDOW", later)
        dialog.bind("<Escape>", lambda _event: later())
        dialog.grab_set()
        self.update_later.focus_set()

    def begin_update(self, release):
        if self.update_in_progress:
            return
        self.update_in_progress = True
        self.update_later.state(["disabled"])
        self.update_now.state(["disabled"])
        self.update_note.set(self.t("Downloading the update…"))
        self.update_note_label.grid()
        self.update_progress.configure(mode="indeterminate", value=0)
        self.update_progress.grid()
        self.update_progress.start(12)

        def work():
            staged = None
            last_report = 0

            def progress(received, total):
                nonlocal last_report
                now = monotonic()
                if now - last_report >= 0.15:
                    self.events.put(("update-progress", (received, total)))
                    last_report = now

            try:
                staged = download_update(release, progress=progress)
                self.events.put(("update-installing", None))
                self.launcher.install_update(staged, release)
            except (EOFError, HTTPException, OSError, ValueError) as error:
                if staged is not None:
                    try:
                        discard_update(staged)
                    except (OSError, ValueError):
                        pass
                if getattr(error, "winerror", None) in (225, 226):
                    self.events.put(("update-blocked", None))
                else:
                    self.events.put(("update-error", str(error)))
            else:
                self.events.put(("update-installed", None))

        try:
            Thread(target=work, daemon=True).start()
        except RuntimeError as error:
            self.update_failed(str(error))

    def show_update_progress(self, received, total):
        if total:
            if self.update_progress.cget("mode") != "determinate":
                self.update_progress.stop()
                self.update_progress.configure(mode="determinate", maximum=100)
            percent = min(100, int(100 * received / total))
            self.update_progress.configure(value=percent)
            self.update_note.set(self.t("Downloading the update… {percent}%", percent=percent))

    def update_failed(self, detail, *, blocked=False):
        self.update_in_progress = False
        self.update_progress.stop()
        self.update_progress.grid_remove()
        self.update_later.state(["!disabled"])
        if blocked:
            self.update_heading.configure(text=self.t("Security software blocked the update"))
            self.update_summary.configure(text=self.t(
                "Check Protection History in Windows Security. Do not restore the file or turn off protection."))
            self.update_note_label.grid_remove()
            self.update_now.pack_forget()
            self.update_later.configure(text=self.t("Close"))
            self.update_later.focus_set()
            return
        reason = self.t("Could not update the bridge.")
        self.update_note.set(f"{reason}\n{self.t(detail)}" if detail else reason)
        self.update_now.configure(text=self.t("Retry"))
        self.update_now.state(["!disabled"])

    def open_project_link(self, url):
        def open_link():
            try:
                opened = self.launcher.open_project_link(url) if self.launcher else webbrowser.open_new_tab(url)
            except (EOFError, OSError, webbrowser.Error):
                opened = False
            if not opened:
                self.events.put(("project-link-error", url))

        Thread(target=open_link, daemon=True).start()

    def tls_setup(self, address, config):
        if address.local:
            return None, None
        if self.certificate_mode == NONE:
            raise ValueError("Select an HTTPS certificate for non-loopback access.")
        if self.certificate_mode == PEM:
            if not config["cert"] or not config["key"]:
                raise ValueError("Select the HTTPS certificate chain and its matching private key.")
            return None, ReloadableCertificate(config["cert"], config["key"])
        verification = challenge_listen_port()
        if address.port in (CHALLENGE_PORT, verification):
            raise ValueError("Choose a bridge port other than the HTTP-01 verification ports.")
        managed = AutomaticCertificate(SETTINGS.parent / "certificates", address.host, challenge_port=verification)
        if not self.accepted_terms:
            self.accepted_terms = messagebox.askyesno(TITLE, self.t(
                "Allow the bridge to request and renew a free Let's Encrypt certificate for {host} and accept the subscriber agreement?",
                host=address.host) + "\n\n" + TERMS, parent=self, default=messagebox.NO)
            if not self.accepted_terms:
                return None
        return managed, None

    def start(self):
        if self.server is not None:
            return
        self.launch_selected_terminals()
        if self.renewal_worker:
            self.set_status("Wait for the current certificate request to finish, then start the bridge.")
            return
        self.firewall_warning = ""
        config = {key: value.get().strip() for key, value in self.fields.items()}
        try:
            address = endpoint(config["host"], config["port"])
            args = dict(bridge_id=self.bridge_id, access_digest=self.access_digest, terminals=self.terminals)
            if address.local:
                app = LocalReader(**args, origins=[config["origin"]], host=address.host, port=address.port,
                                  sources=list(self.local_sources.values()))
            else:
                app = RemoteReader(**args, address=address.address, origin=config["origin"],
                                   sources=self.remote_sources.values(),
                                   pending_sources=[LocalSource.from_path(path) for path in self.remote_pending])
            setup = self.tls_setup(address, config)
            if setup is None:
                return
            managed, certificate = setup
            uv_config = uvicorn.Config(
                app, host=address.listen, port=address.port, http="h11", ws="none",
                lifespan="off", proxy_headers=False, access_log=False, log_config=None,
                log_level="critical", limit_concurrency=64, backlog=128,
                timeout_keep_alive=65, timeout_graceful_shutdown=3,
            )
            uv_config.load()
            server = uvicorn.Server(uv_config)
        except (ValueError, OSError) as error:
            self.set_status(str(error))
            return
        if not self.save_changes({
            **config, "host": address.host, "port": str(address.port), "certificateMode": self.certificate_mode,
            "profile": self.profile, "acceptedLetsEncryptTerms": self.accepted_terms,
            "localSources": [asdict(source) for source in self.local_sources.values()],
            "remoteSources": [asdict(source) for source in self.remote_sources.values()],
            "startup": self.start_at_sign_in.get(), "tray": self.minimize_to_tray.get(),
            "start_selected_terminals": self.start_selected_terminals.get(),
            "check_updates": self.check_updates.get(),
        }):
            return
        self.server = server
        self.certificate = None
        self.managed = managed
        self.next_certificate_check = 0
        self.endpoint = address
        self.startup_registered = False
        self.update_controls()
        self.update_table()
        self.set_status("Preparing certificate…" if managed else "Starting bridge…")

        def serve():
            try:
                active = certificate
                if not address.local:
                    self.prepare_bridge_firewall(address.port, managed is not None)
                if server.should_exit:
                    return
                if managed:
                    if managed.current():
                        try:
                            active = ReloadableCertificate(managed.bundle, managed.bundle)
                        except OSError:
                            pass
                    if active is None:
                        self.events.put(("status", "Requesting HTTPS certificate from Let's Encrypt…"))
                        managed.obtain()
                        active = ReloadableCertificate(managed.bundle, managed.bundle)
                if not server.should_exit:
                    if active is not None:
                        uv_config.ssl = active.listener_context
                        self.events.put(("started-certificate", active))
                    server.run()
            except (OSError, ValueError) as error:
                if not server.should_exit:
                    self.events.put(("failed", str(error)))
            except SystemExit:
                self.events.put(("failed", "Cannot listen on the bridge port. Check that the port is free."))
            finally:
                self.events.put(("stopped", server))

        Thread(target=serve, daemon=True).start()

    def prepare_bridge_firewall(self, port, include_http01):
        if not supports_windows_firewall():
            return
        self.events.put(("status", "Checking the Windows Firewall rules for remote connections…"))
        try:
            warning = self.launcher.configure_firewall(port, include_http01) if self.launcher else FIREWALL_ERROR
        except (EOFError, OSError):
            warning = FIREWALL_ERROR
        if warning:
            self.events.put(("firewall-warning", warning))

    def poll(self):
        while not self.events.empty():
            event, value = self.events.get()
            if event == "stopped" and self.server is value:
                self.server = None
                self.certificate = None
                self.update_controls()
                self.update_table()
                if (value.started or value.should_exit) and self.status_message[0] != "Could not save bridge settings.":
                    self.firewall_warning = ""
                    self.set_status("")
            elif event == "started-certificate":
                self.certificate = value
            elif event == "terminal-probe":
                pending, additions = value
                if pending is not self.pending_terminals:
                    continue
                self.pending_terminals = None
                self.next_terminal_probe = monotonic() + ACCOUNT_CHECK_INTERVAL
                if additions and not (self.server and self.server.should_exit):
                    self.save_sources({**self.remote_sources, **additions}, False,
                                      pending=self.remote_pending - additions.keys())
                else:
                    self.update_table()
            elif event == "terminals":
                previous = self.running
                self.running, self.installed = value
                for path in self.terminal_health.keys() - {path for path, pid in self.running.items()
                                                           if previous.get(path) == pid}:
                    self.terminal_health.pop(path)
                self.update_table()
                self.check_pending_terminals()
                if any(terminal_platform(path) == "mt4" and self.running.get(path) != previous.get(path)
                       for path in self.selected_terminals & self.running.keys()):
                    self.launch_selected_terminals(allow_start=False)
                self.after(2500, self.discover_terminals)
            elif event == "terminal-launch":
                self.terminal_launch_finished(value)
            elif event == "terminal-health":
                self.update_terminal_health(*value)
            elif event == "email-sent":
                self.sending_email = False
                complete, success = value
                complete(success)
            elif event == "discovery-error":
                self.roster_hint.configure(text=self.t("Could not list MT4/MT5 installations."))
                self.roster_hint.grid()
                self.after(2500, self.discover_terminals)
            elif event == "status" and self.server and not self.server.should_exit:
                self.set_status(value)
            elif event == "firewall-warning" and self.server and not self.server.should_exit:
                self.firewall_warning = value
                self.show_status()
            elif event == "failed":
                self.set_status(value)
                self.minimize_pending = False
                self.deiconify()
            elif event == "renewed":
                self.renewal_worker = None
                self.next_certificate_check = monotonic() + (1800 if value else 3600)
                if self.server and self.server.started:
                    if value:
                        self.set_status(value, "Retrying in 30 minutes.")
                    else:
                        self.set_status("Ready at {address}", address=self.endpoint.display)
            elif event == "tray-ready":
                self.tray_ready = True
                self.tray.menu = self.tray_menu()
                self.update_tray()
                if self.minimize_pending:
                    self.minimize()
            elif event == "open":
                self.minimize_pending = False
                self.deiconify()
                self.lift()
            elif event == "copy":
                self.copy_code()
            elif event == "project-link-error":
                self.set_status("Could not open the project link.", value)
            elif event == "update-checked":
                self.finish_update_check(*value)
            elif event == "update-progress":
                self.show_update_progress(*value)
            elif event == "update-installing":
                self.update_note.set(self.t("Preparing to restart…"))
                self.update_progress.configure(mode="indeterminate")
                self.update_progress.start(12)
            elif event == "update-error":
                self.update_failed(value)
            elif event == "update-blocked":
                self.update_failed(None, blocked=True)
            elif event == "update-installed":
                self.update_in_progress = False
                self.exit()
                return
            elif event == "exit":
                if self.update_in_progress:
                    continue
                self.exit()
                return
        if self.server and self.server.started and not self.server.should_exit and not self.startup_registered:
            self.startup_registered = True
            self.update_controls()
            self.set_status("Ready at {address}", address=self.endpoint.display)
            self.register_startup()
            self.remember_bridge_state(True)
        self.watch_terminal_health()
        self.after(150, self.poll)

    def reload_certificate(self):
        if self.server and self.server.started and not self.server.should_exit and self.certificate:
            try:
                self.certificate.refresh()
            except OSError:
                self.set_status("Waiting for a matching PEM certificate and key.")
            else:
                if self.status_message[0] == "Waiting for a matching PEM certificate and key.":
                    self.set_status("Ready at {address}", address=self.endpoint.display)
            if self.managed and self.renewal_worker is None and monotonic() >= self.next_certificate_check:
                self.next_certificate_check = monotonic() + 3600
                if self.managed.renewal_due():
                    self.renew_certificate()
        self.after(10_000, self.reload_certificate)

    def renew_certificate(self):
        managed = self.managed

        def renew():
            error_message = ""
            try:
                managed.obtain()
            except (OSError, ValueError) as error:
                error_message = str(error)
            finally:
                self.events.put(("renewed", error_message))

        self.renewal_worker = Thread(target=renew, daemon=True)
        self.renewal_worker.start()

    def stop(self):
        if self.server:
            self.server.should_exit = True
            self.update_controls()
            self.set_status("Stopping bridge…")
            self.remember_bridge_state(False)

    def tray_menu(self):
        return pystray.Menu(
            pystray.MenuItem(self.t("Open {name}", name=TITLE), lambda *_: self.events.put(("open", None)), default=True),
            pystray.MenuItem(self.t("Copy code"), lambda *_: self.events.put(("copy", None))),
            pystray.MenuItem(self.t("Exit"), lambda *_: self.events.put(("exit", None))),
        )

    def update_tray(self):
        enabled = self.minimize_to_tray.get()
        if not enabled:
            self.minimize_pending = False
        if enabled and self.tray is None:
            with Image.open(LOGO) as image:
                icon = image.convert("RGBA")
            self.tray = pystray.Icon(TITLE, icon, TITLE, self.tray_menu())
            # The tray can still be initializing when the window exits.
            Thread(target=self.tray.run_detached, daemon=True,
                   kwargs={"setup": lambda _: self.events.put(("tray-ready", None))}).start()
        if self.tray_ready and self.tray.visible != enabled:
            try:
                self.tray.visible = enabled
            except OSError as error:
                self.set_status("Could not update the system tray icon.", str(error))

    def minimize(self):
        self.minimize_pending = not self.tray_ready
        if self.tray_ready:
            if self.tray.visible:
                self.withdraw()
            elif self.state() != "iconic":
                self.iconify()

    def restore_desktop_state(self, background):
        self.update_tray()
        restore_running = self.stored.get("bridgeEnabled") is True
        if restore_running:
            self.start()
        else:
            self.launch_selected_terminals()
        if (background and self.start_at_sign_in.get() and self.minimize_to_tray.get()
                and (not restore_running or self.server is not None)):
            self.minimize()

    def window_minimized(self, event):
        if event.widget is self and self.minimize_to_tray.get() and self.state() == "iconic":
            self.minimize()

    def close(self):
        if self.update_in_progress:
            return
        if self.minimize_to_tray.get():
            self.minimize()
        else:
            self.exit()

    def exit(self):
        if self.server:
            if self.server.started and not self.server.should_exit:
                self.remember_bridge_state(True)
            self.server.should_exit = True
        if self.tray_ready:
            self.tray.stop()
        self.destroy()


def main():
    parser = argparse.ArgumentParser(description=TITLE)
    parser.add_argument("--version", action="version", version=VERSION)
    parser.add_argument("--terminal")
    parser.add_argument("--origin")
    parser.add_argument("--background", action="store_true")
    parser.add_argument("--apply-update", nargs=3, metavar=("EXE", "PID", "SHA256"), help=argparse.SUPPRESS)
    parser.add_argument("--finish-update", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.apply_update:
        executable, pid, digest = args.apply_update
        try:
            apply_update(executable, int(pid), digest)
        except (OSError, ValueError) as error:
            language = display_language(read_preferences(SETTINGS).get("language"))
            messagebox.showerror(TITLE, message(language, "Could not update the bridge.") + "\n\n" + message(language, str(error)))
            sys.exit(1)
        return
    launcher = None

    def create_window():
        nonlocal launcher
        launch_error = ""
        try:
            # Start this private worker before the reader enters its no-launch job.
            launcher = TerminalLauncher()
        except OSError as error:
            launch_error = str(error)
        window = ReaderWindow(args.background, open_windows_reader(), terminal=args.terminal, origin=args.origin,
                              launcher=launcher, launcher_error=launch_error, finishing_update=bool(args.finish_update))
        if args.finish_update:
            directory = mark_update_ready(args.finish_update)
            Thread(target=clean_finished_update, args=(directory,), daemon=True).start()
        return window

    try:
        run_desktop(args.background, create_window)
    except (OSError, ImportError) as error:
        preferences = read_preferences(SETTINGS)
        language = display_language(preferences.get("language"))
        messagebox.showerror(TITLE, message(language, "Could not initialize the read-only bridge.") + f"\n\n{error}")
        sys.exit(1)
    finally:
        if launcher is not None:
            launcher.close()


if __name__ == "__main__":
    main()
