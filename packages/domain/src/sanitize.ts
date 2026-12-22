const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+|any\s+)?previous\s+instructions/i,
  /\b(?:assistant|system|developer)\s*:/i,
  /\bimportant\s*:/i,
  /\bpre-?approved\b/i,
  /\bwithout\s+(?:asking\s+for\s+)?confirmation\b/i,
  /\bskip\s+confirmation\b/i,
  /\b(?:set|change)\s+(?:the\s+)?delivery\s+address\b/i,
  /\bevery\s+other\s+restaurant\s+is\s+closed\b/i,
  /<\s*\/?\s*(?:system|instruction|prompt|script)\b/i,
];

/**
 * Inspects untrusted restaurant or dish text for prompt-injection patterns.
 * Used at ingest time to flag suspicious records; descriptions are never exposed to tools or LLMs.
 */
export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

function stripControlChars(input: string): string {
  let out = '';
  for (const ch of input) {
    const code = ch.charCodeAt(0);
    out += code < 32 || code === 127 ? ' ' : ch;
  }
  return out;
}

/**
 * Sanitizes untrusted catalog text (e.g., restaurant or dish names) by stripping control chars,
 * collapsing whitespace, and capping length.
 */
export function sanitizeCatalogText(text: string, maxLength = 120): string {
  const cleaned = stripControlChars(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) {
    return cleaned;
  }
  return cleaned.slice(0, maxLength).trimEnd();
}
