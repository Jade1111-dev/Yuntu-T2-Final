"""The local Mac handout must contain only the launch URL and static guidance."""

import os
import stat
import sys
import tempfile
import unittest
from importlib.util import find_spec
from pathlib import Path
from unittest.mock import patch

from deploy import invite


class InviteTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.path = self.folder / "Yuntu-Install.html"
        self.origin = "https://yuntu.example.edu:8443"
        self.link = "http://10.4.161.18:8771/q7e4k2m5"

    def test_standalone_instructions_and_owner_only_replacement(self):
        with (
            patch.object(invite, "_qr_svg", return_value="<svg></svg>"),
            patch.dict(os.environ, {"RBCC_CAMPUS_CODE": "private-value", "OPENAI_API_KEY": "private-value"}),
        ):
            invite.write_invite(self.path, self.origin, lan=False)
            first = self.path.stat()
            campus = self.path.read_text(encoding="utf-8")
            self.path.chmod(0o644)
            invite.write_invite(self.path, self.link, lan=True)
            lan = self.path.read_text(encoding="utf-8")
        self.assertNotEqual(first.st_ino, self.path.stat().st_ino)
        self.assertEqual(stat.S_IMODE(first.st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.path.stat().st_mode), 0o600)
        for page, url in [(campus, self.origin), (lan, self.link)]:
            self.assertEqual(page.count(url), 1)
            self.assertIn(f"<code>{url}</code>", page)
            for phrase in [
                "Yuntu 云途", "同一校园网", "扫码", "user-select: all", "⌘ C", "复制",
                "default-src 'none'",
            ]:
                self.assertIn(phrase, page)
            self.assertNotRegex(page, r"(?i)private-value|<script|<iframe|<form|\b(?:src|href)=|BEGIN CERTIFICATE")
            self.assertNotRegex(page, r"\.cer|隔空投送|证书|描述文件")
        for phrase in [
            "Mac 主人", "访客口令", "iPhone", "Safari", "添加到主屏幕",
            "安卓", "Chrome", "安装云途", "停止访问",
        ]:
            self.assertIn(phrase, campus)
        self.assertNotIn(self.origin, lan)
        self.assertNotRegex(lan, r"口令|密码|安装|添加到主屏幕")
        for phrase in [
            "完整网址", "Mac 唤醒", "终端打开", "Ctrl+C", "未加密", "请勿填写真实个人信息",
            "隔离设备", "同一 Wi-Fi", "无法访问",
        ]:
            self.assertIn(phrase, lan)

    @unittest.skipUnless(find_spec("qrcode"), "Mac-only dependency in deploy/requirements-mac.txt")
    def test_real_qr_is_just_the_url_without_pillow(self):
        with patch.dict(sys.modules, {"PIL": None}):
            import qrcode
            from qrcode.image.svg import SvgPathFillImage

            for address, lan in [(self.origin, False), (self.link, True)]:
                with patch.object(qrcode, "make", wraps=qrcode.make) as make:
                    invite.write_invite(self.path, address, lan=lan)
                make.assert_called_once_with(address, image_factory=SvgPathFillImage, border=4)
                expected = qrcode.make(address, image_factory=SvgPathFillImage, border=4)
                self.assertIn(expected.to_string(encoding="unicode"), self.path.read_text(encoding="utf-8"))

    def test_no_login_data_paths_or_markup_in_address(self):
        for address in [
            self.link, "https://10.4.161.18:8443", "https://localhost",
            "http://example.edu", "https://user:private@example.edu",
            self.origin + "/private", self.origin + "?code=private", self.origin + "#private",
            self.origin + '\n"><img src="private">', "https://example.edu\\private",
            "https://bad..host", "https://-host", "https://example.edu:0",
            "https://example.edu:65536", "https://999.0.0.1", "https://[a:b]",
        ]:
            with self.subTest(address=address), self.assertRaises(ValueError) as caught:
                invite.write_invite(self.path, address, lan=False)
            self.assertNotIn("private", str(caught.exception))
        self.assertEqual(list(self.folder.iterdir()), [])

    def test_lan_allows_only_private_ipv4_and_one_short_path(self):
        with patch.object(invite, "_qr_svg", return_value="<svg></svg>"):
            for ip in ["10.4.161.18", "172.16.0.1", "172.31.255.254", "192.168.1.2"]:
                url = f"http://{ip}:8771/a123456z"
                invite.write_invite(self.path, url=url, lan=True)
                self.assertIn(url, self.path.read_text(encoding="utf-8"))
        saved = self.path.read_bytes()
        invalid_hosts = [
            "8.8.8.8", "127.0.0.1", "0.0.0.0", "169.254.5.1", "100.64.0.1", "192.0.2.1",
            "172.15.255.255", "172.32.0.1", "192.169.0.1", "10.256.0.1", "10.01.0.1",
            "[::1]", "localhost", "example.edu", "user@10.0.0.1",
        ]
        invalid = [f"http://{host}:8771/q7e4k2m5" for host in invalid_hosts]
        invalid.extend([
            self.origin, self.link.replace("http:", "https:"), self.link.replace(":8771", ""),
            self.link.replace(":8771", ":8772"), self.link[:-1], self.link + "a",
            self.link.upper(), self.link[:-1] + "A", self.link[:-1] + "_", self.link[:-1] + "é",
            self.link + "/", self.link + "?a=b", self.link + "#abc", self.link + "\n",
            self.link + '"><script>', self.link.replace("/q7", "/../q7"),
        ])
        for url in invalid:
            with self.subTest(url=url), self.assertRaises(ValueError) as caught:
                invite.write_invite(self.path, url, lan=True)
            self.assertNotIn("q7e4k2m5", str(caught.exception))
        self.assertEqual(self.path.read_bytes(), saved)

    def test_reject_links_even_in_an_ancestor_and_nonordinary_targets(self):
        original = self.folder / "private"
        original.write_text("unchanged", encoding="utf-8")
        alias = self.folder / "alias"
        alias.symlink_to(self.folder, target_is_directory=True)
        linked = self.folder / "linked.html"
        linked.symlink_to(original)
        hardlink = self.folder / "hardlink.html"
        hardlink.hardlink_to(original)
        directory = self.folder / "folder.html"
        directory.mkdir()
        shared = self.folder / "shared"
        shared.mkdir()
        shared.chmod(0o777)
        for path in [alias / self.path.name, linked, hardlink, directory, shared / self.path.name]:
            with self.subTest(path=path), self.assertRaises(OSError):
                invite.write_invite(path, self.origin, lan=False)
        self.assertFalse(self.path.exists())
        self.assertTrue(linked.is_symlink())
        self.assertEqual(original.read_text(encoding="utf-8"), "unchanged")
        for path in [original, self.folder / ".." / "unsafe.html"]:
            with self.assertRaises(ValueError):
                invite.write_invite(path, self.origin, lan=False)

    def test_missing_component_or_failed_publish_keeps_previous_file(self):
        self.path.write_text("previous", encoding="utf-8")
        with patch.dict(sys.modules, {"qrcode": None}), self.assertRaises(RuntimeError):
            invite.write_invite(self.path, self.link, lan=True)
        with (
            patch.object(invite, "_qr_svg", return_value="<svg></svg>"),
            patch.object(invite.os, "replace", side_effect=OSError),
            self.assertRaises(OSError),
        ):
            invite.write_invite(self.path, self.link, lan=True)
        self.assertEqual(self.path.read_text(encoding="utf-8"), "previous")
        self.assertEqual(list(self.folder.iterdir()), [self.path])
