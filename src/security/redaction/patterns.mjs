// @ts-check
/**
 * Secret-detection patterns used for redaction before content reaches a model, logs or evidence.
 * Regex-based detection has false negatives and false positives; it is one layer, not a guarantee.
 * PROTECTED PATH: changes require human review.
 *
 * Linear matching (Phase 1B H04). Every pattern must run in time roughly linear in the input,
 * WITHOUT narrowing what the accepted (pre-H04) rules matched. The pre-H04 generic-assignment,
 * url-credentials and jwt rules could restart after every "." or "-" inside one run and rescan the
 * rest of it, which made inputs such as "a-a-a-…" quadratic. They are rewritten so that each run
 * is scanned a bounded number of times while matching exactly the same secrets:
 *   - generic-assignment: one start per run of key characters (lookbehind); a lookahead requires a
 *     keyword somewhere in the run, which is what the old start-anywhere form accepted;
 *   - url-credentials: the match is anchored on "://" and the scheme is checked by a lookbehind,
 *     so the text before "://" is left as it was (the old rule kept it too);
 *   - jwt: one start per run, guarded by a single forward check that the run is followed by the
 *     payload and signature segments; the part of the run before the token is kept, as before;
 *   - private keys: the body stops at the next PEM marker, so many markers without an END stay
 *     linear; a block without an END line is redacted by the unterminated rule.
 * New rules start with distinctive literals. The redaction performance test
 * (test/security/secrets-corpus.test.mjs) times adversarial 1 MiB inputs, and the
 * baseline-comparison test checks that no secret the accepted rules removed survives.
 * The redaction performance test (test/security/secrets-corpus.test.mjs) times every pattern on
 * adversarial 1 MB inputs.
 */

/** Characters of a key or identifier run (generic and entropy assignment keys). */
const KEY = 'A-Za-z0-9_.-';

export const SECRET_PATTERNS = Object.freeze([
  // --- Cloud service-account JSON: the whole "private_key" string value (before the PEM rule, so
  //     a JSON-escaped key is removed in one piece). "private_key_id" is covered by the generic rule.
  { id: 'gcp-service-account-key', re: /("private_key"\s{0,8}:\s{0,8}")[^"]{1,16384}(?=")/g, keepGroup: 1 },
  // --- PEM private keys (RSA, EC, DSA, OpenSSH, PKCS#8, encrypted, PGP block). The body may not
  //     contain another PEM marker; an unterminated block (for example a truncated read) is
  //     redacted by the next rule from its BEGIN line to the end of the key-shaped text.
  {
    id: 'private-key-block',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:(?!-----(?:BEGIN|END) )[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  { id: 'private-key-unterminated', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[A-Za-z0-9+/=\s:,.\\-]*/g },
  // --- PuTTY private key file: the private lines that follow "Private-Lines: N".
  { id: 'putty-private-key', re: /(Private-Lines: \d{1,4}\r?\n)[A-Za-z0-9+/=\r\n]{1,65536}/g, keepGroup: 1 },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  // --- Slack incoming-webhook and workflow URLs: keep the host and path prefix, redact the rest.
  { id: 'slack-webhook-url', re: /(https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/)[A-Za-z0-9_/-]{20,200}/g, keepGroup: 1 },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'openai-style-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  // --- Stripe-style secret and restricted keys, and webhook signing secrets (publishable pk_ keys
  //     are public and are not redacted).
  { id: 'stripe-key', re: /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,247}|whsec_[A-Za-z0-9]{24,128})\b/g },
  // --- Registry tokens: npm, PyPI (macaroon), Docker Hub personal access tokens.
  { id: 'npm-token', re: /\bnpm_[A-Za-z0-9]{36}\b/g },
  { id: 'pypi-token', re: /\bpypi-AgE[A-Za-z0-9_-]{50,2000}/g },
  { id: 'docker-pat', re: /\bdckr_pat_[A-Za-z0-9_-]{20,128}/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // One start per run of segment characters; the guard checks once that the run is followed by the
  // payload and signature, and the run's prefix before the token is kept (group 1).
  {
    id: 'jwt',
    re: /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b)([A-Za-z0-9_-]*?)\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    keepGroup: 1,
  },
  { id: 'bearer-token', re: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, keepGroup: 1 },
  // --- Azure storage and Service Bus connection strings, and SAS signatures.
  { id: 'azure-connection-string', re: /\b((?:AccountKey|SharedAccessKey)=)[A-Za-z0-9+/]{20,128}={0,2}/g, keepGroup: 1 },
  { id: 'azure-sas-signature', re: /([?&;]sig=)[A-Za-z0-9%+/=]{16,256}/gi, keepGroup: 1 },
  // URL user-info credentials (also the .git-credentials shape). Anchored on "://" (checked first,
  // so the scheme lookbehind runs only there); the scheme is left in place.
  { id: 'url-credentials', re: /(?=:\/\/)(?<=\b[a-z][a-z0-9+.-]*)(:\/\/)[^\s/:@]+:[^\s/@]+@/gi, keepGroup: 1 },
  // --- .pgpass lines: hostname:port:database:username:password (the password is redacted).
  { id: 'pgpass-line', re: /^([^\s:#][^\s:]{0,253}:(?:\d{1,5}|\*):[^\s:]{1,256}:[^\s:]{1,256}:)(\S{1,512})$/gm, keepGroup: 1 },
  {
    id: 'generic-assignment',
    // key = value / key: value / "key": "value" for secret-looking keys; value >= 8 non-space chars.
    // One start per key run (lookbehind); the lookahead requires a keyword anywhere in the run.
    re: new RegExp(
      `(?<![${KEY}])((?=[${KEY}]*?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth))[${KEY}]+["']?\\s*[:=]\\s*["']?)([^\\s"',;]{8,})`,
      'gi',
    ),
    keepGroup: 1,
  },
]);

/**
 * Encoded copies of known formats (H04). A run of base64 (standard or URL-safe) or hex characters
 * is decoded and, when the decoded text contains a known-format secret (any SECRET_PATTERNS rule),
 * the whole encoded run is redacted. Runs are bounded below (shorter runs cannot hold a known
 * format) and each run is decoded once: double encodings, partial runs and secrets split across
 * runs are not detected.
 */
export const ENCODED_PATTERNS = Object.freeze([
  { id: 'encoded-base64', encoding: /** @type {const} */ ('base64'), re: /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_-]{24,}={0,2}/g },
  { id: 'encoded-hex', encoding: /** @type {const} */ ('hex'), re: /(?<![0-9A-Fa-f])(?:[0-9A-Fa-f]{2}){16,}(?![0-9A-Fa-f])/g },
]);

/**
 * Optional high-entropy detection (H04), OFF by default: enabled only by an explicit
 * `{ entropy: true }` option. Applies to assignment contexts only (`key = value`, `key: value`,
 * `"key": "value"`) for keys that the generic rule does not already cover. A value is redacted
 * when it is long enough and its Shannon entropy reaches the threshold for its alphabet.
 */
export const ENTROPY_ASSIGNMENT = Object.freeze({
  id: 'entropy-assignment',
  re: new RegExp(`(?<![${KEY}])([A-Za-z_][${KEY}]{0,63}["']?\\s{0,8}[:=]\\s{0,8}["']?)([A-Za-z0-9+/=_.~-]{20,512})`, 'g'),
  /** bits per character, and minimum length, by value alphabet */
  thresholds: Object.freeze({ mixed: { bits: 4.0, minLength: 20 }, hex: { bits: 3.5, minLength: 32 } }),
  /** keys whose values are expected to be high-entropy but are not secrets (hashes, identifiers) */
  benignKey: /(?:hash|digest|checksum|integrity|sha\d*|md5|etag|uuid|guid|commit|revision)$/i,
  /** values that are hashes or paths, not secrets: "sha256:…", "sha512-…", "/path", "//host/…" */
  benignValue: /^(?:(?:sha\d+|md5)[-:]|\/)/i,
});
