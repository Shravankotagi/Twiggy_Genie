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
  resultIndex?: number;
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

export interface VoiceCaptureController {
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
  const lines = raw.replace(/```[\s\S]*?```/g, ' ').split(/\r?\n/);
  const spokenLines: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    // Skip Markdown table divider lines like |---|---|
    if (/^\|?[\s:-]+(?:\|[\s:-]+)+\|?$/.test(trimmed)) {
      continue;
    }
    // Convert pipe table rows into natural comma-separated items (skip column header line)
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .filter(Boolean);
      const lower = cells.map((c) => c.toLowerCase());
      if (
        lower.includes('dish') &&
        (lower.includes('qty') || lower.includes('price') || lower.includes('line total'))
      ) {
        continue;
      }
      if (cells.length >= 2 && /^\d+$/.test(cells[1] ?? '')) {
        const dish = cells[0];
        const qty = cells[1];
        const priceCell = cells.find((c) => c.includes('₹')) ?? cells[2] ?? '';
        spokenLines.push(`${qty} ${dish}${priceCell ? `, ${priceCell}` : ''}.`);
      } else if (cells.length > 0) {
        spokenLines.push(`${cells.join(', ')}.`);
      }
      continue;
    }
    spokenLines.push(trimmed);
  }

  return spokenLines
    .join('. ')
    .replace(/\|/g, ', ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^[#>*•\-\s]+/gm, '')
    .replace(/\b(\d+)\s*[x×]\s+/gi, '$1 ')
    .replace(/₹\s*([0-9][0-9,]*)/g, 'rupees $1')
    .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu, ' ')
    .replace(/[·—–]/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/([.,])\s*([.,])/g, '$1')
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

/**
 * Start continuous speech recognition that stays active across natural pauses
 * and only stops & submits when the caller invokes `.stop()`.
 */
export function startVoiceRecognition(handlers: {
  lang?: string;
  onInterim: (transcript: string) => void;
  onFinal: (transcript: string) => void;
  onError: (code: string) => void;
  onEnd: () => void;
}): VoiceCaptureController | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    handlers.onError('unsupported');
    return null;
  }

  let committedFinal = '';
  let activeInterim = '';
  let manualStop = false;
  let manualAbort = false;
  let finished = false;
  let fatalError = false;
  let activeRec: BrowserSpeechRecognition | null = null;
  let stopTimer: ReturnType<typeof setTimeout> | null = null;

  const combineTranscript = () =>
    [committedFinal.trim(), activeInterim.trim()].filter(Boolean).join(' ').trim();

  const finishCapture = () => {
    if (finished) {
      return;
    }
    finished = true;
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    const finalText = combineTranscript();
    if (!manualAbort && finalText) {
      handlers.onFinal(finalText);
    }
    handlers.onEnd();
  };

  const launchInstance = () => {
    if (manualStop || manualAbort || fatalError) {
      finishCapture();
      return;
    }
    const rec = new Ctor();
    activeRec = rec;
    rec.lang = handlers.lang ?? 'en-IN';
    rec.interimResults = true;
    rec.continuous = true;
    rec.maxAlternatives = 1;

    let sessionFinal = '';

    rec.onresult = (ev) => {
      let allFinal = '';
      let interim = '';
      for (let i = 0; i < ev.results.length; i += 1) {
        const res = ev.results[i];
        const text = res?.[0]?.transcript ?? '';
        if (!text) {
          continue;
        }
        if (res?.isFinal) {
          allFinal += `${text} `;
        } else {
          interim += `${text} `;
        }
      }
      sessionFinal = allFinal.trim();
      activeInterim = interim.trim();
      const combined = [committedFinal.trim(), sessionFinal, activeInterim]
        .filter(Boolean)
        .join(' ')
        .trim();
      handlers.onInterim(combined);
    };

    rec.onerror = (ev) => {
      const code = ev.error || 'recognition-error';
      if (
        code === 'not-allowed' ||
        code === 'service-not-allowed' ||
        code === 'audio-capture'
      ) {
        fatalError = true;
        handlers.onError(code);
        return;
      }
      // On pauses Chrome can emit 'no-speech'; keep recording unless user clicked stop
      if (code !== 'no-speech' && code !== 'aborted') {
        fatalError = true;
        handlers.onError(code);
      }
    };

    rec.onend = () => {
      if (sessionFinal) {
        committedFinal = [committedFinal.trim(), sessionFinal].filter(Boolean).join(' ').trim();
        sessionFinal = '';
      }
      if (manualStop || manualAbort || fatalError) {
        finishCapture();
        return;
      }
      // Browser auto-ended after a pause while user has NOT clicked Stop -> keep listening seamlessly
      if (activeInterim) {
        committedFinal = [committedFinal.trim(), activeInterim].filter(Boolean).join(' ').trim();
        activeInterim = '';
      }
      try {
        launchInstance();
      } catch {
        fatalError = true;
        handlers.onError('restart-failed');
        finishCapture();
      }
    };

    try {
      rec.start();
    } catch {
      fatalError = true;
      handlers.onError('start-failed');
      finishCapture();
    }
  };

  launchInstance();

  return {
    stop: () => {
      if (manualStop || manualAbort) {
        return;
      }
      manualStop = true;
      if (activeRec) {
        try {
          activeRec.stop();
        } catch {
          finishCapture();
        }
      }
      stopTimer = setTimeout(() => {
        finishCapture();
      }, 350);
    },
    abort: () => {
      manualAbort = true;
      if (activeRec) {
        try {
          activeRec.abort();
        } catch {
          // Ignore abort errors
        }
      }
      finishCapture();
    },
  };
}
