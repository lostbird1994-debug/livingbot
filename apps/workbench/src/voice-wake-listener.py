"""LivingBot's always-on, fully local multi-keyword wake listener.

Runs inside MiniSkydive's Python environment (sherpa-onnx + sounddevice +
``skydive_agent.audio.wake_input``), which owns the microphone policy: the
built-in mic is preferred, Bluetooth headsets are never touched, and capture
pauses automatically while another app (a call, a meeting, dictation) holds
the input device.

The keyword-spotting model is a tiny streaming zipformer (tens of MB of RAM);
the full speech recognizer is never loaded here.  Wake words come from the
caller as plain text (any Bots' names / aliases, plus Sky) and are converted
to model tokens at startup with ``sherpa_onnx.text2token``.

Output is one line per event on stdout::

    WAKE_EVENT {"event":"ready","words":["四月","Sky"]}
    WAKE_EVENT {"event":"wake","word":"四月"}
    WAKE_EVENT {"event":"error","message":"..."}

It exits as soon as stdin closes, so it can never outlive LivingBot.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
import threading
import time

_EVENT_PREFIX = "WAKE_EVENT "
_SAMPLE_RATE = 16000
# 0.1 s of 16 kHz PCM16 mono, the chunk size sherpa-onnx KWS examples use.
_CHUNK_BYTES = 3200


def _emit(payload: dict) -> None:
    try:
        print(_EVENT_PREFIX + json.dumps(payload, ensure_ascii=False), flush=True)
    except Exception:
        pass


def _exit_when_stdin_closes() -> None:
    try:
        sys.stdin.read()
    except Exception:
        pass
    os._exit(0)


def _pick_model_file(model_dir: str, prefix: str) -> str:
    hits = sorted(glob.glob(os.path.join(model_dir, f"{prefix}*.onnx")))
    if not hits:
        raise FileNotFoundError(f"missing {prefix}*.onnx in {model_dir}")
    int8 = [hit for hit in hits if hit.endswith(".int8.onnx")]
    return int8[0] if int8 else hits[0]


def _display_word(word: str) -> str:
    """The text returned by the spotter cannot contain spaces; underscores stand in."""
    return "_".join(word.split())


def _load_tokens_table(path: str) -> set[str]:
    table: set[str] = set()
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            parts = line.strip().split()
            if len(parts) == 2:
                table.add(parts[0])
    return table


def _load_phone_table(path: str | None) -> dict[str, list[str]] | None:
    if not path or not os.path.isfile(path):
        return None
    table: dict[str, list[str]] = {}
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            toks = line.strip().split()
            if len(toks) >= 2:
                table[toks[0]] = toks[1:]
    return table


def _pinyin_pieces(chunk: str) -> list[str]:
    """Split Chinese text into the partial-pinyin tokens the model was trained on."""
    from pypinyin import pinyin
    from pypinyin.contrib.tone_convert import to_finals_tone, to_initials

    pieces: list[str] = []
    for item in pinyin(chunk):
        syllable = item[0] if item else ""
        if not syllable:
            continue
        initial = to_initials(syllable, strict=False)
        final = to_finals_tone(syllable, strict=False)
        if not initial and not final:
            pieces.append(syllable)
        else:
            if initial:
                pieces.append(initial)
            if final:
                pieces.append(final)
    return pieces


_CJK_RUN = re.compile(r"[\u4e00-\u9fff]+")
_LATIN_RUN = re.compile(r"[A-Za-z']+")


def _word_pieces(word: str, phone_table: dict[str, list[str]] | None) -> list[str] | None:
    """Tokens for one whitespace-separated word, or None when nothing matches."""
    upper = word.upper()
    if phone_table is not None and upper in phone_table:
        return list(phone_table[upper])
    pieces: list[str] = []
    cursor = 0
    while cursor < len(word):
        cjk = _CJK_RUN.match(word, cursor)
        if cjk:
            pieces.extend(_pinyin_pieces(cjk.group(0)))
            cursor = cjk.end()
            continue
        latin = _LATIN_RUN.match(word, cursor)
        if latin:
            if phone_table is None or latin.group(0).upper() not in phone_table:
                return None
            pieces.extend(phone_table[latin.group(0).upper()])
            cursor = latin.end()
            continue
        cursor += 1
    return pieces


def build_keywords_file(model_dir: str, words: list[str], output_path: str) -> dict[str, str]:
    """Return {display: spoken word} for every keyword the model accepted."""
    bundled = os.path.join(model_dir, "pylib")
    if os.path.isdir(bundled) and bundled not in sys.path:
        sys.path.insert(0, bundled)

    tokens_path = os.path.join(model_dir, "tokens.txt")
    phone_table = _load_phone_table(os.path.join(model_dir, "en.phone"))
    known_tokens = _load_tokens_table(tokens_path)

    spoken: dict[str, str] = {}
    lines: list[str] = []
    for word in words:
        clean = " ".join(word.split())
        if not clean:
            continue
        display = _display_word(clean)
        if display in spoken:
            continue
        pieces: list[str] = []
        accepted = True
        for part in clean.split(" "):
            part_pieces = _word_pieces(part, phone_table)
            if not part_pieces:
                accepted = False
                break
            pieces.extend(part_pieces)
        if not accepted or not pieces:
            print(f"[WAKE] skipped keyword without tokens: {clean!r}", file=sys.stderr, flush=True)
            continue
        unknown = [piece for piece in pieces if piece not in known_tokens]
        if unknown:
            print(
                f"[WAKE] skipped keyword with unknown tokens {unknown!r}: {clean!r}",
                file=sys.stderr,
                flush=True,
            )
            continue
        lines.append(" ".join(pieces) + f" @{display}")
        spoken[display] = clean
    if not lines:
        raise ValueError("no keyword could be converted to model tokens")
    with open(output_path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    return spoken


def serve(model_dir: str, words: list[str]) -> int:
    import numpy as np
    import sherpa_onnx

    for candidate in (os.path.join(os.getcwd(), "src"), os.getcwd()):
        if os.path.isdir(os.path.join(candidate, "skydive_agent")):
            sys.path.insert(0, candidate)
    from skydive_agent.audio.wake_input import iter_wake_pcm

    encoder = _pick_model_file(model_dir, "encoder")
    decoder = _pick_model_file(model_dir, "decoder")
    joiner = _pick_model_file(model_dir, "joiner")
    tokens = os.path.join(model_dir, "tokens.txt")
    keywords_path = os.path.join(
        os.environ.get("TMPDIR", "/tmp"), f"livingbot_wake_kws_{os.getpid()}.txt"
    )
    spoken = build_keywords_file(model_dir, words, keywords_path)

    spotter = sherpa_onnx.KeywordSpotter(
        tokens=tokens,
        encoder=encoder,
        decoder=decoder,
        joiner=joiner,
        keywords_file=keywords_path,
        num_threads=1,
        sample_rate=_SAMPLE_RATE,
        feature_dim=80,
        max_active_paths=4,
        keywords_score=1.5,
        keywords_threshold=0.25,
        num_trailing_blanks=2,
        provider="cpu",
    )
    stream = spotter.create_stream()
    _emit({"event": "ready", "words": sorted(set(spoken.values()))})

    pending = bytearray()
    last_hit: dict[str, float] = {}
    for pcm in iter_wake_pcm(block_ms=30):
        pending.extend(pcm)
        fired: list[str] = []
        while len(pending) >= _CHUNK_BYTES:
            chunk = bytes(pending[:_CHUNK_BYTES])
            del pending[:_CHUNK_BYTES]
            samples = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768.0
            try:
                stream.accept_waveform(_SAMPLE_RATE, samples)
                while spotter.is_ready(stream):
                    spotter.decode_stream(stream)
                result = spotter.get_result(stream)
            except Exception as exc:
                print(f"[WAKE] decode warning: {exc}", file=sys.stderr, flush=True)
                result = ""
            if isinstance(result, (list, tuple)):
                result = result[0] if result else ""
            result = str(result or "").strip().lstrip("@")
            if result:
                fired.append(result)
                try:
                    spotter.reset_stream(stream)
                except Exception:
                    pass
        now = time.monotonic()
        for raw_result in fired:
            word = spoken.get(raw_result)
            if word is None:
                # Some sherpa-onnx builds return the raw token line; match by display suffix.
                for display in spoken:
                    if raw_result.endswith(display):
                        word = spoken[display]
                        break
            if word is None:
                print(f"[WAKE] unknown result {raw_result!r}", file=sys.stderr, flush=True)
                continue
            if now - last_hit.get(word, 0.0) < 1.5:
                continue
            last_hit[word] = now
            print(f"[WAKE] fired word={word!r}", file=sys.stderr, flush=True)
            _emit({"event": "wake", "word": word})
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="LivingBot offline wake listener")
    parser.add_argument("--model-dir", required=True, help="sherpa-onnx KWS model directory")
    parser.add_argument("--keywords", required=True, help="JSON array of wake words")
    args = parser.parse_args(argv)

    threading.Thread(target=_exit_when_stdin_closes, daemon=True).start()
    try:
        words = [str(item) for item in json.loads(args.keywords)]
    except Exception as exc:
        _emit({"event": "error", "message": f"invalid keywords: {exc}"})
        return 2
    if not words:
        _emit({"event": "error", "message": "no wake words"})
        return 2
    try:
        return serve(args.model_dir, words)
    except Exception as exc:
        print(f"[WAKE] fatal: {exc}", file=sys.stderr, flush=True)
        _emit({"event": "error", "message": str(exc)})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
