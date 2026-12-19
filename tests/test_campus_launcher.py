"""Offline campus launcher checks using ephemeral certificates and the real TLS stack."""

import io
import os
import stat
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from pathlib import Path
from unittest.mock import patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from dotenv import dotenv_values

from deploy import campus


class CampusLauncherTest(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.config = self.root / ".env.campus"
        self.enterContext(patch.object(campus, "CONFIG", self.config))
        self.enterContext(patch.object(campus, "ROOT", self.root))
        self.enterContext(patch.dict(os.environ, {
            "OPENAI_API_KEY": "developer-secret", "RBCC_STAFF_KEY": "developer-secret",
            "DEEPSEEK_API_KEY": "developer-secret", "RBCC_LLM_URL": "https://untrusted.invalid/",
            "AMAP_WEB_SERVICE_KEY": "developer-secret", "RBCC_OFFLINE": "1",
        }))
        self.server = self.enterContext(patch.object(campus.uvicorn, "run"))
        self.invoke("init")
        self.template = dotenv_values(self.config, interpolate=False)
        self.code = self.template["RBCC_CAMPUS_CODE"]

    def invoke(self, command, success=True):
        output = io.StringIO()
        with redirect_stdout(output), redirect_stderr(output):
            status = campus.main([command])
        self.assertEqual(status, 0 if success else 1, output.getvalue())
        for secret in (getattr(self, "code", ""), "developer-secret", "campus-secret"):
            if secret:
                self.assertNotIn(secret, output.getvalue())
        return output.getvalue()

    def configure(self, **changes):
        values = {
            **self.template,
            "RBCC_CAMPUS_ORIGIN": "https://127.0.0.1:8443",
            "RBCC_CAMPUS_BIND": "127.0.0.1",
            "RBCC_CAMPUS_NETWORKS": "127.0.0.1/32,10.42.0.0/16",
            "RBCC_TLS_CERT": "cert.pem", "RBCC_TLS_KEY": "key.pem",
            "OPENAI_API_KEY": "campus-secret", **changes,
        }
        self.config.write_text("".join(f"{k}={v}\n" for k, v in values.items()), encoding="utf-8")

    def certificate(self, start=-1, end=1):
        key = ec.generate_private_key(ec.SECP256R1())
        (self.root / "key.pem").write_bytes(key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        ))
        name = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "wrong.example.test")])
        now = datetime.now(UTC)
        subject = x509.SubjectAlternativeName([
            x509.DNSName("pilot.example.test"), x509.IPAddress(ip_address("127.0.0.1")),
        ])
        cert = (
            x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now + timedelta(days=start))
            .not_valid_after(now + timedelta(days=end)).add_extension(subject, critical=False)
            .sign(key, hashes.SHA256())
        )
        (self.root / "cert.pem").write_bytes(cert.public_bytes(serialization.Encoding.PEM))

    def test_init_is_private_random_and_never_overwrites(self):
        self.assertGreaterEqual(len(self.code), 32)
        self.assertFalse(self.template["OPENAI_API_KEY"])
        if os.name == "posix":
            self.assertEqual(stat.S_IMODE(self.config.stat().st_mode), 0o600)
        self.invoke("init", success=False)
        self.assertEqual(dotenv_values(self.config), self.template)
        self.invoke("serve", success=False)
        self.config.unlink()
        self.invoke("check", success=False)
        output = self.invoke("init")
        new = dotenv_values(self.config)["RBCC_CAMPUS_CODE"]
        self.assertNotEqual(new, self.code)
        self.assertNotIn(new, output)
        self.server.assert_not_called()

    def test_fails_closed_for_unsafe_config_and_inherited_keys(self):
        self.certificate()
        for change in [
            {"OPENAI_API_KEY": ""}, {"RBCC_CAMPUS_CODE": "short"},
            {"RBCC_CAMPUS_BIND": "0.0.0.0"}, {"RBCC_CAMPUS_BIND": "::"},
            {"RBCC_CAMPUS_BIND": "255.255.255.255"},
            {"RBCC_CAMPUS_BIND": "localhost"}, {"RBCC_CAMPUS_NETWORKS": "0.0.0.0/0"},
            {"RBCC_CAMPUS_NETWORKS": ""}, {"RBCC_CAMPUS_ORIGIN": "http://127.0.0.1:8443"},
            {"RBCC_STAFF_KEY": "campus-secret"}, {"RBCC_LLM_URL": "https://untrusted.invalid/"},
            {"RBCC_OFFLINE": "yes"}, {"RBCC_AGENT_ENABLED": "true"},
            {"RBCC_CHAT_DAILY_LIMIT": "-1"}, {"RBCC_TICKET_USER_MINUTE_LIMIT": "NaN"},
            {"RBCC_DB": "frontend/dist/unsafe.sqlite"},
        ]:
            with self.subTest(setting=next(iter(change))):
                self.configure(**change)
                self.invoke("serve", success=False)
        if os.name == "posix":
            self.configure()
            self.config.chmod(0o644)
            self.invoke("serve", success=False)
        self.server.assert_not_called()

    def test_tls_requires_matching_key_san_and_current_validity(self):
        self.configure()
        self.invoke("serve", success=False)
        self.certificate()
        self.invoke("check")
        self.configure(RBCC_CAMPUS_ORIGIN="https://wrong.example.test:8443")
        self.invoke("serve", success=False)  # Common name alone is not a SAN.
        self.configure()
        old_key = (self.root / "key.pem").read_bytes()
        self.certificate()
        (self.root / "key.pem").write_bytes(old_key)
        self.invoke("serve", success=False)
        for start, end in [(-3, -1), (1, 2)]:
            self.certificate(start, end)
            self.invoke("serve", success=False)
        self.server.assert_not_called()

    def test_offline_opt_in_and_chat_only_without_revealing_secrets(self):
        self.certificate()
        self.configure(OPENAI_API_KEY="", RBCC_OFFLINE="1")
        self.invoke("check")
        self.assertEqual(os.environ["RBCC_OFFLINE"], "1")
        self.configure(OPENAI_API_KEY="", DEEPSEEK_API_KEY="campus-secret")
        self.assertIn("机票", self.invoke("check"))
        self.server.assert_not_called()

    def test_in_memory_settings_skip_the_file_but_use_the_same_checks(self):
        self.certificate()
        self.configure(RBCC_CAMPUS_ORIGIN="https://pilot.example.test:9443")
        values = campus.load_settings()
        expected = campus.preflight()
        self.config.unlink()
        local = self.root / ".env"
        local.write_text("RBCC_LLM_URL=https://untrusted.invalid/\n", encoding="utf-8")
        self.assertEqual(campus.preflight(values), expected)
        self.assertNotIn("RBCC_LLM_URL", os.environ)
        self.assertEqual(local.read_text(encoding="utf-8"), "RBCC_LLM_URL=https://untrusted.invalid/\n")
        with self.assertRaises(campus.ConfigurationError):
            campus.preflight({**values, "RBCC_CAMPUS_BIND": "0.0.0.0"})
        with self.assertRaises(campus.ConfigurationError):
            campus.preflight({})
        self.server.assert_not_called()

    def test_serve_has_one_direct_https_worker_without_development_settings(self):
        self.certificate()
        self.configure(
            RBCC_CAMPUS_ORIGIN="https://pilot.example.test:9443",
            OPENAI_CHAT_MODEL="$" + "{HOME}", RBCC_CHAT_DAILY_LIMIT="0",
        )
        self.invoke("serve")
        self.server.assert_called_once_with(
            "backend.main:app", host="127.0.0.1", port=9443, workers=1,
            ssl_certfile=str(self.root / "cert.pem"), ssl_keyfile=str(self.root / "key.pem"),
            proxy_headers=False, server_header=False, access_log=False,
        )
        self.assertEqual(os.environ["RBCC_CAMPUS"], "1")
        self.assertEqual(os.environ["OPENAI_CHAT_MODEL"], "$" + "{HOME}")
        self.assertEqual(os.environ["RBCC_CHAT_DAILY_LIMIT"], "0")
        self.assertEqual(os.environ["RBCC_DB"], str(self.root / ".rbcc/campus.sqlite"))
        for name in ("RBCC_LLM_URL", "RBCC_STAFF_KEY", "DEEPSEEK_API_KEY", "AMAP_WEB_SERVICE_KEY"):
            self.assertNotIn(name, os.environ)
