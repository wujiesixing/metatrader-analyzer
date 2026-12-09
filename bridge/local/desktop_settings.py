"""Validate the desktop bridge address and certificate mode."""

import ipaddress
import re
from dataclasses import dataclass
from urllib.parse import urlsplit

from bridge.remote.remote_reader import LOCAL_HOST, LOCAL_PORT, normalize_url


NONE, AUTOMATIC, PEM = "none", "automatic", "pem"
CERTIFICATE_MODES = (NONE, AUTOMATIC, PEM)


@dataclass(frozen=True)
class Endpoint:
    host: str
    port: int
    local: bool
    display: str
    address: str
    listen: str | None


def endpoint(host, port):
    host = host.strip() or LOCAL_HOST
    port = port.strip() or str(LOCAL_PORT)
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        raise ValueError("Enter a port between 1 and 65535.")
    if re.search(r"[\s/\\?#@%]", host):
        raise ValueError("Enter a domain or IP without a protocol or port.")
    if host.casefold() == "localhost":
        host = LOCAL_HOST
    ip = None
    try:
        ip = ipaddress.ip_address(host.removeprefix("[").removesuffix("]"))
    except ValueError:
        if any(character in host for character in ":[]") or re.fullmatch(r"(?:[0-9]+|0x[0-9a-f]+)", host.rsplit(".", 1)[-1], re.I):
            raise ValueError("Enter a domain or IP without a protocol or port.") from None
    if ip and (host.startswith("[") != host.endswith("]") or (ip.version == 4 and "[" in host)):
        raise ValueError("Enter a domain or IP without a protocol or port.")
    port = int(port)
    authority = f"[{ip.compressed}]" if ip and ip.version == 6 else str(ip or host)
    https = normalize_url(f"https://{authority}:{port}")
    hostname = urlsplit(https).hostname
    display = f"[{hostname}]:{port}" if ip and ip.version == 6 else f"{hostname}:{port}"
    local = ip is not None and (ip.version == 4 and ip.is_loopback or ip == ipaddress.IPv6Address("::1"))
    listen = hostname if local else "::" if ip and ip.version == 6 else "0.0.0.0" if ip else None
    return Endpoint(hostname, port, local, display, "http://" + display if local else https, listen)
