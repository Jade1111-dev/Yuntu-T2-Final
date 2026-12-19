"""Offline checks for the Mac launcher. No real .env, DNS, Apple system access or HTTP listener."""

import io
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv4Interface
from pathlib import Path
from unittest.mock import Mock, patch

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from deploy import campus, mac


class TTY(io.StringIO):
    def isatty(self):
        return True


class MacTest(unittest.TestCase):
    def setUp(self):
        self.home = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        self.store = self.home / "Yuntu" / "Pilot"
        self.env = self.home / ".env"
        self.enterContext(patch.object(mac, "PILOT", self.store))
        self.enterContext(patch.object(mac, "ENV_FILE", self.env))
        self.enterContext(patch.dict(os.environ, {"OPENAI_API_KEY": "old-secret"}, clear=True))
        self.serve = self.enterContext(patch.object(campus.uvicorn, "run"))
        sock = self.enterContext(patch.object(campus.socket, "socket"))
        self.probe = sock.return_value.__enter__.return_value
        self.run_cmd = self.enterContext(patch.object(mac, "_run"))
        self.password = self.enterContext(patch.object(mac.getpass, "getpass", return_value=""))
        self.invite = Mock()
        self.enterContext(patch.dict(sys.modules, {"deploy.invite": self.invite}))
        self.dns = self.enterContext(patch.object(mac.socket, "getaddrinfo"))
        self.dns.return_value = [(2, 1, 6, "", ("10.4.161.18", 8443))]

    def configure(self, contents):
        self.env.write_text(contents, encoding="utf-8")
        self.env.chmod(0o600)

    def pair(self, name="yuntu.example.edu", expires=3):
        """Ephemeral two-certificate chain. No local trust store is opened."""
        server_key = ec.generate_private_key(ec.SECP256R1())
        issuer_key = ec.generate_private_key(ec.SECP256R1())
        now = datetime.now(UTC)
        issuer = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, "School Fixture")])
        subject = x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME, name)])
        base = (
            x509.CertificateBuilder().issuer_name(issuer)
            .not_valid_before(now - timedelta(days=2))
        )
        root = (
            base.subject_name(issuer).public_key(issuer_key.public_key())
            .not_valid_after(now + timedelta(days=90)).serial_number(x509.random_serial_number())
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .sign(issuer_key, hashes.SHA256())
        )
        leaf = (
            base.subject_name(subject).public_key(server_key.public_key())
            .not_valid_after(now + timedelta(days=expires)).serial_number(x509.random_serial_number())
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(name)]), critical=False)
            .sign(issuer_key, hashes.SHA256())
        )
        cert, key = self.home / "school chain.pem", self.home / "secret-key.pem"
        cert.write_bytes(b"".join(c.public_bytes(serialization.Encoding.PEM) for c in (leaf, root)))
        key.write_bytes(server_key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        ))
        key.chmod(0o600)
        return cert, key

    def test_network_from_mac_default_interface_narrows_to_at_most_22(self):
        self.run_cmd.side_effect = [
            "   gateway: 10.23.0.1\n   interface: en7\n",
            "\tinet 10.23.16.42 netmask 0xffff0000 broadcast 10.23.255.255\n\tstatus: active",
        ]
        name, interface = mac.network()
        self.assertEqual(name, "en7")
        self.assertEqual(interface, IPv4Interface("10.23.16.42/16"))
        self.run_cmd.assert_called_with("/sbin/ifconfig", "en7")
        self.assertEqual(mac.scope(interface, []), "10.23.16.0/22")
        self.assertEqual(mac.scope(IPv4Interface("10.23.16.42/29"), []), "10.23.16.40/29")
        self.assertEqual(
            mac.scope(interface, ["10.23.16.41", "10.23.7.9", "10.23.16.41"]),
            "10.23.16.41/32,10.23.7.9/32",
        )
        for bad in ("10.23.16.42", "10.23.255.255", "10.23.0.0", "10.25.0.1", "0.0.0.0/0", "::1"):
            with self.assertRaises(campus.ConfigurationError):
                mac.scope(interface, [bad])

    def test_vpn_loopback_and_ambiguous_network_fail_closed(self):
        line = "inet 10.23.16.42 netmask 0xffffff00\n"
        for device, info in (
            ("utun2", line),
            ("en0", line * 2),
            ("en0", line + "status: inactive"),
            ("en0", "inet 127.0.0.1 netmask 0xff000000"),
            ("en0", "inet 169.254.3.4 netmask 0xffff0000"),
            ("en0", "inet 8.8.8.8 netmask 0xffffff00"),
            ("en0", "inet 172.32.11.6 netmask 0xffffff00"),
            ("en0", "inet 192.168.11.6 netmask 0xff000000"),
        ):
            self.run_cmd.side_effect = [f"interface: {device}\n", info]
            with self.assertRaises(campus.ConfigurationError):
                mac.network()

    def launch(self, *args, interactive=True, missing_qr=False):
        # Model the campus subnet without binding an actual socket.
        wifi = ("en0", IPv4Interface("10.4.161.18/22"))
        out = TTY() if interactive else io.StringIO()
        qr = Mock()
        with (
            patch.object(mac, "IS_MAC", True),
            patch.object(sys, "stdin", TTY()),
            patch.object(mac, "network", return_value=wifi),
            patch.dict(sys.modules, {"qrcode": None if missing_qr else qr}),
            redirect_stderr(out),
            redirect_stdout(out),
        ):
            code = mac.main(list(args))
        output = out.getvalue()
        self.assertNotIn("secret", output)
        self.assertNotIn("server-key.pem", output)
        return code, output, qr.QRCode.return_value

    def test_private_wifi_ranges(self):
        for addr in ("172.16.1.5", "172.31.72.13", "192.168.5.77"):
            self.run_cmd.side_effect = ["interface: en0", f"inet {addr} netmask 0xffffff00"]
            self.assertEqual(mac.network()[1].ip, IPv4Address(addr))

    def test_no_tty_or_ssh_never_starts(self):
        self.assertEqual(self.launch(interactive=False)[0], 1)
        with patch.dict(os.environ, {"SSH_CONNECTION": "remote"}):
            self.assertEqual(self.launch()[0], 1)
        self.assertFalse(self.store.exists())
        self.serve.assert_not_called()
        self.run_cmd.assert_not_called()
        self.password.assert_not_called()

    def test_no_prompt_guest_link_uses_wifi_22_and_private_key_stays_private(self):
        self.configure("RBCC_OFFLINE=1\n")
        code, output, qr = self.launch()
        self.assertEqual(code, 0, output)
        origin = "http://10.4.161.18:8771"
        invite = os.environ["RBCC_LAN_INVITE"]
        self.assertRegex(invite, rf"^[{mac.INVITE_CHARS}]{{8}}$")
        url = f"{origin}/{invite}"
        secret = os.environ["RBCC_CAMPUS_CODE"]
        self.assertGreaterEqual(len(secret), 32)
        self.assertNotIn(secret, output)
        self.assertEqual(output.count(origin), 1)
        self.assertIn(url, output)
        self.assertIn("Control + C", output)
        for label in ("YES", "口令", "机票", "证书", "Finder", "https://"):
            self.assertNotIn(label, output)
        self.assertIn("HTTP 未加密", output)
        self.assertIn("个人信息", output)
        self.assertEqual(os.environ["RBCC_CAMPUS"], "1")
        self.assertEqual(os.environ["RBCC_LAN"], "1")
        self.assertEqual(os.environ["RBCC_CAMPUS_ORIGIN"], origin)
        self.assertEqual(os.environ["RBCC_CAMPUS_BIND"], "10.4.161.18")
        self.assertEqual(os.environ["RBCC_CAMPUS_NETWORKS"], "10.4.160.0/22")
        self.assertEqual(os.environ["RBCC_DB"], str(self.store / "lan.sqlite"))
        self.assertEqual(os.environ["RBCC_OFFLINE"], "1")
        self.assertEqual(os.environ["RBCC_TICKET_DAILY_LIMIT"], "0")
        self.assertNotIn("OPENAI_API_KEY", os.environ)
        self.assertNotIn("RBCC_TLS_KEY", os.environ)
        self.assertNotIn("RBCC_TLS_CERT", os.environ)
        self.assertFalse((self.store / "Share").exists())
        self.assertFalse((self.store / "TLS").exists())
        self.password.assert_not_called()
        qr.add_data.assert_called_once_with(url)
        qr.print_ascii.assert_called_once_with(tty=True)
        self.probe.bind.assert_any_call(("10.4.161.18", 8771))
        self.serve.assert_called_once_with(
            "backend.main:app", host="10.4.161.18", port=8771, log_level="warning",
            access_log=False, proxy_headers=False, server_header=False, workers=1,
        )
        invitation = self.store / "Yuntu-Install.html"
        self.invite.write_invite.assert_called_once_with(invitation, url, lan=True)
        self.run_cmd.assert_called_once_with("/usr/bin/open", str(invitation))
        self.assertEqual(self.launch("--phone", "10.4.163.8")[0], 0)
        self.assertEqual(os.environ["RBCC_CAMPUS_NETWORKS"], "10.4.163.8/32")
        self.assertNotEqual(secret, os.environ["RBCC_CAMPUS_CODE"])
        self.assertNotEqual(invite, os.environ["RBCC_LAN_INVITE"])

    def test_single_named_phone_across_subnets_without_broadening_default(self):
        self.configure("RBCC_OFFLINE=1\n")
        self.assertEqual(self.launch("--phone", "10.4.168.56")[0], 0)
        self.assertEqual(os.environ["RBCC_CAMPUS_NETWORKS"], "10.4.168.56/32")
        self.assertEqual(self.launch("--phone", "10.5.168.56")[0], 1)

    def test_relay_explicit_opt_in_works_without_lan_and_never_mixes_modes(self):
        self.configure("OPENAI_API_KEY=model-secret\n")
        with patch("deploy.relay.run") as run:
            self.assertEqual(self.launch("--share", "--phone", "10.4.161.6")[0], 1)
            run.assert_not_called()
            self.assertEqual(self.launch("--share")[0], 0)
            run.assert_called_once()
            self.assertEqual(run.call_args.args[1]["OPENAI_API_KEY"], "model-secret")
            self.assertEqual(run.call_args.args[1]["RBCC_DB"], str(self.store / "share.sqlite"))
            self.probe.bind.assert_not_called()

    def test_both_tunnels_unavailable_never_exposes_lan_or_shows_qr(self):
        from deploy import relay

        self.configure("RBCC_OFFLINE=1\n")
        self.probe.getsockname.return_value = ("127.0.0.1", 19191)
        with (
            patch.object(relay, "_ensure_pinggy", side_effect=relay.Unavailable("Pinggy 不可用")),
            patch.object(relay, "connector", return_value="cloudflared"),
            patch.object(relay.subprocess, "Popen", side_effect=OSError("Cloudflare 不可用")),
        ):
            status, output, qr = self.launch("--share")
        self.assertEqual(status, 1)
        self.assertIn("两条隧道均未建立", output)
        self.assertNotIn("http://", output)
        self.probe.bind.assert_called_once_with(("127.0.0.1", 0))
        qr.add_data.assert_not_called()
        self.invite.write_invite.assert_not_called()
        self.serve.assert_not_called()

    def test_port_conflict_stops_before_any_prompt_or_invitation(self):
        self.probe.bind.side_effect = OSError("secret")
        code, output, _ = self.launch()
        self.assertEqual(code, 1)
        self.assertIn("8771", output)
        self.assertNotIn("http://", output)
        self.serve.assert_not_called()
        self.password.assert_not_called()
        self.invite.write_invite.assert_not_called()
        self.assertFalse(self.store.exists())

    def test_http_is_memory_only_not_a_file_or_inherited_environment_switch(self):
        config = self.home / ".env.campus"
        env = {
            "RBCC_CAMPUS_ORIGIN": "http://10.4.161.18:8771",
            "RBCC_CAMPUS_BIND": "10.4.161.18", "RBCC_CAMPUS_NETWORKS": "10.4.160.0/22",
            "RBCC_CAMPUS_CODE": "internal-secret-" * 3, "RBCC_OFFLINE": "1",
        }
        inherited = {"RBCC_LAN": "1", "RBCC_LAN_INVITE": "abcdef23"}
        with patch.object(campus, "CONFIG", config), patch.dict(os.environ, inherited):
            for extra in ({}, inherited):
                config.write_text("".join(f"{k}={v}\n" for k, v in {**env, **extra}.items()))
                config.chmod(0o600)
                with self.assertRaises(campus.ConfigurationError):
                    campus.preflight()
            with self.assertRaises(campus.ConfigurationError):
                campus.preflight(mac_lan_invite="abcdefgh")
        for invalid in ("", "abcd", "aabbcc/d", "AA123456"):
            with self.assertRaises(campus.ConfigurationError):
                campus.preflight(env, mac_lan_invite=invalid)
        with self.assertRaises(campus.ConfigurationError):
            campus.preflight({**env, "RBCC_TLS_KEY": "unused.pem"}, mac_lan_invite="abcdefgh")

    def test_only_model_settings_and_limits_are_loaded_without_interpolation(self):
        config = (
            "DEEPSEEK_API_KEY=demo-secret\nOPENAI_CHAT_MODEL=$" + "{HOME}\n"
            "RBCC_CHAT_DAILY_LIMIT=120\nRBCC_DB=wrong.sqlite\nRBCC_TLS_KEY=invalid\n"
            "RBCC_LAN=0\nRBCC_LAN_INVITE=fixed-secret\nRBCC_TICKET_DAILY_LIMIT=1000\n"
            "RBCC_CAMPUS_CODE=fixed-secret\nRBCC_STAFF_KEY=staff-secret\n"
            "AMAP_WEB_SERVICE_KEY=map-secret\nRBCC_LLM_URL=https://example.invalid\n"
        )
        self.configure(config)
        code, output, _ = self.launch()
        self.assertEqual(code, 0)
        self.assertIn("DeepSeek  全站每天最多调用 120 次", output)
        self.password.assert_not_called()
        self.assertEqual(os.environ["DEEPSEEK_API_KEY"], "demo-secret")
        self.assertEqual(os.environ["OPENAI_CHAT_MODEL"], "$" + "{HOME}")
        self.assertEqual(os.environ["RBCC_CHAT_DAILY_LIMIT"], "120")
        self.assertEqual(os.environ["RBCC_TICKET_DAILY_LIMIT"], "0")
        self.assertEqual(os.environ["RBCC_LAN"], "1")
        self.assertNotEqual("fixed-secret", os.environ["RBCC_LAN_INVITE"])
        self.assertNotEqual("fixed-secret", os.environ["RBCC_CAMPUS_CODE"])
        self.assertEqual(os.environ["RBCC_OFFLINE"], "0")
        for name in ("RBCC_STAFF_KEY", "AMAP_WEB_SERVICE_KEY", "RBCC_LLM_URL", "OPENAI_API_KEY"):
            self.assertNotIn(name, os.environ)
        self.assertEqual(self.env.read_text(encoding="utf-8"), config)

    def test_hidden_prompt_and_explicit_offline(self):
        self.password.return_value = "temporary-secret"
        self.assertEqual(self.launch()[0], 0)
        self.assertEqual(os.environ["OPENAI_API_KEY"], "temporary-secret")
        self.assertFalse(self.env.exists())
        self.configure("RBCC_OFFLINE=1\nOPENAI_API_KEY=unused-secret\n")
        self.assertEqual(self.launch()[0], 0)
        self.password.assert_called_once()
        self.assertNotIn("OPENAI_API_KEY", os.environ)

    def test_env_read_requires_private_regular_file_owned_by_operator(self):
        self.configure("OPENAI_API_KEY=test-secret\n")
        with patch.object(mac, "dotenv_values") as dotenv:
            self.env.chmod(0o644)
            self.assertIn("chmod 600 .env", self.launch()[1])
            self.env.chmod(0o600)
            with patch.object(os, "geteuid", return_value=os.geteuid() + 1):
                self.assertIn("chmod 600 .env", self.launch()[1])
            self.env.rename(self.home / "real.env")
            self.env.symlink_to(self.home / "real.env")
            self.assertIn("chmod 600 .env", self.launch()[1])
            dotenv.assert_not_called()
        self.serve.assert_not_called()

    def test_domain_mode_uses_local_dns_approved_chain_and_old_https_database(self):
        cert, key = self.pair()
        before = key.read_bytes(), cert.read_bytes()
        os.environ["YUNTU_LAUNCH_DIR"] = str(self.home)
        self.configure("OPENAI_API_KEY=test-secret\nRBCC_TICKET_DAILY_LIMIT=15\n")
        args = ("--domain", "Yuntu.Example.edu", "--cert", cert.name, "--key", key.name)
        url = "https://yuntu.example.edu:8443"

        def verify(*command):
            if command[0] == "/usr/bin/security":
                self.assertEqual(command[:9], (
                    "/usr/bin/security", "verify-cert", "-L", "-R", "offline",
                    "-p", "ssl", "-n", "yuntu.example.edu",
                ))
                self.assertNotIn("-r", command)
                self.assertEqual(command.count("-c"), 2)
                for i, expected in enumerate(x509.load_pem_x509_certificates(before[1])):
                    self.assertEqual(Path(command[10 + 2 * i]).read_bytes(),
                                     expected.public_bytes(serialization.Encoding.DER))

        self.run_cmd.side_effect = verify
        code, output, qr = self.launch(*args, "--phone", "10.4.163.8")
        self.assertEqual(code, 0, output)
        self.assertIn("在线问答  OpenAI  全站每天最多调用 300 次", output)
        self.assertIn("机票识别  OpenAI  全站每天最多调用 15 次", output)
        self.assertNotIn("隔空投送", output)
        qr.add_data.assert_called_once_with(url)
        invitation = self.store / "Yuntu-Install.html"
        self.invite.write_invite.assert_called_once_with(invitation, url, lan=False)
        self.run_cmd.assert_called_with("/usr/bin/open", str(invitation))
        self.assertEqual(self.run_cmd.call_count, 2)
        self.dns.assert_called_once_with("yuntu.example.edu", 8443, type=mac.socket.SOCK_STREAM)
        self.assertEqual(os.environ["RBCC_CAMPUS_ORIGIN"], url)
        self.assertEqual(os.environ["RBCC_CAMPUS_NETWORKS"], "10.4.163.8/32")
        self.assertEqual(os.environ["RBCC_DB"], str(self.store / "pilot.sqlite"))
        self.assertNotIn("RBCC_LAN", os.environ)
        self.assertNotIn("RBCC_LAN_INVITE", os.environ)
        self.probe.bind.assert_any_call(("10.4.161.18", 8443))
        self.serve.assert_called_once_with(
            "backend.main:app", host="10.4.161.18", port=8443,
            ssl_certfile=str(cert), ssl_keyfile=str(key), access_log=False,
            proxy_headers=False, server_header=False, workers=1,
        )
        self.assertFalse((self.store / "Share").exists())
        self.assertFalse((self.store / "TLS").exists())
        self.assertEqual((key.read_bytes(), cert.read_bytes()), before)
        access = os.environ["RBCC_CAMPUS_CODE"]
        self.assertIn(access, output)
        self.assertEqual(self.launch(*args)[0], 0)
        self.assertNotEqual(access, os.environ["RBCC_CAMPUS_CODE"])

    def test_domain_flags_dns_and_authority_fail_closed_without_fallback(self):
        cert, key = self.pair()
        files = ("--cert", str(cert), "--key", str(key))
        args = ("--domain", "yuntu.example.edu", *files)
        for invalid in (args[:2], args[:-2], files):
            self.assertEqual(self.launch(*invalid)[0], 1)
        for invalid in ("https://example.edu", "example.edu:8443", "example.edu/x", "1.2.3.4", "a..edu"):
            self.assertEqual(self.launch("--domain", invalid, *files)[0], 1)
        self.dns.assert_not_called()
        self.dns.side_effect = mac.socket.gaierror()
        self.assertEqual(self.launch(*args)[0], 1)
        self.dns.side_effect = None
        self.dns.return_value.append((2, 1, 6, "", ("10.23.0.3", 8443)))
        self.assertEqual(self.launch(*args)[0], 1)
        self.run_cmd.assert_not_called()
        self.dns.return_value.pop()
        key.chmod(0o644)
        self.assertIn("600", self.launch(*args)[1])
        key.chmod(0o600)
        self.run_cmd.side_effect = subprocess.CalledProcessError(1, ["security", "secret"])
        self.assertIn("信任链", self.launch(*args)[1])
        self.serve.assert_not_called()
        self.invite.write_invite.assert_not_called()
        self.assertFalse(self.store.exists())

    def test_domain_real_tls_rejects_wrong_host_expired_cert_and_wrong_key(self):
        cert, key = self.pair("another.example.edu")
        args = ("--domain", "yuntu.example.edu", "--cert", str(cert), "--key", str(key))
        self.assertEqual(self.launch(*args)[0], 1)
        saved_key = key.read_bytes()
        self.pair(expires=-1)
        self.assertEqual(self.launch(*args)[0], 1)
        self.pair()
        key.write_bytes(saved_key)
        self.assertEqual(self.launch(*args)[0], 1)
        self.serve.assert_not_called()
        self.invite.write_invite.assert_not_called()

    def test_optional_guide_and_qr_failure_do_not_block_terminal_access(self):
        self.invite.write_invite.side_effect = RuntimeError("secret")
        code, output, _ = self.launch(missing_qr=True)
        self.assertEqual(code, 0)
        self.assertIn(f"http://10.4.161.18:8771/{os.environ['RBCC_LAN_INVITE']}", output)
        self.assertIn("手动输入网址", output)
        self.assertNotIn(os.environ["RBCC_CAMPUS_CODE"], output)
        self.serve.assert_called_once()
        self.invite.write_invite.side_effect = None
        self.run_cmd.side_effect = OSError("secret")
        self.assertEqual(self.launch()[0], 0)
        self.assertEqual(self.serve.call_count, 2)

    def test_mixed_providers_and_disabled_chat_follow_backend_config(self):
        settings = "OPENAI_API_KEY=secret-one\nDEEPSEEK_API_KEY=secret-two\nRBCC_CHAT_DAILY_LIMIT=12\n"
        self.configure(settings)
        code, output, _ = self.launch()
        self.assertEqual(code, 0)
        self.assertIn("在线问答  DeepSeek  全站每天最多调用 12 次", output)
        self.assertNotIn("机票识别  OpenAI", output)
        self.configure(settings + "RBCC_AGENT_ENABLED=0\n")
        code, output, _ = self.launch()
        self.assertEqual(code, 0)
        self.assertNotIn("在线问答", output)
        self.assertNotIn("机票识别  OpenAI", output)

    def test_symlink_and_insecure_permissions_do_not_reveal_files(self):
        self.store.mkdir(parents=True, mode=0o700)
        (self.store / "lan.sqlite").symlink_to(self.home / "private.db")
        self.assertEqual(self.launch()[0], 1)
        (self.store / "lan.sqlite").unlink()
        self.store.chmod(0o755)
        self.assertEqual(self.launch()[0], 1)
        self.run_cmd.assert_not_called()
        self.serve.assert_not_called()
