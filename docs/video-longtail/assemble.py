"""Assemble the Long Tail demo video.

Inputs : scenes.json (voice text), out/audio/<id>.wav (+durations.json), out/footage/<id>.mp4 (phone screen takes)
Output : out/merged.mp4 (video + narration), out/final.mp4 (captions burned in), out/timings.json
Captions are the full narration, phrase by phrase, with the spoken word highlighted. ffmpeg here has no
libass/drawtext, so each caption state is a transparent PNG laid over the merged video at the word times.
Word times come from faster-whisper run on the exact (silence-trimmed) narration audio.
Colours come from brand/tokens.css; nothing else is hardcoded.
"""
import difflib, json, os, re, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
OUT = os.path.join(HERE, "out")
FOOT, AUDIO, WORK = (os.path.join(OUT, d) for d in ("footage", "audio", "work"))
os.makedirs(WORK, exist_ok=True)
CFG = json.load(open(os.path.join(HERE, "video.json")))
W, H, FPS, PAD = CFG["canvas"]["w"], CFG["canvas"]["h"], CFG["canvas"]["fps"], CFG["scenePadSeconds"]
scenes = json.load(open(os.path.join(HERE, "scenes.json")))["scenes"]


def tokens():
    css = open(os.path.join(ROOT, "brand", "tokens.css")).read()
    return {k: v for k, v in re.findall(r"--([a-z]+):\s*(#[0-9a-fA-F]{6})", css)}


T = tokens()
run = lambda *a: subprocess.run(a, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
dur = lambda p: float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]))
font = lambda name, px: ImageFont.truetype(CFG["fonts"][name], px)
norm = lambda w: re.sub(r"[^a-z0-9]", "", w.lower())


def word_times(sid, text):
    cache = os.path.join(WORK, f"{sid}.words.json")
    wav = os.path.join(AUDIO, f"{sid}.wav")
    if os.path.exists(cache) and os.path.getmtime(cache) > os.path.getmtime(wav):
        return json.load(open(cache))
    from faster_whisper import WhisperModel
    segs, _ = WhisperModel(CFG["whisperModel"], compute_type="int8").transcribe(wav, language="en", word_timestamps=True)
    heard = [(norm(w.word), w.start, w.end) for s in segs for w in s.words]
    words = text.split()
    exp = [norm(w) for w in words]
    sm = difflib.SequenceMatcher(None, exp, [h[0] for h in heard], autojunk=False)
    start = [None] * len(words)
    end = [None] * len(words)
    for a, b, n in sm.get_matching_blocks():
        for k in range(n):
            start[a + k], end[a + k] = heard[b + k][1], heard[b + k][2]
    total = dur(wav)
    for i in range(len(words)):  # interpolate any unmatched word between its neighbours
        if start[i] is None:
            j = i
            while j < len(words) and start[j] is None:
                j += 1
            lo = end[i - 1] if i else 0.0
            hi = start[j] if j < len(words) else total
            gap = [k for k in range(i, j)]
            for n, k in enumerate(gap):
                start[k] = lo + (hi - lo) * n / len(gap)
                end[k] = lo + (hi - lo) * (n + 1) / len(gap)
    out = [{"w": w, "s": s, "e": e} for w, s, e in zip(words, start, end)]
    json.dump(out, open(cache, "w"))
    return out


def phrases(words):
    out, cur = [], []
    for w in words:
        cur.append(w)
        if len(cur) >= CFG["captions"]["maxWords"] or (len(cur) >= CFG["captions"]["minWords"] and re.search(r"[.,;:?!]$", w["w"])):
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return out


def caption_png(ph, active, path):
    c = CFG["captions"]
    f = font("sans", c["px"])
    d0 = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    lines, line = [], []
    for w in ph:
        trial = sum(d0.textlength(x["w"], font=f) for x in line + [w]) + c["wordGap"] * len(line)
        if line and trial > c["boxW"] - 2 * c["padX"]:
            lines.append(line)
            line = []
        line.append(w)
    lines.append(line)
    lh = int(c["px"] * 1.35)
    img = Image.new("RGBA", (c["boxW"], lh * len(lines) + 2 * c["padY"]), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, img.width - 1, img.height - 1], radius=c["radius"], fill=T["panel"] + "F2")
    y = c["padY"]
    for ln in lines:
        gap = c["wordGap"]
        x = (img.width - (sum(d0.textlength(w["w"], font=f) for w in ln) + gap * (len(ln) - 1))) / 2
        for w in ln:
            tw = d0.textlength(w["w"], font=f)
            if w is active:
                d.rounded_rectangle([x - 10, y + 4, x + tw + 10, y + lh - 6], radius=14, fill=T["accent"])
            d.text((x, y + 2), w["w"], font=f, fill=T["panel"] if w is active else T["ink"])
            x += tw + gap
        y += lh
    img.save(path)


def left_card(sid, path):
    """Full-frame ground with the logo + headline on the left (scenes without phone footage)."""
    img = Image.new("RGB", (W, H), T["ground"])
    d = ImageDraw.Draw(img)
    c = CFG["cards"][sid]
    logo = Image.open(os.path.join(ROOT, CFG["logo"])).convert("RGBA")
    logo.thumbnail((120, 120))
    img.paste(logo, (140, 330), logo)
    d.text((140, 480), c["title"], font=font("sans", 120), fill=T["ink"])
    d.multiline_text((140, 640), c["sub"], font=font("sans", 44), fill=T["ink"], spacing=12)
    d.text((140, 820), c.get("mono", ""), font=font("mono", 28), fill=T["accent"])
    img.save(path)


def base_frame(path):
    img = Image.new("RGB", (W, H), T["ground"])
    d = ImageDraw.Draw(img)
    d.text((W - 80, 52), CFG["watermark"], font=font("mono", 26), fill=T["ink"], anchor="ra")
    d.text((W - 80, H - 60), CFG["attribution"], font=font("mono", 26), fill=T["ink"], anchor="ra")
    img.save(path)


def build_clip(sid, length, path):
    """Cut the listed takes, join them, and stretch the result to the narration length."""
    segs = CFG["clips"][sid]
    ph = CFG["phone"]
    args, parts = [], []
    for i, sg in enumerate(segs):
        args += ["-i", os.path.join(FOOT, sg["src"] + ".mp4")]
        parts.append(f"[{i}:v]trim=start={sg['ss']}:end={sg['to']},setpts=PTS-STARTPTS,fps={FPS},scale={ph['w']}:{ph['h']}[s{i}]")
    total = sum(sg["to"] - sg["ss"] for sg in segs)
    join = "".join(f"[s{i}]" for i in range(len(segs))) + f"concat=n={len(segs)}:v=1[c];[c]setpts=PTS*{length / total:.6f}[v]"
    run("ffmpeg", "-y", *args, "-filter_complex", ";".join(parts + [join]), "-map", "[v]", "-t", str(length), "-r", str(FPS), "-an", path)


def scene_video(sid, length, path):
    ph = CFG["phone"]
    base = os.path.join(WORK, "base.png")
    base_frame(base)
    if sid in CFG.get("clips", {}):
        clip = os.path.join(WORK, f"{sid}.clip.mp4")
        build_clip(sid, length, clip)
        vf = f"[0:v][1:v]overlay={ph['x']}:{ph['y']},format=yuv420p[v]"
        run("ffmpeg", "-y", "-loop", "1", "-framerate", str(FPS), "-i", base, "-i", clip, "-filter_complex", vf,
            "-map", "[v]", "-t", str(length), "-r", str(FPS), "-an", path)
    elif sid in CFG["cards"]:
        card = os.path.join(WORK, f"{sid}.card.png")
        left_card(sid, card)
        run("ffmpeg", "-y", "-loop", "1", "-framerate", str(FPS), "-i", card, "-t", str(length), "-vf", "format=yuv420p", "-r", str(FPS), "-an", path)
    else:
        sys.exit(f"no clips or card for scene {sid}")


def main():
    segs, t0, timeline = [], 0.0, []
    for s in scenes:
        wav = os.path.join(AUDIO, f"{s['id']}.wav")
        length = dur(wav) + PAD
        v = os.path.join(WORK, f"{s['id']}.v.mp4")
        scene_video(s["id"], length, v)
        seg = os.path.join(WORK, f"{s['id']}.mp4")
        run("ffmpeg", "-y", "-i", v, "-i", wav, "-af", f"apad=whole_dur={length}", "-t", str(length), "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", seg)
        segs.append(seg)
        words = word_times(s["id"], s["voice"])
        timeline.append({"id": s["id"], "start": t0, "length": length, "words": [{**w, "s": w["s"] + t0, "e": w["e"] + t0} for w in words]})
        t0 += length
    lst = os.path.join(WORK, "scenes.txt")
    open(lst, "w").write("".join(f"file '{p}'\n" for p in segs))
    merged = os.path.join(OUT, "merged.mp4")
    run("ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", merged)
    json.dump({"total": t0, "scenes": timeline}, open(os.path.join(OUT, "timings.json"), "w"), indent=1)
    # caption layer
    c = CFG["captions"]
    cl, clines, cursor = os.path.join(WORK, "caps"), [], 0.0
    os.makedirs(cl, exist_ok=True)
    allw = [w for sc in timeline for w in sc["words"]]
    blank = os.path.join(cl, "blank.png")
    Image.new("RGBA", (c["boxW"], 8), (0, 0, 0, 0)).save(blank)
    states, i = [], 0
    for sc in timeline:
        for ph in phrases(sc["words"]):
            for wi, w in enumerate(ph):
                p = os.path.join(cl, f"c{i:04d}.png")
                caption_png(ph, w, p)
                end = ph[wi + 1]["s"] if wi + 1 < len(ph) else min(w["e"] + 0.25, sc["start"] + sc["length"])
                states.append([p, w["s"], end])
                i += 1
    # make the schedule strictly monotonic: no state starts before the previous one ended
    for k in range(len(states) - 1):
        states[k][2] = min(states[k][2], states[k + 1][1])
    clines, cursor = [], 0.0
    for p, st, en in states:
        st = max(st, cursor)
        en = max(en, st + 0.04)
        if st > cursor:
            clines.append((blank, st - cursor))
        clines.append((p, en - st))
        cursor = en
    clines.append((blank, max(0.1, t0 - cursor)))
    cat = os.path.join(WORK, "caps.txt")
    open(cat, "w").write("".join(f"file '{p}'\nduration {d:.4f}\n" for p, d in clines) + f"file '{clines[-1][0]}'\n")
    layer = os.path.join(WORK, "caps.mov")
    run("ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", cat, "-vf", f"fps={FPS},format=argb", "-c:v", "qtrle", layer)
    final = os.path.join(OUT, "final.mp4")
    run("ffmpeg", "-y", "-i", merged, "-i", layer, "-filter_complex", f"[0:v][1:v]overlay={c['x']}:{c['y']}:eof_action=pass,format=yuv420p[v]",
        "-map", "[v]", "-map", "0:a", "-c:v", "libx264", "-crf", "18", "-preset", "medium", "-c:a", "copy", "-movflags", "+faststart", final)
    print(f"final {t0:.1f}s -> {final}")


main()
