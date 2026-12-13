#!/usr/bin/env python3
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except OSError:
        pass

def main():
    shell = os.environ.get("SHELL") or "/bin/zsh"
    env = os.environ.copy()
    env.setdefault("TERM", "xterm-256color")
    env.setdefault("COLORTERM", "truecolor")

    pid, master_fd = pty.fork()
    if pid == 0:
        os.execvpe(shell, [shell, "-l"], env)
        sys.exit(1)

    set_winsize(master_fd, 24, 80)
    stdin_fd = sys.stdin.buffer.fileno()
    stdout_fd = sys.stdout.buffer.fileno()
    buf = b""

    try:
        while True:
            rlist, _, _ = select.select([master_fd, stdin_fd], [], [])
            if master_fd in rlist:
                try:
                    data = os.read(master_fd, 4096)
                except OSError:
                    break
                if not data:
                    break
                os.write(stdout_fd, data)

            if stdin_fd in rlist:
                chunk = os.read(stdin_fd, 4096)
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    if not line:
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                        if msg.get("t") == "d":
                            os.write(master_fd, msg["d"].encode("utf-8"))
                        elif msg.get("t") == "r":
                            set_winsize(master_fd, int(msg["r"]), int(msg["c"]))
                    except Exception:
                        pass
    finally:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass

if __name__ == "__main__":
    main()
