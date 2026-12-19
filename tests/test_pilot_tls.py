"""Exercise disposable pilot certificates with a real, isolated TLS handshake."""

import os
import ssl
import stat
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv4Network, IPv6Address
from pathlib import Path
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from deploy import pilot_tls

IP = IPv4Address("10.23.4.5")


def connect(cert, key, root, host):
    """Pass actual TLS records between OpenSSL peers without opening a listener."""
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key)
    client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client.verify_flags |= ssl.VERIFY_X509_STRICT
    client.hostname_checks_common_name = False
    client.load_verify_locations(cadata=root.read_bytes())

    request, response = ssl.MemoryBIO(), ssl.MemoryBIO()
    site = server.wrap_bio(request, response, server_side=True)
    phone = client.wrap_bio(response, request, server_hostname=host)
    for _ in range(10):
        for peer in (phone, site):
            try:
                peer.do_handshake()
            except ssl.SSLWantReadError:
                pass
        if phone.version() and site.version():
            phone.write(b"GET / HTTP/1.0\r\n\r\n")
            return site.read()
    raise AssertionError("TLS handshake did not complete")


@unittest.skipUnless(os.name == "posix", "The Mac launcher uses POSIX directory permissions")
class PilotTLSTest(unittest.TestCase):
    def setUp(self):
        self.directory = Path(self.enterContext(tempfile.TemporaryDirectory()))

    def test_server_key_and_public_certificates(self):
        cert, key, root = pilot_tls.issue(self.directory, IP)
        self.assertEqual({cert, key, root}, set(self.directory.iterdir()))
        self.assertEqual(stat.S_IMODE(key.stat().st_mode), 0o600)
        self.assertEqual(root.name, "Yuntu-Pilot-CA.cer")
        ca = x509.load_der_x509_certificate(root.read_bytes())
        server = x509.load_pem_x509_certificate(cert.read_bytes())
        private = serialization.load_pem_private_key(key.read_bytes(), password=None)
        self.assertEqual(private.public_key(), server.public_key())
        self.assertNotEqual(private.public_key(), ca.public_key())
        self.assertEqual(cert.read_bytes(), server.public_bytes(serialization.Encoding.PEM))
        ca.verify_directly_issued_by(ca)
        server.verify_directly_issued_by(ca)
        name = ca.subject.get_attributes_for_oid(x509.NameOID.COMMON_NAME)[0].value
        self.assertRegex(name, r"^Yuntu Pilot CA [0-9A-F]{8}$")

        now = datetime.now(UTC)
        for item in (ca, server):
            self.assertIsInstance(item.public_key(), rsa.RSAPublicKey)
            self.assertGreaterEqual(item.public_key().key_size, 2048)
            self.assertIsInstance(item.signature_hash_algorithm, hashes.SHA256)
            self.assertLessEqual(item.not_valid_before_utc, now)
            self.assertGreater(item.not_valid_after_utc, now)
            self.assertLessEqual(
                item.not_valid_after_utc - item.not_valid_before_utc, timedelta(days=7)
            )
            get = item.extensions.get_extension_for_class
            self.assertTrue(get(x509.BasicConstraints).critical)
            self.assertEqual(
                get(x509.BasicConstraints).value,
                x509.BasicConstraints(
                    ca=item is ca,
                    path_length=0 if item is ca else None,
                ),
            )
            self.assertTrue(get(x509.KeyUsage).critical)
            self.assertEqual(get(x509.KeyUsage).value.key_cert_sign, item is ca)
            self.assertEqual(
                list(get(x509.ExtendedKeyUsage).value), [x509.ExtendedKeyUsageOID.SERVER_AUTH]
            )
        scope = ca.extensions.get_extension_for_class(x509.NameConstraints)
        self.assertTrue(scope.critical)
        self.assertEqual(scope.value.permitted_subtrees, [x509.IPAddress(IPv4Network((IP, 32)))])
        san = server.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
        self.assertEqual(list(san), [x509.IPAddress(IP)])

    def test_only_the_matching_issuer_and_address_complete_tls(self):
        cert, key, root = pilot_tls.issue(self.directory, IP)
        self.assertEqual(connect(cert, key, root, str(IP)), b"GET / HTTP/1.0\r\n\r\n")
        for host in ("10.23.4.6", "localhost"):
            with self.assertRaises(ssl.SSLCertVerificationError):
                connect(cert, key, root, host)
        second = self.directory / "second"
        second.mkdir(mode=0o700)
        _, other_key, other_root = pilot_tls.issue(second, IP)
        self.assertNotEqual(key.read_bytes(), other_key.read_bytes())
        with self.assertRaises(ssl.SSLCertVerificationError):
            connect(cert, key, other_root, str(IP))

    def test_requires_a_concrete_ipv4_address_and_empty_private_directory(self):
        for address in (IPv4Address("0.0.0.0"), IPv4Address("224.0.0.1"), IPv6Address("::1")):
            with self.assertRaises(ValueError):
                pilot_tls.issue(self.directory, address)
        self.directory.chmod(0o755)
        with self.assertRaises(PermissionError):
            pilot_tls.issue(self.directory, IP)
        self.directory.chmod(0o700)
        target = self.directory / "existing"
        target.write_bytes(b"keep")
        with self.assertRaises(FileExistsError):
            pilot_tls.issue(self.directory, IP)
        self.assertEqual(list(self.directory.iterdir()), [target])
        self.assertEqual(target.read_bytes(), b"keep")

    def test_exclusive_creation_and_rollback_if_a_file_appears_during_issuance(self):
        real_open = os.open
        collision = self.directory / pilot_tls.KEY_FILE

        def open_with_collision(path, *args, **kwargs):
            if path == collision.name:
                collision.write_bytes(b"keep")
            return real_open(path, *args, **kwargs)

        with patch.object(os, "open", open_with_collision), self.assertRaises(FileExistsError):
            pilot_tls.issue(self.directory, IP)
        self.assertEqual(list(self.directory.iterdir()), [collision])
        self.assertEqual(collision.read_bytes(), b"keep")
