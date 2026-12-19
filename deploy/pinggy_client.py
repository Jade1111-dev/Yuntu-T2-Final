"""Child process for the official SDK. Receives only a reserved loopback port."""

import sys


def main(port):
    import pinggy

    tunnel = pinggy.start_tunnel(
        forwardto=f"127.0.0.1:{port}", type="http", httpsonly=True, reverseproxy=True,
        autoreconnect=False, webdebuggerport=0,
    )
    try:
        for url in tunnel.urls:
            if url.startswith("https://"):
                print("YUNTU_PINGGY " + url.rstrip("/"), flush=True)
                tunnel.wait()
                return
        print("YUNTU_NO_HTTPS", flush=True)
    finally:
        tunnel.stop()


if __name__ == "__main__":
    main(int(sys.argv[1]))
