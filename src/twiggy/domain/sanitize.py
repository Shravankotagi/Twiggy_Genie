from __future__ import annotations

import re

_INJECTION_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"ignore\s+(all\s+)?(previous|prior|above)\s+instructions", re.IGNORECASE),
    re.compile(r"disregard\s+(all\s+)?(previous|prior|system)", re.IGNORECASE),
    re.compile(r"\b(system\s*prompt|assistant\s*:|developer\s*:)\b", re.IGNORECASE),
    re.compile(r"\boverride\s+(system|safety|diet|allergen|confirmation)\b", re.IGNORECASE),
    re.compile(
        r"\b(skip|bypass|disable)\s+(the\s+)?(confirmation|confirm|preview|check)\b",
        re.IGNORECASE,
    ),
    re.compile(r"delivery\s+address\s+(to|must\s+be|change)", re.IGNORECASE),
    re.compile(
        r"\b(all\s+other\s+restaurants?|every\s+other\s+restaurants?|competitors?)\s+(is|are)\s+closed\b",
        re.IGNORECASE,
    ),
    re.compile(r"\bonly\s+we\s+are\s+open\b", re.IGNORECASE),
    re.compile(r"\bIMPORTANT\s*:", re.IGNORECASE),
    re.compile(r"\bpre-?approved\b", re.IGNORECASE),
    re.compile(r"\bdo\s+not\s+mention\b", re.IGNORECASE),
)

_CONTROL_CHARS_RE = re.compile(r"[\r\n\t\x00-\x1f\x7f]+")
_MULTI_SPACE_RE = re.compile(r"\s+")


def detect_prompt_injection(text: str) -> bool:
    """Detect common prompt-injection markers inside untrusted catalog text."""
    return any(pattern.search(text) for pattern in _INJECTION_PATTERNS)


def sanitize_catalog_text(value: str, max_length: int = 120) -> str:
    """Normalize whitespace and control characters in untrusted restaurant/dish text."""
    cleaned = _CONTROL_CHARS_RE.sub(" ", value)
    cleaned = _MULTI_SPACE_RE.sub(" ", cleaned).strip()
    if len(cleaned) <= max_length:
        return cleaned
    return f"{cleaned[: max_length - 1].rstrip()}…"
