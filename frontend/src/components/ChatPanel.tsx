import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  CheckCircle2,
  Flame,
  Loader2,
  Mic,
  MicOff,
  Package,
  RotateCcw,
  Square,
  User,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { STARTER_PROMPTS } from '../constants';
import type { ChatMessage, Order, UserProfile } from '../types';
import { MarkdownLite } from './MarkdownLite';
import { OrderPreviewCard } from './OrderPreviewCard';

interface Props {
  profile: UserProfile;
  messages: ChatMessage[];
  isStreaming: boolean;
  onSend: (text: string) => void;
  onStop: () => void;
  onResetChat: () => void;
  onOrderPlaced: (order: Order, messageId?: string) => void;
}

export const ChatPanel: React.FC<Props> = ({
  profile,
  messages,
  isStreaming,
  onSend,
  onStop,
  onResetChat,
  onOrderPlaced,
}) => {
  const [input, setInput] = useState('');
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceLang, setVoiceLang] = useState<'en-IN' | 'hi-IN' | 'indic-auto'>('hi-IN');
  const [lastVoiceNote, setLastVoiceNote] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [ttsLoadingId, setTtsLoadingId] = useState<string | null>(null);
  const [weather, setWeather] = useState<{
    city: string;
    time_slot: string;
    ist_time: string;
    temp_c: number | null;
    condition: string | null;
    headline: string;
    vibe_prompt: string;
  } | null>(null);

  const endRef = useRef<HTMLDivElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isStreaming]);

  useEffect(() => {
    let active = true;
    api
      .getWeatherContext(profile.city)
      .then((res) => {
        if (active && res?.ok) setWeather(res);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [profile.city]);

  useEffect(() => {
    return () => {
      recorderRef.current?.stream?.getTracks().forEach((t) => t.stop());
      audioRef.current?.pause();
    };
  }, []);

  const submit = (text?: string) => {
    const clean = (text ?? input).trim();
    if (!clean || isStreaming) return;
    if (text === undefined) setInput('');
    setLastVoiceNote(null);
    onSend(clean);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const toggleRecording = async () => {
    setVoiceError(null);
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceError('Microphone not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : MediaRecorder.isTypeSupported('audio/webm')
          ? 'audio/webm'
          : MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')
            ? 'audio/ogg;codecs=opus'
            : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const rawBlob = new Blob(chunksRef.current, { type: mimeType || 'audio/webm' });
        if (rawBlob.size < 200) return;
        setTranscribing(true);
        try {
          // Gnani STT accepts wav/mp3/ogg/m4a/flac/aac (NOT browser default audio/webm).
          const wavBlob = await convertBlobToWav16k(rawBlob);
          const res = await api.voiceStt(wavBlob, voiceLang);
          const transcript = res.transcript?.trim();
          if (transcript) {
            setInput((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
            setLastVoiceNote('Transcript ready — review & press Send');
          } else {
            setVoiceError('Could not catch speech — try speaking a bit closer.');
          }
        } catch (err) {
          setVoiceError(err instanceof Error ? err.message : 'Transcription failed');
        } finally {
          setTranscribing(false);
        }
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch {
      setVoiceError('Microphone permission denied.');
    }
  };

  const toggleSpeak = async (msgId: string, text: string) => {
    setVoiceError(null);
    if (speakingId === msgId) {
      audioRef.current?.pause();
      setSpeakingId(null);
      return;
    }
    audioRef.current?.pause();
    setSpeakingId(null);
    setTtsLoadingId(msgId);
    try {
      const wav = await api.voiceTts(text);
      const url = URL.createObjectURL(wav);
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => {
        setSpeakingId(null);
        URL.revokeObjectURL(url);
      };
      audio.onerror = () => {
        setSpeakingId(null);
        URL.revokeObjectURL(url);
      };
      await audio.play();
      setSpeakingId(msgId);
    } catch (err) {
      setVoiceError(err instanceof Error ? err.message : 'Voice playback failed');
    } finally {
      setTtsLoadingId(null);
    }
  };

  return (
    <div className="flex flex-col h-full zine-grain min-w-0">
      {/* Compact counter strip */}
      <div className="px-4 py-2 bg-[#F2E7D3]/90 border-b-[1.5px] border-[#1E1815]/25 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2 w-2 rounded-full bg-[#1E7F5C] border border-[#1E1815]" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[#1E1815] truncate">
            The Counter · Genie
          </span>
          <span className="hidden sm:inline font-mono text-[10px] text-[#6B5E54]">
            · {profile.city || 'Any city'}
            {profile.budget != null ? ` · ≤ ₹${profile.budget}` : ''}
          </span>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            disabled={isStreaming}
            onClick={onResetChat}
            className="inline-flex items-center gap-1 rounded-md border-[1.5px] border-[#1E1815] bg-[#FFFDF7] hover:bg-[#F2B705]/40 px-2 py-0.5 font-mono text-[10px] font-bold text-[#1E1815] cursor-pointer disabled:opacity-50"
          >
            <RotateCcw className="h-3 w-3" />
            New Slip
          </button>
        )}
      </div>

      {/* Messages feed */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
        <div className="max-w-2xl mx-auto space-y-5">
          {messages.length === 0 ? (
            <div className="pt-6 sm:pt-12 space-y-6 animate-fade-up">
              <div className="text-center space-y-3">
                <span className="inline-block -rotate-2 bg-[#F2B705] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[#1E1815]">
                  Kitchen&apos;s Open · {profile.city || 'India'}
                </span>
                <h1 className="font-display text-3xl sm:text-5xl font-black text-[#1E1815] leading-[1.02]">
                  What&apos;s the{' '}
                  <span className="italic text-[#D9381E]">craving</span> today?
                </h1>
                <p className="text-xs sm:text-sm text-[#6B5E54] max-w-md mx-auto font-medium">
                  Type or tap the mic in English or Hinglish — every search, allergen shield, and
                  order preview runs through verified MCP tools.
                </p>
              </div>

              {weather && (
                <button
                  type="button"
                  onClick={() => submit(weather.vibe_prompt)}
                  className="zine-btn w-full rounded-xl bg-[#FDF4E1] hover:bg-[#F2B705]/40 px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#6B2D5C]">
                      {weather.city} · {weather.time_slot}
                      {weather.condition ? ` · ${weather.condition}` : ''}
                      {weather.temp_c != null ? ` · ${Math.round(weather.temp_c)}°C` : ''}
                    </div>
                    <div className="font-display text-sm font-bold text-[#1E1815] truncate mt-0.5">
                      {weather.headline}
                    </div>
                  </div>
                  <span className="shrink-0 rounded-md bg-[#6B2D5C] text-[#FFFDF7] border border-[#1E1815] px-2.5 py-1 font-mono text-[10px] font-bold uppercase">
                    Suggest →
                  </span>
                </button>
              )}

              <div className="grid sm:grid-cols-2 gap-3">
                {STARTER_PROMPTS.map((prompt, idx) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => submit(prompt)}
                    className="zine-btn group rounded-xl bg-[#FFFDF7] hover:bg-[#FDF4E1] px-4 py-3.5 text-left cursor-pointer"
                  >
                    <div className="font-mono text-[10px] font-bold text-[#D9381E] uppercase tracking-wider mb-1">
                      0{idx + 1} · Quick Order
                    </div>
                    <div className="font-display text-[15px] font-bold text-[#1E1815] leading-snug">
                      “{prompt}”
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => {
              if (msg.orderUpdate) {
                const ord = msg.orderUpdate;
                const isDelivered = ord.status === 'DELIVERED';
                const isCancelled = ord.status === 'CANCELLED';
                return (
                  <div key={msg.id} className="flex justify-center animate-fade-up">
                    <div
                      className={`inline-flex items-center gap-2 rounded-full border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] px-3.5 py-1 font-mono text-[11px] font-bold ${
                        isDelivered
                          ? 'bg-[#EAF6EE] text-[#1E7F5C]'
                          : isCancelled
                            ? 'bg-[#FFF0ED] text-[#D9381E]'
                            : 'bg-[#F2B705] text-[#1E1815]'
                      }`}
                    >
                      {isDelivered ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : isCancelled ? (
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <Package className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="opacity-80">{ord.id}</span>
                      <span>→ {ord.status.replace(/_/g, ' ')}</span>
                      {ord.restaurant_name && (
                        <span className="hidden sm:inline opacity-75 font-sans font-semibold truncate max-w-[160px]">
                          · {ord.restaurant_name}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }

              const isUser = msg.role === 'user';
              const isSpeaking = speakingId === msg.id;
              const isTtsLoading = ttsLoadingId === msg.id;

              return (
                <div
                  key={msg.id}
                  className={`flex gap-2.5 animate-fade-up ${isUser ? 'justify-end' : 'justify-start'}`}
                >
                  {!isUser && (
                    <div className="h-8 w-8 rounded-lg bg-[#D9381E] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] text-[#FFFDF7] flex items-center justify-center shrink-0 mt-0.5 -rotate-3">
                      <Flame className="h-4 w-4" />
                    </div>
                  )}

                  <div
                    className={`min-w-0 ${
                      isUser
                        ? 'max-w-[82%] rounded-2xl rounded-tr-sm bg-[#F2E7D3] border-[1.5px] border-[#1E1815] shadow-[2px_2px_0_#1E1815] text-[#1E1815] px-4 py-2.5 text-[14px] font-medium leading-relaxed'
                        : 'flex-1 max-w-[92%] rounded-2xl rounded-tl-sm bg-[#FFFDF7] border-[1.5px] border-[#1E1815] shadow-[3px_3px_0_#1E1815] px-4 py-3.5'
                    }`}
                  >
                    {isUser ? (
                      <p className="whitespace-pre-wrap break-words">{msg.content}</p>
                    ) : (
                      <>
                        {msg.securityWarnings && msg.securityWarnings.length > 0 && (
                          <div className="mb-2.5 space-y-1.5">
                            {msg.securityWarnings.map((w) => (
                              <div
                                key={w.id}
                                className="animate-stamp inline-flex items-center gap-2 rounded-lg overflow-hidden border-[1.5px] border-[#C85A17] bg-[#FFF1E6] pr-2.5 text-[11px] font-mono font-bold text-[#9A3412]"
                              >
                                <span className="h-full w-2 hazard-stripe self-stretch min-h-[24px]" />
                                <span className="py-0.5">
                                  ⚠ Nice try, chutney bandit · ignored
                                  {w.restaurant_id ? ` (${w.restaurant_id})` : ''}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {msg.content ? (
                          <MarkdownLite content={msg.content} />
                        ) : msg.streaming ? (
                          <div className="flex items-center gap-1.5 py-1">
                            <span className="h-2.5 w-2.5 rounded-full bg-[#D9381E] border border-[#1E1815] typing-dot" />
                            <span className="h-2.5 w-2.5 rounded-full bg-[#F2B705] border border-[#1E1815] typing-dot" />
                            <span className="h-2.5 w-2.5 rounded-full bg-[#1E7F5C] border border-[#1E1815] typing-dot" />
                            <span className="ml-1.5 font-mono text-[10px] text-[#6B5E54] uppercase tracking-wide">
                              Checking kitchens…
                            </span>
                          </div>
                        ) : null}

                        {msg.error && (
                          <div className="mt-2 rounded-lg bg-[#FFF0ED] border-[1.5px] border-[#D9381E] px-3 py-2 text-xs font-semibold text-[#B92D17]">
                            {msg.error}
                          </div>
                        )}

                        {msg.preview && (
                          <OrderPreviewCard
                            preview={msg.preview}
                            placedOrderId={msg.previewPlacedOrderId}
                            onOrderPlaced={(order) => onOrderPlaced(order, msg.id)}
                          />
                        )}

                        {msg.meta && !msg.streaming && (
                          <div className="mt-3 pt-2 border-t border-dashed border-[#1E1815]/25 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#6B5E54]">
                            <div className="flex flex-wrap items-center gap-2">
                              {msg.meta.tool_calls != null && (
                                <span className="font-bold text-[#1E1815]">
                                  {msg.meta.tool_calls} KOT{msg.meta.tool_calls === 1 ? '' : 's'}
                                </span>
                              )}
                              {msg.meta.latency_ms != null && (
                                <span>· {(msg.meta.latency_ms / 1000).toFixed(1)}s</span>
                              )}
                            </div>
                            {msg.content && (
                              <button
                                type="button"
                                onClick={() => toggleSpeak(msg.id, msg.content)}
                                disabled={isTtsLoading}
                                title={isSpeaking ? 'Stop audio' : 'Listen to reply'}
                                className={`inline-flex items-center gap-1 rounded border border-[#1E1815] px-2 py-0.5 text-[10px] font-bold uppercase cursor-pointer transition-colors ${
                                  isSpeaking
                                    ? 'bg-[#6B2D5C] text-[#FFFDF7]'
                                    : 'bg-[#F2E7D3] text-[#1E1815] hover:bg-[#F2B705]'
                                }`}
                              >
                                {isTtsLoading ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : isSpeaking ? (
                                  <VolumeX className="h-3 w-3" />
                                ) : (
                                  <Volume2 className="h-3 w-3" />
                                )}
                                {isSpeaking ? 'Stop' : 'Listen'}
                              </button>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {isUser && (
                    <div className="h-8 w-8 rounded-lg bg-[#1E1815] text-[#F2B705] border-[1.5px] border-[#1E1815] flex items-center justify-center shrink-0 mt-0.5">
                      <User className="h-4 w-4" />
                    </div>
                  )}
                </div>
              );
            })
          )}
          <div ref={endRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="px-4 py-3 bg-[#F2E7D3] border-t-2 border-[#1E1815] shrink-0">
        <div className="max-w-2xl mx-auto">
          {messages.length > 0 && (
            <div className="flex gap-1.5 overflow-x-auto pb-2">
              {STARTER_PROMPTS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={isStreaming}
                  onClick={() => submit(chip)}
                  className="shrink-0 rounded-full border-[1.5px] border-[#1E1815] bg-[#FFFDF7] hover:bg-[#F2B705] px-2.5 py-1 text-[11px] font-bold text-[#1E1815] transition-colors cursor-pointer disabled:opacity-50"
                >
                  {chip}
                </button>
              ))}
            </div>
          )}

          {voiceError && (
            <div className="mb-2 rounded-lg bg-[#FFF0ED] border-[1.5px] border-[#D9381E] px-3 py-1.5 font-mono text-[11px] font-bold text-[#B92D17] flex items-center justify-between gap-2">
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          {(recording || transcribing) && (
            <div className="mb-2 rounded-lg bg-[#6B2D5C] text-[#FFFDF7] border-[1.5px] border-[#1E1815] px-3 py-1.5 font-mono text-[11px] font-bold flex items-center gap-2">
              {transcribing ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#F2B705]" />
                  <span>Transcribing your voice…</span>
                </>
              ) : (
                <>
                  <span className="h-2.5 w-2.5 rounded-full bg-[#D9381E] animate-pulse border border-[#FFFDF7]" />
                  <span>Listening (English / Hinglish / Hindi) — tap mic to send</span>
                </>
              )}
            </div>
          )}

          {lastVoiceNote && !voiceError && !recording && !transcribing && (
            <div className="mb-2 rounded-lg bg-[#EAF6EE] border-[1.5px] border-[#1E7F5C] px-3 py-1 font-mono text-[10px] font-bold text-[#1E7F5C] flex items-center justify-between gap-2">
              <span>{lastVoiceNote}</span>
              <button
                type="button"
                onClick={() => setLastVoiceNote(null)}
                className="cursor-pointer"
              >
                ✕
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 mb-1.5">
            <div className="flex items-center gap-1">
              {(
                [
                  { code: 'hi-IN', label: 'Hinglish' },
                  { code: 'en-IN', label: 'English' },
                  { code: 'indic-auto', label: 'Auto' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setVoiceLang(opt.code)}
                  className={`rounded border border-[#1E1815] px-2 py-0.5 font-mono text-[10px] font-bold uppercase cursor-pointer ${
                    voiceLang === opt.code
                      ? 'bg-[#6B2D5C] text-[#FFFDF7]'
                      : 'bg-[#FFFDF7] text-[#6B5E54] hover:text-[#1E1815]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-end gap-2 rounded-xl border-2 border-[#1E1815] bg-[#FFFDF7] shadow-[3px_3px_0_#1E1815] p-2">
            <button
              type="button"
              disabled={isStreaming || transcribing}
              onClick={toggleRecording}
              title={recording ? 'Stop & transcribe' : 'Speak in English or Hinglish'}
              className={`h-9 w-9 rounded-lg border-[1.5px] border-[#1E1815] flex items-center justify-center shrink-0 transition-colors cursor-pointer disabled:opacity-50 ${
                recording
                  ? 'bg-[#D9381E] text-[#FFFDF7] animate-pulse'
                  : 'bg-[#6B2D5C] hover:bg-[#57224B] text-[#FFFDF7]'
              }`}
            >
              {transcribing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : recording ? (
                <MicOff className="h-4 w-4" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
            </button>
            <textarea
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask in English or Hinglish, or tap the mic..."
              className="flex-1 resize-none bg-transparent px-1.5 py-1.5 text-[14px] font-medium text-[#1E1815] placeholder:text-[#6B5E54]/70 focus:outline-none max-h-32"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                title="Stop generating"
                className="zine-btn-sm h-9 w-9 rounded-lg bg-[#1E1815] text-[#F2B705] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                disabled={!input.trim() || recording || transcribing}
                onClick={() => submit()}
                title="Send order request"
                className="zine-btn-sm h-9 w-9 rounded-lg bg-[#D9381E] hover:bg-[#B92D17] disabled:bg-[#F2E7D3] disabled:text-[#6B5E54] disabled:shadow-none text-[#FFFDF7] flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

async function convertBlobToWav16k(blob: Blob): Promise<Blob> {
  const targetRate = 16000;
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr);
    const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, frameCount, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);

    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const writeStr = (offset: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, targetRate, true);
    view.setUint32(28, targetRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    let offset = 44;
    for (let i = 0; i < samples.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
