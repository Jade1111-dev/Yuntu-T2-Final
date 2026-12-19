import { useEffect, useRef, useState } from "react";
import { Download, EllipsisVertical, Share, X } from "lucide-react";
import "./install.css";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function InstallSteps() {
  const ua = navigator.userAgent;
  const ios =
    /iPhone|iPad|iPod/.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios)
    return (
      <ol>
        <li>
          在 Safari 中打开此页，点按 <Share aria-hidden /> <b>分享</b>。
        </li>
        <li>
          选择<b>添加到主屏幕</b>。若出现「作为网页 App 打开」，保持开启，再点按
          <b>添加</b>。
        </li>
      </ol>
    );
  if (/Android/.test(ua))
    return (
      <ol>
        <li>
          在 Chrome 中打开此页，点按右上角的
          <EllipsisVertical aria-hidden />
          <b>菜单</b>。
        </li>
        <li>
          选择<b>添加到主屏幕</b>或<b>安装应用</b>，按提示确认。
        </li>
      </ol>
    );
  return (
    <ol>
      <li>
        在 Chrome 或 Edge 中打开此页，点击地址栏的<b>安装</b>图标并确认。
      </li>
      <li>
        在 Mac 上也可使用 Safari，选择<b>文件</b>中的<b>添加到程序坞</b>。
      </li>
    </ol>
  );
}

// Keep listening while the traveler moves between tabs. Chromium offers a
// single-use prompt, which must be invoked directly by a user gesture.
export function InstallApp({ visible }: { visible: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [installed, setInstalled] = useState(
    () =>
      window.matchMedia("(display-mode: standalone)").matches ||
      !!(navigator as Navigator & { standalone?: boolean }).standalone,
  );
  const [prompt, setPrompt] = useState<InstallPrompt>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const offer = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
      setNotice("");
    };
    const finish = () => {
      dialog.current?.close();
      setPrompt(undefined);
      setInstalled(true);
    };
    window.addEventListener("beforeinstallprompt", offer);
    window.addEventListener("appinstalled", finish);
    return () => {
      window.removeEventListener("beforeinstallprompt", offer);
      window.removeEventListener("appinstalled", finish);
    };
  }, []);

  async function install() {
    if (!prompt || pending) return;
    setPending(true);
    try {
      await prompt.prompt();
      const { outcome } = await prompt.userChoice;
      setNotice(
        outcome === "accepted"
          ? "已提交安装请求，请按系统提示完成安装。"
          : "已取消安装。你也可以稍后手动添加。",
      );
    } catch {
      setNotice("未能打开系统安装窗口，请手动添加。");
    } finally {
      setPrompt(undefined);
      setPending(false);
    }
  }

  if (!visible || installed) return null;
  return (
    <>
      <button
        className="install-link"
        aria-haspopup="dialog"
        type="button"
        onClick={() => dialog.current?.showModal()}
      >
        <Download aria-hidden /> 安装云途
      </button>
      <dialog
        ref={dialog}
        className="install-dialog"
        aria-labelledby="install-title"
        onClose={() => setNotice("")}
      >
        <header>
          <img src="/app/icon-192.png" alt="" width="48" height="48" />
          <div>
            <h2 id="install-title">安装云途</h2>
            <span>Yuntu 云途 · 广州白云 T2</span>
          </div>
          <button
            type="button"
            className="t2-quiet"
            aria-label="关闭安装说明"
            onClick={() => dialog.current?.close()}
          >
            <X aria-hidden />
          </button>
        </header>
        <p role="status">{notice}</p>
        {prompt ? (
          <button
            className="primary"
            type="button"
            onClick={install}
            disabled={pending}
          >
            <Download aria-hidden />
            {pending ? "等待系统确认…" : "立即安装"}
          </button>
        ) : window.isSecureContext ? (
          <InstallSteps />
        ) : (
          <p>请在浏览器中使用云途的 HTTPS 安全地址打开此页后再安装。</p>
        )}
        <small>云途需要联网使用。离线时不会显示你的行程。</small>
      </dialog>
    </>
  );
}
