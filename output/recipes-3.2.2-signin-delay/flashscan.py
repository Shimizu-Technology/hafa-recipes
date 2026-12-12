"""Find "Preparing" frames in a sign-in recording without looking at it.

The Library and the sign-in form both carry a title across the top of the screen; "Preparing your recipe library"
is a centred card under a blank top. The Save Password sheet only dims the top, so its text still shows. A blank top
band after the Library first appears is the gate closing.

usage: python3 -I flashscan.py <video.mp4> <tap offset in the video, s> [threshold]
Prints only per-interval classifications and times after the tap.
"""
import subprocess, sys, statistics

video, tap = sys.argv[1], float(sys.argv[2])
threshold = float(sys.argv[3]) if len(sys.argv) > 3 else 6.0
W, H, FPS = 40, 87, 20
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', video, '-vf', f'fps={FPS},scale={W}:{H},format=gray',
                      '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
frames = [raw[i:i + W * H] for i in range(0, len(raw) - W * H + 1, W * H)]
top, bottom = int(H * 0.08), int(H * 0.16)
def spread(frame):
    band = [frame[y * W + x] for y in range(top, bottom) for x in range(2, W - 2)]
    return statistics.pstdev(band)
values = [spread(frame) for frame in frames]
labels = ['text' if value >= threshold else 'blank' for value in values]
runs, start = [], 0
for i in range(1, len(labels) + 1):
    if i == len(labels) or labels[i] != labels[start]:
        runs.append((labels[start], start / FPS - tap, i / FPS - tap, min(values[start:i]), max(values[start:i])))
        start = i
for label, a, b, low, high in runs:
    print(f'{label:5} {a:6.2f}s → {b:6.2f}s  ({b - a:4.2f} s)  spread {low:5.1f}–{high:5.1f}')
