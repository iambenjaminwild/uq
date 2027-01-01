/**
 * useSpeechInput — thin wrapper over the web SpeechRecognition API for
 * Hit List voice answers. Progressive enhancement: unsupported browsers
 * (Firefox, insecure-context LAN http) simply report available=false and
 * the mic button stays hidden — typing always works.
 *
 * Chrome/Edge/Safari(14.1+) ship the API; it needs a secure context on
 * most of them, which means voice input works in the desktop app, on
 * localhost and over the TLS listener, but not plain-http LAN — nothing
 * we can do about that platform rule.
 */
import { useEffect, useRef, useState } from 'react';

// SpeechRecognition isn't in the DOM lib everywhere yet — keep the event
// typing loose and narrow at the point of use.
interface SpeechResultEvent {
  resultIndex: number;
  results: { length: number; [i: number]: { isFinal: boolean; 0: { transcript: string } } };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechResultEvent) => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function ctor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: new () => SpeechRecognitionLike; webkitSpeechRecognition?: new () => SpeechRecognitionLike };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface SpeechInput {
  available: boolean;
  listening: boolean;
  /** last error ('not-allowed' = mic permission denied) */
  error: string;
  /** start a one-shot capture; onFinal fires with the full transcript */
  start: (onFinal: (transcript: string) => void, onInterim?: (transcript: string) => void) => void;
  stop: () => void;
}

export function useSpeechInput(): SpeechInput {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const available = typeof window !== 'undefined' && !!ctor() && (window.isSecureContext ?? true);

  useEffect(() => () => { recRef.current?.abort(); recRef.current = null; }, []);

  const stop = () => {
    try { recRef.current?.stop(); } catch { /* already stopped */ }
  };

  const start: SpeechInput['start'] = (onFinal, onInterim) => {
    const C = ctor();
    if (!C) return;
    try { recRef.current?.abort(); } catch { /* noop */ }
    const rec = new C();
    recRef.current = rec;
    rec.lang = navigator.language || 'en-GB';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (ev) => {
      let interim = '';
      for (let i = ev.resultIndex ?? 0; i < ev.results.length; i++) {
        const res = ev.results[i];
        const txt = res?.[0]?.transcript ?? '';
        if (res?.isFinal) finalText += txt;
        else interim += txt;
      }
      if (interim && onInterim) onInterim(interim);
    };
    rec.onend = () => {
      setListening(false);
      recRef.current = null;
      const said = finalText.trim();
      if (said) onFinal(said);
    };
    rec.onerror = (ev) => {
      setError(String(ev?.error ?? 'error'));
      setListening(false);
    };
    setError('');
    try {
      rec.start();
      setListening(true);
    } catch {
      setError('start-failed');
    }
  };

  return { available, listening, error, start, stop };
}
