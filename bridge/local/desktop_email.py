"""Edit email alerts without crowding the main bridge window."""

import tkinter as tk
from tkinter import messagebox, ttk

from bridge.local.email_alerts import SMTP_MODES, read_email_settings, save_email_settings, smtp_settings


def show_email_settings(parent, stored, save, test):
    title = parent.t("Email alerts")
    dialog = tk.Toplevel(parent)
    dialog.title(title)
    dialog.transient(parent)
    dialog.resizable(width=True, height=False)
    dialog.grab_set()
    panel = ttk.Frame(dialog, padding=18)
    panel.grid(sticky="nsew")
    dialog.columnconfigure(0, weight=1)
    panel.columnconfigure(1, weight=1)
    values, _ = read_email_settings(stored)
    fields = {key: tk.StringVar(dialog, value=value) for key, value in values.items()}
    ttk.Label(panel, text=parent.t("Selected terminals only. An issue must last 1 minute. After an alert, 1 minute of normal operation triggers a recovery email."),
              wraplength=400).grid(row=0, column=0, columnspan=2, sticky="w", pady=(0, 10))

    def edited_values():
        return {key: field.get() for key, field in fields.items()}

    def change_security(_event):
        if fields["port"].get() in ("465", "587", ""):
            fields["port"].set("465" if fields["security"].get() == "TLS" else "587")

    for row, (key, label) in enumerate((
        ("host", "SMTP host"), ("port", "Port"), ("security", "SMTP security"),
        ("sender", "Sender email"), ("recipient", "Recipient email"),
        ("username", "SMTP username"), ("password", "SMTP app password"),
    ), start=1):
        ttk.Label(panel, text=parent.t(label)).grid(row=row, column=0, sticky="w", padx=(0, 10), pady=2)
        if key == "security":
            widget = ttk.Combobox(panel, state="readonly", textvariable=fields[key], values=SMTP_MODES, width=24)
            widget.bind("<<ComboboxSelected>>", change_security)
        else:
            widget = ttk.Entry(panel, textvariable=fields[key], width=28, show="*" if key == "password" else "")
        widget.grid(row=row, column=1, sticky="ew", pady=2)

    note = tk.StringVar(dialog)
    ttk.Label(panel, textvariable=note, wraplength=400).grid(row=8, column=0, columnspan=2, sticky="w", pady=4)
    actions = ttk.Frame(panel)
    actions.grid(row=9, column=0, columnspan=2, sticky="e", pady=(8, 0))

    def check_test():
        try:
            settings = smtp_settings(edited_values())
        except ValueError as error:
            note.set(parent.t(str(error)))
            return
        if test(settings, finish_test):
            note.set(parent.t("Sending test email…"))
            test_button.state(["disabled"])
        else:
            note.set(parent.t("An email is already being sent."))

    def finish_test(success):
        if dialog.winfo_exists():
            note.set(parent.t("Test email sent." if success else "Could not send email. Check the SMTP settings."))
            test_button.state(["!disabled"])

    def apply():
        try:
            settings = save_email_settings(edited_values())
        except ValueError as error:
            note.set(parent.t(str(error)))
        except (AttributeError, OSError):
            messagebox.showerror(title, parent.t("Could not protect the SMTP password."), parent=dialog)
        else:
            if save(settings):
                dialog.destroy()

    test_button = ttk.Button(actions, text=parent.t("Send test email"), command=check_test)
    test_button.pack(side="left", padx=(0, 6))
    ttk.Button(actions, text=parent.t("Cancel"), command=dialog.destroy).pack(side="left", padx=(0, 6))
    ttk.Button(actions, text=parent.t("Save"), command=apply).pack(side="left")
    dialog.bind("<Escape>", lambda _event: dialog.destroy())
    return dialog
