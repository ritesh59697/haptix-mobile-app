"""Narrate each scene in scenes.json and write <OUT_DIR>/audio/<scene>.wav plus durations.json,
which record.mjs uses to hold each scene for its narration.

Engine and settings: voice.json ("engine": "kokoro" | "elevenlabs").
- kokoro: Kokoro-82M run locally (needs the .venv from render.sh). "pronunciations" maps words to
  phonemes for the spoken text only.
- elevenlabs: API key only from ELEVENLABS_API_KEY or the file named by ELEVENLABS_ENV_FILE, never
  printed; neighbouring lines are sent as previous_text/next_text context.
Every clip is cached by its exact request, silence-trimmed at both ends and resampled.
"""
import hashlib, json, os, re, subprocess, sys, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.environ.get("OUT_DIR") or sys.exit("Set OUT_DIR (render.sh does this)")
scenes = json.load(open(os.path.join(HERE, "scenes.json")))["scenes"]
cfg = json.load(open(os.path.join(HERE, "voice.json")))
ENGINE = cfg["engine"]
AUDIO = os.path.join(OUT, "audio")
CACHE = os.path.join(OUT, "voice-cache", ENGINE)
os.makedirs(CACHE, exist_ok=True)
os.makedirs(AUDIO, exist_ok=True)
SR = str(cfg["sampleRate"])


def run(*a): subprocess.run(a, check=True)
def dur(p): return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", p]).decode())
def digest(obj): return hashlib.sha256(json.dumps(obj, sort_keys=True).encode()).hexdigest()[:20]


def elevenlabs_key():
    k = os.environ.get("ELEVENLABS_API_KEY")
    f = os.environ.get("ELEVENLABS_ENV_FILE")
    if not k and f and os.path.exists(f):
        for line in open(f):
            if line.strip().startswith("ELEVENLABS_API_KEY="):
                k = line.split("=", 1)[1].strip().strip("'\"")
    if not k:
        sys.exit("No ElevenLabs key: set ELEVENLABS_API_KEY or ELEVENLABS_ENV_FILE")
    return k


def elevenlabs(text, prev_text, next_text):
    v = cfg["elevenlabs"]
    body = {"text": text, "model_id": v["modelId"], "voice_settings": v["voiceSettings"]}
    if prev_text: body["previous_text"] = prev_text
    if next_text: body["next_text"] = next_text
    raw = os.path.join(CACHE, digest([v["voiceId"], v["outputFormat"], body]) + ".mp3")
    if not os.path.exists(raw) or os.path.getsize(raw) == 0:
        url = f"{v['apiBase'].rstrip('/')}/v1/text-to-speech/{v['voiceId']}?output_format={v['outputFormat']}"
        req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"xi-api-key": elevenlabs_key(), "Content-Type": "application/json", "Accept": "audio/mpeg"})
        try:
            with urllib.request.urlopen(req, timeout=120) as r: audio = r.read()
        except urllib.error.HTTPError as e:
            sys.exit(f"ElevenLabs {e.code}: {e.read().decode(errors='replace')[:400]}")
        open(raw + ".part", "wb").write(audio); os.replace(raw + ".part", raw)
        print(f"  voiced: {text[:60]}")
    return raw


_pipeline = None
def kokoro(text, _prev, _next):
    global _pipeline
    k = cfg["kokoro"]
    spoken = text
    for word in sorted(k.get("pronunciations", {}), key=len, reverse=True):  # longest first: HackCanton before Canton
        spoken = re.sub(rf"(?<![\w\[]){re.escape(word)}(?![\w\]])", f"[{word}](/{k['pronunciations'][word]}/)", spoken)
    raw = os.path.join(CACHE, digest([k["repoId"], k["voice"], k["langCode"], k["speed"], spoken]) + ".wav")
    if not os.path.exists(raw):
        import numpy as np, soundfile as sf
        from kokoro import KPipeline
        _pipeline = _pipeline or KPipeline(lang_code=k["langCode"], repo_id=k["repoId"])
        chunks = [a.numpy() for _, _, a in _pipeline(spoken, voice=k["voice"], speed=k["speed"])]
        sf.write(raw + ".part.wav", np.concatenate(chunks), k["nativeRate"]); os.replace(raw + ".part.wav", raw)
        print(f"  voiced: {text[:60]}")
    return raw


tts = {"kokoro": kokoro, "elevenlabs": elevenlabs}[ENGINE]
durations = {}
for i, s in enumerate(scenes):
    prev_text = scenes[i - 1]["voice"] if i else None
    next_text = scenes[i + 1]["voice"] if i + 1 < len(scenes) else None
    raw = tts(s["voice"], prev_text, next_text)
    wav = os.path.join(AUDIO, f"{s['id']}.wav")
    trim = f"silenceremove=start_periods=1:start_threshold={cfg['trimThresholdDb']}dB:start_silence=0.02"
    run("ffmpeg", "-y", "-loglevel", "error", "-i", raw, "-af", f"{trim},areverse,{trim},areverse", "-ar", SR, "-ac", "2", wav)
    durations[s["id"]] = dur(wav)
    print(f"{s['id']:10s} {durations[s['id']]:6.2f}s")
json.dump(durations, open(os.path.join(AUDIO, "durations.json"), "w"), indent=2)
print("total voice", round(sum(durations.values()), 1), "s")
