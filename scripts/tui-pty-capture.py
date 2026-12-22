#!/usr/bin/env python3
"""Chạy node script trong PTY thật, ghi output ra file. python3 pty-capture.py <script> <out> [cols] [rows] [secs]"""
import os, pty, select, sys, time, fcntl, termios, struct

script, outfile = sys.argv[1], sys.argv[2]
cols = int(sys.argv[3]) if len(sys.argv) > 3 else 80
rows = int(sys.argv[4]) if len(sys.argv) > 4 else 24
secs = float(sys.argv[5]) if len(sys.argv) > 5 else 12

pid, fd = pty.fork()
if pid == 0:
    os.environ['COLUMNS'] = str(cols); os.environ['LINES'] = str(rows); os.environ['TERM'] = 'xterm-256color'
    os.execvp('node', ['node', script])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))

buf = b''
deadline = time.time() + secs
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.3)
    if r:
        try: data = os.read(fd, 65536)
        except OSError: break
        if not data: break
        buf += data
    elif b'MARK:exit' in buf:
        break
open(outfile, 'wb').write(buf)
print(f'captured {len(buf)} bytes')
try: os.close(fd)
except OSError: pass
try: os.waitpid(pid, 0)
except ChildProcessError: pass
