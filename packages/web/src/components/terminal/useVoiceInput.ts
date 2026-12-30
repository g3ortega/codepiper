import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { appendInputText, setInputError } from "@/lib/terminalInputDrafts";

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort?: () => void;
  onresult:
    | ((event: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
      }) => void)
    | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const { SpeechRecognition, webkitSpeechRecognition } = window as Window & {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
};
const Recognition = SpeechRecognition ?? webkitSpeechRecognition;
const canRecord = typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

const RECORDING_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
];

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** The browser writes down what it hears. If it cannot, the daemon does it from a recording. */
export function useVoiceInput(sessionId: string) {
  const [state, setState] = useState<"idle" | "listening" | "processing">("idle");
  const stop = useRef<(() => void) | null>(null);
  const cancel = useRef<(() => void) | null>(null);

  useEffect(() => () => cancel.current?.(), []);

  function fail(error: unknown, fallback: string) {
    setState("idle");
    setInputError(sessionId, error instanceof Error ? error.message : fallback);
  }

  function recognize(Engine: SpeechRecognitionConstructor) {
    const recognition = new Engine();
    recognition.lang = navigator.language || "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognition.onresult = ({ resultIndex, results }) => {
      for (const result of Array.from(results).slice(resultIndex))
        if (result.isFinal) appendInputText(sessionId, result[0].transcript);
    };
    recognition.onerror = ({ error }) => fail(null, `Voice input failed (${error ?? "unknown"}).`);
    recognition.onend = () => {
      cancel.current = null;
      setState("idle");
    };
    stop.current = () => recognition.stop();
    cancel.current = () => {
      // Stop requests a final result. Leaving the composer should discard it.
      recognition.onresult = recognition.onerror = recognition.onend = null;
      if (recognition.abort) recognition.abort();
      else recognition.stop();
    };
    recognition.start();
    setState("listening");
  }

  async function record() {
    const controller = new AbortController();
    const { signal } = controller;
    cancel.current = () => controller.abort();
    setState("processing");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (signal.aborted) return stopTracks(stream);
    const release = () => stopTracks(stream);
    signal.addEventListener("abort", release, { once: true });

    const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = ({ data }) => {
      if (data.size > 0) chunks.push(data);
    };
    recorder.onerror = () => {
      if (signal.aborted) return;
      controller.abort();
      fail(null, "Voice recording failed.");
    };
    recorder.onstop = async () => {
      if (signal.aborted) return;
      signal.removeEventListener("abort", release);
      release();
      if (!chunks.length) return setState("idle");
      const type = recorder.mimeType || mimeType || "audio/webm";
      const extension = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : "webm";
      setState("processing");
      try {
        const audio = new Blob(chunks, { type });
        const { transcript } = await api.transcribeAudio(
          sessionId,
          audio,
          `voice-input.${extension}`,
          signal
        );
        if (signal.aborted) return;
        appendInputText(sessionId, transcript);
        setState("idle");
      } catch (error) {
        if (!signal.aborted) fail(error, "Voice transcription failed.");
      }
    };
    stop.current = () => recorder.stop();
    recorder.start(250);
    setState("listening");
  }

  async function toggle() {
    if (state === "processing") return;
    try {
      if (state === "listening") return stop.current?.();
      setInputError(sessionId, null);
      if (Recognition) recognize(Recognition);
      else await record();
    } catch (error) {
      cancel.current?.();
      fail(error, "Unable to start voice input.");
    }
  }

  return { available: !!Recognition || canRecord, state, toggle };
}
