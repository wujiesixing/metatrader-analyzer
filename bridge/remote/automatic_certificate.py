"""Obtain and renew a browser-trusted reader certificate on the VPS."""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import ipaddress
import os
from pathlib import Path
import ssl
from tempfile import NamedTemporaryFile

from acme import challenges, client, errors, messages, standalone
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from josepy import JWKRSA
from requests.exceptions import RequestException

from bridge.branding import BRIDGE_FILE_STEM
from bridge.bridge_release import VERSION

DIRECTORY = "https://acme-v02.api.letsencrypt.org/directory"
TERMS = "https://letsencrypt.org/repository/"
CHALLENGE_PORT = 80


def challenge_listen_port():
    if os.environ.get("METATRADER_ANALYZER_BRIDGE_HOST") in ("Darwin", "Linux"):
        value = os.environ.get("METATRADER_ANALYZER_BRIDGE_HTTP01_PORT", "").strip()
        if value:
            if not value.isascii() or not value.isdecimal() or len(value) > 5 or not 1 <= int(value) <= 65535:
                raise CertificateError("Set METATRADER_ANALYZER_BRIDGE_HTTP01_PORT to a port between 1 and 65535.")
            return int(value)
    return CHALLENGE_PORT


class CertificateError(ValueError):
    pass


def private_key_pem(key):
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption())


def store_private(path, data, validate=None):
    temporary = NamedTemporaryFile(dir=path.parent, delete=False)
    pending = Path(temporary.name)
    try:
        with temporary:
            temporary.write(data)
        if validate:
            validate(pending)
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)


@contextmanager
def http_challenge(resources, port=CHALLENGE_PORT):
    try:
        server = standalone.HTTP01DualNetworkedServers(("", port), resources, timeout=3)
    except PermissionError as error:
        raise CertificateError("Certificate verification needs permission to listen on its TCP port.") from error
    except OSError as error:
        raise CertificateError("Cannot start certificate verification. Check that its TCP port is free.") from error
    server.serve_forever()
    try:
        yield server
    finally:
        server.shutdown_and_server_close()


def request_chain(account_key, csr, profile, *, challenge_port=CHALLENGE_PORT):
    network = client.ClientNetwork(key=JWKRSA(key=account_key), timeout=10, user_agent=f"{BRIDGE_FILE_STEM}/{VERSION}")
    with network.session:
        authority = client.ClientV2(client.ClientV2.get_directory(DIRECTORY, network), network)
        registration = messages.NewRegistration.from_data(terms_of_service_agreed=True)
        try:
            authority.new_account(registration)
        except errors.ConflictError as error:
            authority.query_registration(messages.RegistrationResource(uri=error.location, body=messages.Registration()))
        order = authority.new_order(csr, profile=profile)
        pending = []
        for authorization in order.authorizations:
            if authorization.body.status == messages.STATUS_VALID:
                continue
            challenge = next((item for item in authorization.body.challenges if isinstance(item.chall, challenges.HTTP01)), None)
            if challenge is None:
                raise CertificateError("Let's Encrypt did not offer HTTP-01 verification for this address.")
            pending.append((challenge, *challenge.response_and_validation(network.key)))
        if pending:
            resources = {standalone.HTTP01RequestHandler.HTTP01Resource(item.chall, response, validation)
                         for item, response, validation in pending}
            with http_challenge(resources, port=challenge_port):
                for item, response, _ in pending:
                    authority.answer_challenge(item, response)
                order = authority.poll_and_finalize(order)
        else:
            order = authority.poll_and_finalize(order)
        return order.fullchain_pem


class AutomaticCertificate:
    def __init__(self, directory, hostname, *, challenge_port=CHALLENGE_PORT):
        try:
            address = ipaddress.ip_address(hostname)
        except ValueError:
            if "." not in hostname or hostname.endswith((".localhost", ".local")):
                raise CertificateError("Enter a public VPS IP address or a public DNS name.") from None
            self.identifier = x509.DNSName(hostname)
            self.profile = None
        else:
            if not address.is_global or address.is_multicast or getattr(address, "scope_id", None):
                raise CertificateError("Automatic HTTPS requires the public VPS IP address or a public DNS name.")
            self.identifier = x509.IPAddress(address)
            self.profile = "shortlived"
        self.directory = Path(directory) / sha256(hostname.encode("ascii")).hexdigest()
        self.bundle = self.directory / "server.pem"
        self.account = self.directory / "account.pem"
        self.challenge_port = challenge_port

    def matching_certificate(self, pem, now):
        certificate = x509.load_pem_x509_certificate(pem)
        try:
            names = certificate.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        except x509.ExtensionNotFound as error:
            raise CertificateError("The certificate is missing the expected VPS address.") from error
        if self.identifier not in names or not certificate.not_valid_before_utc <= now < certificate.not_valid_after_utc:
            raise CertificateError("The certificate does not match the current VPS address or validity period.")
        return certificate

    def current(self):
        try:
            return self.matching_certificate(self.bundle.read_bytes(), datetime.now(timezone.utc))
        except (OSError, ValueError):
            return None

    def renewal_due(self):
        certificate = self.current()
        if certificate is None:
            return True
        lifetime = certificate.not_valid_after_utc - certificate.not_valid_before_utc
        return certificate.not_valid_after_utc - datetime.now(timezone.utc) <= min(timedelta(days=30), lifetime / 2)

    def account_key(self):
        try:
            return serialization.load_pem_private_key(self.account.read_bytes(), password=None)
        except FileNotFoundError:
            key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            store_private(self.account, private_key_pem(key))
            return key

    def obtain(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        key = ec.generate_private_key(ec.SECP256R1())
        csr = (x509.CertificateSigningRequestBuilder().subject_name(x509.Name([]))
               .add_extension(x509.SubjectAlternativeName([self.identifier]), critical=False)
               .sign(key, hashes.SHA256()).public_bytes(serialization.Encoding.PEM))
        try:
            chain = request_chain(self.account_key(), csr, self.profile, challenge_port=self.challenge_port)
        except (errors.ValidationError, errors.TimeoutError) as error:
            raise CertificateError("Certificate verification failed. Check public DNS and inbound TCP port 80.") from error
        except (errors.Error, RequestException) as error:
            raise CertificateError("Let's Encrypt could not issue a certificate. Check internet access and the VPS address, then retry.") from error
        if not chain:
            raise CertificateError("Let's Encrypt did not return a certificate.")
        chain = chain.encode("ascii")
        self.matching_certificate(chain, datetime.now(timezone.utc))
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        store_private(self.bundle, chain.rstrip() + b"\n" + private_key_pem(key),
                      lambda path: context.load_cert_chain(path))
