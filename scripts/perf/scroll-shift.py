#!/usr/bin/env python3
"""Per-frame vertical content shift of a scrolling-grid screencast (BAD-636).

Reproduces the method used on the owner's recording: for each pair of
consecutive frames, find the vertical shift that best aligns a strip of the
grid, then summarise each scroll segment (frames with new content, median/max
step, whole-row jumps).

    python3 scroll-shift.py rec.mkv --scale 2 --x0 0.12 --x1 0.94 --y0 0.06 --y1 0.98

`--scale` converts the recording's pixels back to window pixels (2 when the
capture was scaled to half size). The crop excludes the sidebar, header and
alphabet rail, which do not scroll. Needs ffmpeg and numpy.
"""
import argparse
import json
import subprocess
import sys

import numpy as np


def frames(path, w, h):
    cmd = ["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "gray", "-"]
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        size = w * h
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                return
            yield np.frombuffer(buf, np.uint8).reshape(h, w).astype(np.int16)


def probe(path):
    out = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0",
                                   "-show_entries", "stream=width,height,avg_frame_rate",
                                   "-of", "json", path])
    s = json.loads(out)["streams"][0]
    num, den = s["avg_frame_rate"].split("/")
    return s["width"], s["height"], float(num) / float(den)


def best_shift(prev, cur, max_shift):
    """Shift d such that cur[y] ~= prev[y + d] (content moved up by d when scrolling down)."""
    h = prev.shape[0]
    best, best_err = 0, None
    for d in range(-max_shift, max_shift + 1):
        if d >= 0:
            a, b = prev[d:], cur[: h - d]
        else:
            a, b = prev[: h + d], cur[-d:]
        if a.shape[0] < h // 3:
            continue
        err = np.abs(a - b).mean()
        if best_err is None or err < best_err:
            best, best_err = d, err
    return best, best_err


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--scale", type=float, default=1.0)
    ap.add_argument("--x0", type=float, default=0.12)
    ap.add_argument("--x1", type=float, default=0.94)
    ap.add_argument("--y0", type=float, default=0.06)
    ap.add_argument("--y1", type=float, default=0.98)
    ap.add_argument("--max-shift", type=int, default=520, help="window px")
    ap.add_argument("--still", type=float, default=0.5, help="mean abs diff below this = repeated frame")
    ap.add_argument("--jump", type=float, default=250, help="window px")
    ap.add_argument("--gap", type=int, default=12, help="still frames that end a segment")
    ap.add_argument("--csv")
    ap.add_argument("--marks", help="file of 'MARK <name> <epoch>' lines; segments run mark to mark")
    ap.add_argument("--t0", type=float, help="epoch of frame 0 (x11grab prints it as 'start')")
    args = ap.parse_args()

    w, h, fps = probe(args.video)
    xs = slice(int(w * args.x0), int(w * args.x1))
    ys = slice(int(h * args.y0), int(h * args.y1))
    max_shift = int(args.max_shift / args.scale)
    rows = []
    prev = None
    for i, f in enumerate(frames(args.video, w, h)):
        crop = f[ys, xs]
        # ~64 sampled columns keep the brute-force shift search cheap while
        # still covering every poster column, title and gap.
        cur = crop[:, :: max(1, crop.shape[1] // 64)]
        if prev is not None:
            diff = np.abs(cur - prev).mean()
            if diff < args.still:
                rows.append((i, 0.0, False))
            else:
                d, _ = best_shift(prev, cur, max_shift)
                rows.append((i, d * args.scale, True))
        prev = cur

    if args.csv:
        with open(args.csv, "w") as out:
            out.write("frame,t_s,shift_px,new_content\n")
            for i, d, new in rows:
                out.write(f"{i},{i / fps:.3f},{d:.0f},{int(new)}\n")

    if args.marks and args.t0:
        marks = []
        for line in open(args.marks):
            parts = line.split()
            if len(parts) == 3 and parts[0] == "MARK":
                marks.append((parts[1], (float(parts[2]) - args.t0) * fps))
        segs = []
        for (name, a), (_, b) in zip(marks, marks[1:]):
            seg = [r for r in rows if a <= r[0] < b]
            # Drop the trailing settle after the last wheel event.
            while seg and not seg[-1][2]:
                seg.pop()
            segs.append((name, seg))
    else:
        segs = [("all", rows)]

    print(f"{args.video}: {w}x{h} @ {fps:g} fps, {len(rows) + 1} frames, scale {args.scale}")
    print("| segment | dir | frames | frames with new content | step median / max (px) | jumps >%d px | reversals |" % args.jump)
    print("|---|---|---|---|---|---|---|")
    for name, seg in segs:
        if len(seg) < 10:
            continue
        moving = [d for _, d, new in seg if new and d != 0]
        if not moving:
            continue
        direction = 1 if np.median(moving) > 0 else -1
        new_frames = sum(1 for _, _, new in seg if new)
        steps = [abs(d) for d in moving]
        jumps = sum(1 for d in moving if abs(d) > args.jump)
        reversals = sum(1 for d in moving if d * direction < 0 and abs(d) > 8)
        t0, t1 = seg[0][0] / fps, seg[-1][0] / fps
        print(f"| {name} {t0:.1f}-{t1:.1f} s | {'down' if direction > 0 else 'up'} | {len(seg)} | "
              f"{100 * new_frames / len(seg):.0f}% | {np.median(steps):.0f} / {max(steps):.0f} | "
              f"{jumps} | {reversals} |")


if __name__ == "__main__":
    sys.exit(main())
