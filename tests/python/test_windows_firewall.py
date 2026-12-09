from base64 import b64decode
import os
from pathlib import Path
import re
import unittest
from unittest.mock import patch

from bridge.local import windows_firewall as firewall


class WindowsFirewallTests(unittest.TestCase):
    def setUp(self):
        self.executable = (Path.cwd() / "VPS apps' 桥接" / "MetaTraderAnalyzerBridge-Windows-x64-2.0.0.exe").resolve()
        self.enterContext(patch.dict(os.environ))
        os.environ.pop("METATRADER_ANALYZER_BRIDGE_HOST", None)
        self.enterContext(patch.multiple(firewall.sys, platform="win32", frozen=True, executable=str(self.executable),
                                        create=True))
        self.enterContext(patch.object(firewall, "windows_powershell"))
        self.powershell = self.enterContext(patch.object(firewall, "run_powershell", return_value=0))

    def test_matching_rule_does_not_request_elevation(self):
        firewall.configure_windows_firewall(8765, False)
        self.powershell.assert_called_once()
        script = self.powershell.call_args.args[1]
        encoded_path = re.search(r"\$bridgeExe = .*FromBase64String\('([^']+)'\)", script).group(1)
        self.assertEqual(b64decode(encoded_path).decode("utf-8"), str(self.executable))
        self.assertIn("$bridgePort = 8765", script)
        self.assertIn("$includeHttp01 = $false", script)

    def test_remote_port_and_http01_share_one_elevation(self):
        self.powershell.side_effect = [firewall.NEEDS_ADMINISTRATOR, 0]
        firewall.configure_windows_firewall(8443, True)
        command, elevation = (call.args[1] for call in self.powershell.call_args_list)
        self.assertIn("$bridgePort = 8443", command)
        self.assertIn("$includeHttp01 = $true", command)
        self.assertIn("Id = 'MetaTraderAnalyzerBridge.HTTPS'", command)
        self.assertIn("Id = 'MetaTraderAnalyzerBridge.HTTP-01'", command)
        self.assertIn("Verb = 'RunAs'", elevation)
        self.assertIn(f"$command = @'\n{command}\n'@", elevation)

    def test_conflicting_rule_is_reported_without_requesting_elevation(self):
        self.powershell.return_value = firewall.RULE_CONFLICT
        with self.assertRaisesRegex(OSError, "conflicting settings"):
            firewall.configure_windows_firewall(8765, True)
        self.powershell.assert_called_once()

    def test_skip_for_the_wine_launcher_and_python_interpreter(self):
        with patch.dict(os.environ, {"METATRADER_ANALYZER_BRIDGE_HOST": "Linux"}):
            firewall.configure_windows_firewall(8765, True)
        with patch.object(firewall.sys, "frozen", False):
            firewall.configure_windows_firewall(8765, True)
        self.powershell.assert_not_called()

    def test_invalid_rule_arguments_never_reach_powershell(self):
        for port, automatic in ((0, True), (65536, False), ("8765", True), (8765, "true")):
            with self.subTest(port=port, automatic=automatic), self.assertRaises(ValueError):
                firewall.configure_windows_firewall(port, automatic)
        self.powershell.assert_not_called()
