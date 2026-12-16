/**
 * Samples the echo-cancelled microphone while a reply plays.
 * The caller decides when the level has lasted long enough to cut playback.
 */
export async function watchMicLevel(
  signal: AbortSignal,
  onLevel: (rms: number) => void,
): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    });
  } catch {
    return;
  }
  const stopTracks = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  if (signal.aborted) {
    stopTracks();
    return;
  }
  const Ctx =
    typeof AudioContext === "function"
      ? AudioContext
      : typeof window !== "undefined"
        ? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
  if (!Ctx) {
    stopTracks();
    return;
  }
  const context = new Ctx();
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const timer = setInterval(() => {
    if (signal.aborted) return;
    analyser.getByteTimeDomainData(data);
    let sum = 0;
    for (const sample of data) {
      const centered = (sample - 128) / 128;
      sum += centered * centered;
    }
    onLevel(Math.sqrt(sum / data.length));
  }, 40);
  const stop = () => {
    clearInterval(timer);
    stopTracks();
    void context.close().catch(() => undefined);
  };
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });
}
