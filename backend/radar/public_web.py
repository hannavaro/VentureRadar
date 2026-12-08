"""Fetch public HTTP documents without allowing external content to choose an internal peer."""
from dataclasses import dataclass
from functools import lru_cache
import http.client
import ipaddress
import os
import re
import socket
import time
from urllib.parse import quote, urljoin, urlsplit, urlunsplit
from urllib.robotparser import RobotFileParser

AGENT = "VentureRadarResearch/1.0"
DOCUMENT_LIMIT = 1_800_000
TIMEOUT = 6


class FetchError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class Response:
    url: str
    status: int
    content_type: str
    body: bytes
    location: str | None = None


def public_target(url: str) -> tuple[str, str, str]:
    try:
        parts = urlsplit(url)
        hostname = (parts.hostname or "").encode("idna").decode("ascii").lower().rstrip(".")
        allowed_port = 443 if parts.scheme == "https" else 80
        if (parts.scheme not in {"https", "http"} or parts.username is not None
                or parts.password is not None or parts.port not in {None, allowed_port}
                or "." not in hostname or "\\" in url or any(ord(char) < 33 for char in url)):
            raise FetchError("unsafe_url")
        try:
            ipaddress.ip_address(hostname)
        except ValueError:
            pass
        else:
            raise FetchError("ip_literal")
        if hostname.endswith((".localhost", ".local", ".internal", ".invalid", ".onion")):
            raise FetchError("private_host")
        addresses = socket.getaddrinfo(hostname, allowed_port, type=socket.SOCK_STREAM)
        peers = list(dict.fromkeys(item[4][0] for item in addresses))
        if not peers or any(not ipaddress.ip_address(ip).is_global or ipaddress.ip_address(ip).is_multicast for ip in peers):
            raise FetchError("private_dns")
        peer = next((ip for ip in peers if ":" not in ip), peers[0])
        normalized = urlunsplit((parts.scheme, hostname, parts.path or "/", parts.query, ""))
        return normalized, hostname, peer
    except (ValueError, UnicodeError) as error:
        raise FetchError("invalid_url") from error
    except OSError as error:
        raise FetchError("dns_failure") from error


def request(url: str, *, limit: int = DOCUMENT_LIMIT, redirects: int = 3, return_redirect: bool = False,
            user_agent: str = AGENT,
            transfer_seconds: int = 13) -> Response:
    expires = time.monotonic() + transfer_seconds
    for hop in range(redirects + 1):
        current, hostname, peer = public_target(url)
        parts = urlsplit(current)
        connection_class = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        connection = connection_class(hostname, timeout=TIMEOUT)
        # Connect only to the same IP we checked. HTTPSConnection still uses the original hostname for TLS/SNI.
        connection._create_connection = lambda address, timeout, source_address: socket.create_connection(
            (peer, address[1]), timeout, source_address
        )
        try:
            path = quote(parts.path, safe="/%:@!$&'()*+,;=-._~")
            if parts.query:
                path += "?" + quote(parts.query, safe="=&%+,:;-._~/?")
            contact = os.getenv("RADAR_SEC_CONTACT", "").strip()
            agent = user_agent
            if (hostname == "sec.gov" or hostname.endswith(".sec.gov")) and re.fullmatch(r"[A-Za-z0-9_.+%-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", contact):
                agent = "VentureRadarResearch/2.2 " + contact
            connection.request("GET", path, headers={"User-Agent": agent, "Accept-Encoding": "identity", "Accept": "*/*"})
            result = connection.getresponse()
            if result.status in {301, 302, 303, 307, 308}:
                location = result.getheader("Location")
                if location and return_redirect:
                    return Response(current, result.status, "", b"", urljoin(current, location))
                if not location or hop >= redirects:
                    raise FetchError("redirect_limit")
                url = urljoin(current, location)
                continue
            content_type = (result.getheader("Content-Type") or "").split(";")[0].lower()
            if result.status != 200:
                return Response(current, result.status, content_type, b"")
            if result.getheader("Content-Encoding", "identity").lower() != "identity":
                raise FetchError("compressed_response")
            if result.length and result.length > limit:
                raise FetchError("size_limit")
            chunks, length = [], 0
            while True:
                if time.monotonic() > expires:
                    raise FetchError("time_limit")
                chunk = result.read1(min(65_536, limit - length + 1))
                if not chunk:
                    return Response(current, 200, content_type, b"".join(chunks))
                length += len(chunk)
                if length > limit:
                    raise FetchError("size_limit")
                chunks.append(chunk)
        except (OSError, http.client.HTTPException) as error:
            raise FetchError("network_failure") from error
        finally:
            connection.close()
    raise FetchError("redirect_limit")


@lru_cache(maxsize=256)
def robot_rules(origin: str, hour: int) -> RobotFileParser | None:
    result = request(origin + "/robots.txt", limit=300_000, redirects=2)
    if result.status in {404, 410}:
        return None
    if result.status != 200 or result.content_type not in {"text/plain", ""}:
        raise FetchError("robots_unavailable")
    rules = RobotFileParser()
    rules.parse(result.body.decode("utf-8", "replace").splitlines())
    return rules


def document(url: str, *, limit: int = DOCUMENT_LIMIT) -> Response:
    for _ in range(4):
        current, hostname, _ = public_target(url)
        scheme = urlsplit(current).scheme
        rules = robot_rules(f"{scheme}://{hostname}", int(time.time() // 3600))
        if rules and not rules.can_fetch(AGENT, current):
            raise FetchError("robots_denied")
        delay = rules.crawl_delay(AGENT) if rules else None
        if delay and delay > 3:
            raise FetchError("robots_crawl_delay")
        if delay:
            time.sleep(delay)
        result = request(current, limit=limit, return_redirect=True)
        if result.location:
            url = result.location
        elif result.status == 200:
            return result
        else:
            raise FetchError(f"http_{result.status}")
    raise FetchError("redirect_limit")
