"""Write the Mac-only handout. The only runtime data in it is the launch URL."""

import html
import os
import re
import secrets
import stat
from contextlib import ExitStack
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from string import Template

from .providers import provider

_PRIVATE = tuple(IPv4Network(net) for net in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def _check_url(url: str, lan: bool, relay: bool = False) -> None:
    if relay:
        origin, _, token = url.rpartition("/")
        if not lan or not provider(origin) or not re.fullmatch(r"[0-9a-f]{32}", token):
            raise ValueError("请使用本次生成的跨网分享网址。")
        return
    if lan:
        match = re.fullmatch(r"http://([0-9.]{7,15}):8771/[a-z0-9]{8}", url)
        if match:
            try:
                address = IPv4Address(match[1])
            except ValueError:
                pass
            else:
                if any(address in network for network in _PRIVATE):
                    return
        raise ValueError("请使用云途生成的局域网演示网址。")

    match = re.fullmatch(r"https://([a-zA-Z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?", url)
    labels = match[1].split(".") if match else []
    if (
        not match
        or int(match[2] or 443) > 65535
        or len(labels) < 2
        or labels[-1].isdigit()
        or not all(
            re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label)
            for label in labels
        )
    ):
        raise ValueError("请使用不含路径和口令的 HTTPS 域名地址。")


def _qr_svg(url: str) -> str:
    try:
        import qrcode
        from qrcode.image.svg import SvgPathFillImage
    except ImportError:
        raise RuntimeError("请先安装云途 Mac 版二维码组件。") from None
    image = qrcode.make(url, image_factory=SvgPathFillImage, border=4)
    return image.to_string(encoding="unicode")


def _page(url: str, lan: bool, relay: bool = False) -> str:
    source = Path(__file__).with_name("invite.html")
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, encoding="utf-8") as file:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise PermissionError("扫码页模板应为普通文件。")
        template = Template(file.read())
    if relay:
        return template.substitute(
            badge="临时公网分享",
            network="手机用 Wi-Fi 或流量都可以",
            note="也可以复制下方完整网址，发给参与演示的同学。",
            warning="持有链接的人都能访问并消耗 AI 额度。请勿公开转发。",
            first_title="分享期间",
            first_text="保持 Mac 唤醒、终端打开。按 Ctrl+C 结束分享。",
            second_title="仅供演示",
            second_text=f"通过 {provider(url.rsplit('/', 1)[0])} 转发。请使用虚构资料。",
            qr=_qr_svg(url),
            url=html.escape(url, quote=True),
        )
    return template.substitute(
        network="手机和 Mac 请连接同一校园网",
        badge="局域网演示" if lan else "校园试用",
        note="也可在手机浏览器输入完整网址，含末尾 8 位。"
        if lan else "请核对网址，并向 Mac 主人单独索取本次访客口令。",
        warning="HTTP 传输未加密，请勿填写真实个人信息。"
        if lan else "若浏览器提示连接不安全，请停止访问。",
        first_title="分享期间" if lan else "iPhone",
        first_text="保持 Mac 唤醒、终端打开。在终端按 Ctrl+C 结束分享。" if lan else "Safari 分享 → 添加到主屏幕",
        second_title="连不上？" if lan else "安卓",
        second_text="若校园网隔离设备，即使连上同一 Wi-Fi 也可能无法访问。" if lan else "Chrome 菜单 → 安装云途",
        qr=_qr_svg(url),
        url=html.escape(url, quote=True),
    )


def write_invite(path: Path, url: str, *, lan: bool, relay: bool = False) -> None:
    """Publish a fresh, owner-only local HTML page in an existing private directory."""
    _check_url(url, lan, relay)
    if path.suffix.lower() != ".html" or ".." in path.parts:
        raise ValueError("请将本机扫码页保存为 HTML 文件。")
    # Pin the directory through the entire write and rename. No component
    # may redirect the file into an unrelated folder through a symlink.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as stack:
        directory = os.open(path.anchor or ".", flags)
        stack.callback(os.close, directory)
        for part in path.parent.parts[1 if path.anchor else 0:]:
            directory = os.open(part, flags, dir_fd=directory)
            stack.callback(os.close, directory)
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise PermissionError("请使用当前用户独占写权限的扫码页目录。")
        try:
            info = os.stat(path.name, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid():
                raise PermissionError("扫码页只能替换当前用户拥有的普通文件。")
        page = _page(url, lan, relay)
        temp = f".yuntu-{secrets.token_hex(16)}.tmp"
        fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as output:
                os.fchmod(fd, 0o600)
                output.write(page)
            os.replace(temp, path.name, src_dir_fd=directory, dst_dir_fd=directory)
        except BaseException:
            os.unlink(temp, dir_fd=directory)
            raise
