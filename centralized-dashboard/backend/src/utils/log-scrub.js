// Server-side error logs carry the message and stack of a failed request.
// Those can echo request data, so credential-shaped text is masked before
// anything is written. Nothing here is ever sent to a client.

const MAX_LENGTH = 4000;

const PATTERNS = [
    // Authorization headers and bearer tokens.
    [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
    // JSON Web Tokens.
    [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, '[redacted-jwt]'],
    // key=value or "key": "value" for credential-like names.
    [
        /\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|credential)s?\b(["']?\s*[:=]\s*)(["']?)[^\s"',;&]+/gi,
        '$1$2$3[redacted]'
    ],
    // Credentials embedded in connection strings.
    [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+@/gi, '$1:[redacted]@'],
    // Cloud access key ids.
    [/\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, '[redacted-key]']
];

export function scrubLogText(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return value;
    }

    let text = value.length > MAX_LENGTH
        ? `${value.slice(0, MAX_LENGTH)}…[truncated]`
        : value;

    for (const [pattern, replacement] of PATTERNS) {
        text = text.replace(pattern, replacement);
    }

    return text;
}
