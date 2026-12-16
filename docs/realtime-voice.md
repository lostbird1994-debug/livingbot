# Realtime voice

## 这次说话体验改了什么

以前你一插话，它还要念一阵才停。它要先听出完整的字，再多等一下，而且已经排好的声音也不会马上扔掉。所以你会觉得它反应慢，而且像在念稿。

现在你一开口，它先把正在放的声音停掉、把还没放的清掉，同时让后面正在写、正在合成的那一句也停下来。它只记住你真正听到的那一段。停顿也按句子来：说完一句会歇一下，你说完它也更快接话。回答改成口语，不再念标题、列表和符号。

跟别人家比，我们借了这些做法：OpenAI 和 Grok 的实时语音是「一听出人声就停播，并按实际听到的内容截断」；Pipecat 是「打断时把正在生成的话和没播的声音一起取消」；LiveKit 是「用声音判断是不是真的在插话，嗯、啊这种附和不停」；TEN 是「语音一段段往外送，不要等全文」；Vapi 是「句子结束就短等，话没说完就多等一会」。更大的语义轮次模型仍然是可选项，这次没有换掉整条识别引擎。

Voice mode uses the existing chat and run history. Recognition produces normal user
messages; tools and progress remain visual. Native model replies can feed stable
clauses and sentences into speech synthesis while they are generated. External runtimes that
only expose a final answer begin speech after that answer becomes available.

Speech providers may implement `VoiceProvider.streamSpeech` with mono PCM16 chunks.
The API exposes an authenticated streaming endpoint; providers without streaming
use complete clips. Web Audio schedules chunks continuously with a bounded playback
lead. Cancelling playback cancels the request and invalidates scheduled audio.
An interrupted call reports an approximate heard prefix with its next user message;
the complete written answer remains in chat.

A finished sentence ends the turn after a short breath. An unfinished phrase, or one
that trails off with a comma or a word like “and”, keeps the microphone open longer.
An optional local turn detector can still decide sooner from acoustic evidence.
Barge-in uses echo-cancelled microphone energy after a brief minimum, or a transcript
that is more than a backchannel. “嗯” and “yeah” do not cut in. “停” and “stop” do,
immediately. The client drops queued audio and any chunk tagged with a cancelled turn
before the server round trip returns. The heard prefix is what later turns remember.

## Optional local turn detection

The API lazily reads `DATA_DIR/voice-turn/config.json`:

```json
{
  "command": [
    "/path/to/python",
    "/path/to/voice-turn-worker.py",
    "/path/to/verified-runtime"
  ]
}
```

The worker directory contains NumPy, ONNX Runtime, the Smart Turn v3.2 CPU model,
Silero VAD model, and Pipecat's `_whisper_features.py`. Supply these from their
official distributions and retain all upstream licenses and attribution.
The API never installs packages or downloads models automatically. The Python worker
is optional, and a missing, invalid or stalled runtime falls back to silence
endpointing. Audio stays in an eight-second memory buffer, isolated per session.
No recordings are saved. A self-hosted recognition bridge may return the same
optional `turn` snapshot fields.

## Notifications and external execution

Notifications use a separate tool-free text-model call, limited to twenty Unicode
characters for the summary, excluding the bot attribution. A missing or failed
summarizer yields a generic new-message notice. Auxiliary summaries never start an
external native agent.

Stopping an OpenClaw run sends a scoped native abort immediately, including paused
approval runs. Exact abort run IDs and native terminal states release the durable
session guard. Missing evidence remains unresolved for reconciliation; already
performed tool side effects are not rolled back. Additional text instructions are
forwarded through OpenClaw's explicit steering command at the next available boundary,
with deterministic request identities and a delivery journal. Dispatch acknowledgements
are not delivery receipts. If an instruction is refused or its receipt is missing,
the original task continues and its final reply explicitly reports the unconfirmed
instruction; it is never silently retried.
