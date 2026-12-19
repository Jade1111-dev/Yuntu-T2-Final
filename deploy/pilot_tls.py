"""One disposable issuer for a single Mac pilot HTTPS address. No trust-store changes."""

import os
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa

CERT_FILE = "server.pem"
KEY_FILE = "server-key.pem"
ROOT_FILE = "Yuntu-Pilot-CA.cer"
ROOT_PREFIX = "Yuntu Pilot CA "


def _credentials(address: IPv4Address) -> tuple[bytes, bytes, bytes]:
    """Serialize only the two public certificates and the server's private key."""
    start = datetime.now(UTC) - timedelta(minutes=5)
    end = start + timedelta(days=7)
    issuer_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    server_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    issuer_id = x509.SubjectKeyIdentifier.from_public_key(issuer_key.public_key())
    # Short display suffix distinguishes installations. Verify the full certificate
    # fingerprint separately when pairing a phone.
    label = ROOT_PREFIX + issuer_id.digest[:4].hex().upper()
    issuer = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, label)])
    subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, str(address))])
    base = (
        x509.CertificateBuilder()
        .issuer_name(issuer)
        .not_valid_before(start)
        .not_valid_after(end)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_subject_key_identifier(issuer_id),
            critical=False,
        )
        .add_extension(
            x509.ExtendedKeyUsage([x509.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False
        )
    )
    root = (
        base.subject_name(issuer)
        .public_key(issuer_key.public_key())
        .serial_number(x509.random_serial_number())
        .add_extension(issuer_id, critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(_usage(ca=True), critical=True)
        .add_extension(
            x509.NameConstraints(
                permitted_subtrees=[x509.IPAddress(IPv4Network((address, 32)))],
                excluded_subtrees=None,
            ),
            critical=True,
        )
        .sign(issuer_key, hashes.SHA256())
    )
    leaf = (
        base.subject_name(subject)
        .public_key(server_key.public_key())
        .serial_number(x509.random_serial_number())
        .add_extension(
            x509.SubjectKeyIdentifier.from_public_key(server_key.public_key()), critical=False
        )
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(_usage(ca=False), critical=True)
        .add_extension(x509.SubjectAlternativeName([x509.IPAddress(address)]), critical=False)
        .sign(issuer_key, hashes.SHA256())
    )
    return (
        leaf.public_bytes(serialization.Encoding.PEM),
        server_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        ),
        root.public_bytes(serialization.Encoding.DER),
    )


def _usage(*, ca: bool) -> x509.KeyUsage:
    return x509.KeyUsage(
        digital_signature=not ca,
        content_commitment=False,
        key_encipherment=not ca,
        data_encipherment=False,
        key_agreement=False,
        key_cert_sign=ca,
        crl_sign=False,
        encipher_only=False,
        decipher_only=False,
    )


def issue(directory: Path, address: IPv4Address) -> tuple[Path, Path, Path]:
    """Write a fresh server certificate, private key and AirDrop-ready public root.

    The caller owns the new, empty private directory. Use its open descriptor
    throughout so replacing a path component cannot redirect the key write.
    """
    if not isinstance(address, IPv4Address) or address.is_unspecified or address.is_multicast:
        raise ValueError("需要指定校网 IPv4 地址。")
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError("证书目录必须仅当前用户可访问。")
        if os.listdir(fd):
            raise FileExistsError("证书目录非空，未覆盖任何已有文件。")
        files = (CERT_FILE, KEY_FILE, ROOT_FILE)
        with ExitStack() as rollback:
            for name, data in zip(files, _credentials(address), strict=True):
                out = os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=fd)
                rollback.callback(os.unlink, name, dir_fd=fd)
                with os.fdopen(out, "wb") as stream:
                    stream.write(data)
            rollback.pop_all()
    finally:
        os.close(fd)
    return directory / CERT_FILE, directory / KEY_FILE, directory / ROOT_FILE
