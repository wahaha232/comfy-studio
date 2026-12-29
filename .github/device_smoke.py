"""在模擬器安裝正式簽章的 APK，確認能啟動並透過原生 HTTP 讀寫真實 ComfyUI。

App 預設主機是 192.168.1.100:8188，workflow 把這個 IP 掛在 runner 上，
由這裡的代理轉給 127.0.0.1:8188 的 ComfyUI，並記錄每個請求的回應碼。
"""
import glob
import re
import socket
import subprocess
import sys
import threading
import time

seen = {}  # "POST /free" -> 回應碼


def relay(client):
    upstream = socket.create_connection(("127.0.0.1", 8188))
    waiting = []

    def pump(src, dst, pattern, record):
        try:
            while data := src.recv(65536):
                if m := re.match(pattern, data):
                    record(m.group(1).decode())
                dst.sendall(data)
        except OSError:
            pass
        finally:
            for s in (src, dst):
                try:
                    s.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass

    def answered(status):
        if waiting:
            seen[waiting.pop(0)] = status

    threading.Thread(target=pump, args=(client, upstream, rb"((?:GET|POST) /\w*)", waiting.append), daemon=True).start()
    pump(upstream, client, rb"HTTP/1\.1 (\d+)", answered)


def serve():
    listener = socket.create_server(("192.168.1.100", 8188))
    while True:
        threading.Thread(target=relay, args=(listener.accept()[0],), daemon=True).start()


def adb(*args):
    return subprocess.run(["adb", *args], capture_output=True, timeout=60).stdout.decode("utf-8", "replace")


def screen():
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml")
    return adb("shell", "cat", "/sdcard/ui.xml")


def expect(request, status):
    end = time.time() + 20
    while seen.get(request) != status:
        if time.time() > end:
            fail(f"{request} 回應 {seen.get(request)}，應為 {status}；全部：{seen}")
        time.sleep(0.5)
    print("OK", request, status, flush=True)


def fail(message):
    with open("smoke.png", "wb") as f:
        f.write(subprocess.run(["adb", "exec-out", "screencap", "-p"], capture_output=True, timeout=60).stdout)
    print(screen()[-6000:])
    print(adb("logcat", "-d", "-t", "300"))
    sys.exit(f"::error::{message}")


def wait_for(text, seconds=60, scroll=False):
    w, h = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    end = time.time() + seconds
    while time.time() < end:
        for node in re.findall(r"<node [^>]*>", screen()):
            label = " ".join(re.findall(r' (?:text|content-desc)="([^"]*)"', node))
            x1, y1, x2, y2 = map(int, re.search(r'bounds="\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]"', node).groups())
            # 捲動內容要避開底部導覽列，否則會點到導覽按鈕
            visible = y1 > h * 0.1 and y2 < h * 0.84 if scroll else y2 <= h
            if text in label and x2 > x1 and y2 > y1 and visible:
                print("OK", text, flush=True)
                return (x1 + x2) // 2, (y1 + y2) // 2
        if scroll:
            adb("shell", "input", "swipe", *(str(int(v)) for v in (w * 0.95, h * 0.7, w * 0.95, h * 0.4, 500)))
    fail(f"畫面上找不到：{text}")


def tap(point):
    adb("shell", "input", "tap", str(point[0]), str(point[1]))


threading.Thread(target=serve, daemon=True).start()
apk = glob.glob("dist/*.apk")[0]
print(adb("install", "-r", apk))
adb("shell", "pm", "grant", "com.comfystudio.app", "android.permission.POST_NOTIFICATIONS")
adb("shell", "am", "start", "-W", "-n", "com.comfystudio.app/.MainActivity")
wait_for("文生圖", 90)
tap(wait_for("主機設定"))
wait_for("ComfyUI 版本", 120, scroll=True)  # 原生 GET /system_stats 成功才會出現
tap(wait_for("一鍵釋放 VRAM", scroll=True))
expect("POST /free", "200")
expect("GET /object_info", "200")
expect("GET /ws", "101")
if not adb("shell", "pidof", "com.comfystudio.app").strip():
    fail("App 已當掉")
