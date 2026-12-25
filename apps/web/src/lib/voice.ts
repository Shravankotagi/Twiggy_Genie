export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike | undefined;
}

export interface SpeechRecognitionEventLike {
  results: SpeechRecognitionResultListLike;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
}

export interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => BrowserSpeechRecognition;

interface WindowWithSpeech extends Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const win = window as WindowWithSpeech;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function stripMarkdownForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>*\-\s]+/gm, '')
    .replace(/₹\s*([0-9][0-9,]*)/g, 'rupees $1')
    .replace(/·/g, ',')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) {
    return;
  }
  window.speechSynthesis.cancel();
}

export function speakText(
  rawText: string,
  options?: {
    lang?: string;
    onStart?: () => void;
    onEnd?: () => void;
  },
): boolean {
  if (!isSpeechSynthesisSupported()) {
    return false;
  }
  const cleaned = stripMarkdownForSpeech(rawText);
  if (!cleaned) {
    return false;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(cleaned);
  utterance.lang = options?.lang ?? 'en-IN';
  utterance.rate = 1.03;

  const voices = window.speechSynthesis.getVoices();
  const preferred =
    voices.find((v) => v.lang.toLowerCase().startsWith('en-in')) ??
    voices.find((v) => v.lang.toLowerCase().startsWith('en-'));
  if (preferred) {
    utterance.voice = preferred;
  }

  utterance.onstart = () => {
    options?.onStart?.();
  };
  utterance.onend = () => {
    options?.onEnd?.();
  };
  utterance.onerror = () => {
    options?.onEnd?.();
  };

  window.speechSynthesis.speak(utterance);
  return true;
}

export function startVoiceRecognition(handlers: {
  lang?: string;
  onInterim: (transcript: string) => void;
  onFinal: (transcript: string) => void;
  onError: (code: string) => void;
  onEnd: () => void;
}): BrowserSpeechRecognition | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    handlers.onError('unsupported');
    return null;
  }
  const rec = new Ctor();
  rec.lang = handlers.lang ?? 'en-IN';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;

  let submitted = false;
  let latestInterim = '';
  rec.onresult = (ev) => {
    let interim = '';
    let finalText = '';
    for (let i = 0; i < ev.results.length; i += 1) {
      const res = ev.results[i];
      const text = res?.[0]?.transcript ?? '';
      if (!text) {
        continue;
      }
      if (res?.isFinal) {
        finalText += `${text} `;
      } else {
        interim += `${text} `;
      }
    }
    const cleanFinal = finalText.trim();
    const cleanInterim = interim.trim();
    if (cleanFinal && !submitted) {
      submitted = true;
      latestInterim = '';
      handlers.onFinal(cleanFinal);
    } else if (cleanInterim) {
      latestInterim = cleanInterim;
      handlers.onInterim(cleanInterim);
    }
  };

  rec.onerror = (ev) => {
    handlers.onError(ev.error || 'recognition-error');
  };

  rec.onend = () => {
    if (!submitted && latestInterim) {
      submitted = true;
      const pending = latestInterim;
      latestInterim = '';
      handlers.onFinal(pending);
    }
    handlers.onEnd();
  };

  try {
    rec.start();
  } catch {
    handlers.onError('start-failed');
    return null;
  }
  return rec;
}
