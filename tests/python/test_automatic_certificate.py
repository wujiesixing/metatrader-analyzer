import ipaddress
import os
import socket
import ssl
import unittest
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import urlopen

from acme import challenges, errors, messages, standalone
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import NameOID

from bridge.remote.automatic_certificate import (
    AutomaticCertificate, CertificateError, challenge_listen_port, http_challenge, request_chain,
)
from bridge.remote.remote_reader import BRIDGE_ROUTE, ReloadableCertificate


PUBLIC_IP = "1.1.1.1"  # Used as a certificate identifier only. All sockets stay on the test machine.


class AutomaticCertificateTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.manager = AutomaticCertificate(temporary.name, PUBLIC_IP)
        self.ca_key = ec.generate_private_key(ec.SECP256R1())
        ca = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "MetaTrader Analyzer Bridge Test CA")])
        now = datetime.now(timezone.utc)
        self.ca = (x509.CertificateBuilder().subject_name(ca).issuer_name(ca).public_key(self.ca_key.public_key())
                   .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(days=1))
                   .not_valid_after(now + timedelta(days=20)).add_extension(x509.BasicConstraints(ca=True, path_length=0), True)
                   .add_extension(x509.SubjectKeyIdentifier.from_public_key(self.ca_key.public_key()), False)
                   .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), True)
                   .sign(self.ca_key, hashes.SHA256()))
        self.account_keys = []

    def issue(self, account_key, request, profile, *, challenge_port, days_remaining=6, identifier=None):
        self.assertEqual(profile, "shortlived")
        self.assertEqual(challenge_port, self.manager.challenge_port)
        self.account_keys.append(account_key.public_key().public_numbers())
        csr = x509.load_pem_x509_csr(request)
        self.assertTrue(csr.is_signature_valid)
        names = csr.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        self.assertEqual(list(names), [x509.IPAddress(ipaddress.ip_address(PUBLIC_IP))])
        if identifier is not None:
            names = x509.SubjectAlternativeName([identifier])
        expires = datetime.now(timezone.utc) + timedelta(days=days_remaining)
        leaf = (x509.CertificateBuilder().subject_name(csr.subject).issuer_name(self.ca.subject).public_key(csr.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(expires - timedelta(days=6, minutes=1))
                .not_valid_after(expires).add_extension(names, critical=True)
                .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(self.ca_key.public_key()), False)
                .sign(self.ca_key, hashes.SHA256()))
        return (leaf.public_bytes(serialization.Encoding.PEM) + self.ca.public_bytes(serialization.Encoding.PEM)).decode("ascii")

    def handshake(self, listener):
        client = ssl.create_default_context(cadata=self.ca.public_bytes(serialization.Encoding.PEM).decode("ascii"))
        server_sock, client_sock = socket.socketpair()
        server_sock.settimeout(5)
        client_sock.settimeout(5)

        def serve():
            with server_sock, listener.listener_context.wrap_socket(server_sock, server_side=True) as tls:
                tls.sendall(b"ok")

        thread = Thread(target=serve)
        thread.start()
        try:
            with client_sock, client.wrap_socket(client_sock, server_hostname=PUBLIC_IP) as tls:
                self.assertEqual(tls.recv(2), b"ok")
                return int(tls.getpeercert()["serialNumber"], 16)
        finally:
            thread.join()

    def test_ip_certificate_reuses_account_and_reloads_without_restarting_tls(self):
        with patch("bridge.remote.automatic_certificate.request_chain",
                   side_effect=lambda *args, **kwargs: self.issue(*args, **kwargs, days_remaining=2)):
            self.manager.obtain()
        self.assertTrue(self.manager.renewal_due())
        listener = ReloadableCertificate(self.manager.bundle, self.manager.bundle)
        first = self.manager.current().serial_number
        self.assertEqual(self.handshake(listener), first)

        with patch("bridge.remote.automatic_certificate.request_chain", side_effect=self.issue):
            self.manager.obtain()
        self.assertEqual(self.account_keys[0], self.account_keys[1])
        self.assertFalse(self.manager.renewal_due())
        listener.refresh()
        current = self.manager.current().serial_number
        self.assertNotEqual(first, current)
        self.assertEqual(self.handshake(listener), current)

    def test_failed_renewal_keeps_certificate(self):
        with patch("bridge.remote.automatic_certificate.request_chain", side_effect=self.issue):
            self.manager.obtain()
        original = self.manager.bundle.read_bytes()
        wrong_identifier = x509.DNSName("wrong.example.org")
        with patch("bridge.remote.automatic_certificate.request_chain",
                   side_effect=lambda *args, **kwargs: self.issue(*args, **kwargs, identifier=wrong_identifier)):
            with self.assertRaisesRegex(CertificateError, "does not match"):
                self.manager.obtain()
        self.assertEqual(self.manager.bundle.read_bytes(), original)

    def test_automatic_certificate_requires_public_address(self):
        for address in ("127.0.0.1", "192.168.0.1", "100.64.0.1", "224.0.0.1", "::1", "router.local", "localhost"):
            with self.subTest(address=address), self.assertRaises(CertificateError):
                AutomaticCertificate(self.manager.directory, address)

    def test_alternate_http01_listener_is_available_only_in_wine(self):
        with patch.dict(os.environ, {"METATRADER_ANALYZER_BRIDGE_HTTP01_PORT": "8080"}, clear=True):
            self.assertEqual(challenge_listen_port(), 80)
            for host in ("Darwin", "Linux"):
                os.environ["METATRADER_ANALYZER_BRIDGE_HOST"] = host
                self.assertEqual(challenge_listen_port(), 8080)
            os.environ["METATRADER_ANALYZER_BRIDGE_HTTP01_PORT"] = "invalid"
            with self.assertRaises(ValueError):
                challenge_listen_port()

    def test_challenge_listener_has_no_trade_routes_and_closes_after_use(self):
        challenge = challenges.HTTP01(token=b"x" * 16)
        resources = {standalone.HTTP01RequestHandler.HTTP01Resource(challenge, None, "synthetic-proof")}
        with http_challenge(resources, port=0) as listener:
            port = listener.getsocknames()[0][1]
            address = f"http://127.0.0.1:{port}"
            with urlopen(address + challenge.path, timeout=3) as response:
                self.assertEqual(response.read(), b"synthetic-proof")
            with self.assertRaises(HTTPError) as error:
                urlopen(address + BRIDGE_ROUTE, timeout=3)
            self.assertEqual(error.exception.code, 404)
            error.exception.close()
        with socket.socket() as sock:
            sock.settimeout(1)
            self.assertNotEqual(sock.connect_ex(("127.0.0.1", port)), 0)

    def test_acme_account_reuse_and_challenge_response(self):
        registration = "https://ca.example/account/1"
        challenge = messages.ChallengeBody(chall=challenges.HTTP01(token=b"x" * 16), status=messages.STATUS_PENDING)
        authorization = SimpleNamespace(body=SimpleNamespace(status=messages.STATUS_PENDING, challenges=[challenge]))
        order = SimpleNamespace(authorizations=[authorization])
        authority = Mock()
        authority.new_account.side_effect = errors.ConflictError(registration)
        authority.new_order.return_value = order
        authority.poll_and_finalize.return_value = SimpleNamespace(fullchain_pem="signed chain")
        listener_port = None

        @contextmanager
        def local_challenge(resources, *, port):
            nonlocal listener_port
            self.assertEqual(port, 8080)
            with http_challenge(resources, port=0) as listener:
                listener_port = listener.getsocknames()[0][1]
                yield

        def answer(item, response):
            self.assertIs(item, challenge)
            with urlopen(f"http://127.0.0.1:{listener_port}{challenge.chall.path}", timeout=3) as result:
                self.assertEqual(result.read().decode("ascii"), response.key_authorization)

        authority.answer_challenge.side_effect = answer
        account = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        with patch("bridge.remote.automatic_certificate.client.ClientV2", return_value=authority), \
                patch("bridge.remote.automatic_certificate.http_challenge", side_effect=local_challenge):
            self.assertEqual(request_chain(account, b"csr", "shortlived", challenge_port=8080), "signed chain")
        self.assertTrue(authority.new_account.call_args.args[0].terms_of_service_agreed)
        self.assertEqual(authority.query_registration.call_args.args[0].uri, registration)
        authority.new_order.assert_called_once_with(b"csr", profile="shortlived")
        authority.answer_challenge.assert_called_once()
        authority.poll_and_finalize.assert_called_once_with(order)
