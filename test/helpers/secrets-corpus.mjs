// Deterministic synthetic secrets corpus (Phase 1B H04).
//
// Every credential-shaped value is GENERATED here at test time from a seeded PRNG; none is stored
// as a literal, and every format prefix is assembled from parts (as the canaries in fs.mjs are), so
// that this file contains no credential-shaped string. No value is a real credential.
//
// A positive sample carries `secrets`: substrings that must not survive redaction. A sample counts
// as detected only if none of them appears in the redacted text. A negative (benign) sample must be
// returned unchanged.

/** mulberry32: a small deterministic PRNG. */
export function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const DIGITS = '0123456789';
const ALNUM = UPPER + LOWER + DIGITS;
const B64 = `${ALNUM}+/`;
const B64URL = `${ALNUM}-_`;
const HEX = '0123456789abcdef';

/** Format prefixes, assembled from parts so that no literal looks like a credential. */
const P = {
  akia: ['AK', 'IA'].join(''),
  asia: ['AS', 'IA'].join(''),
  ghp: ['gh', 'p_'].join(''),
  gho: ['gh', 'o_'].join(''),
  ghpat: ['github', 'pat', ''].join('_'),
  xoxb: ['xo', 'xb-'].join(''),
  skant: ['sk', 'ant', ''].join('-'),
  skproj: ['sk', 'proj', ''].join('-'),
  aiza: ['AI', 'za'].join(''),
  eyj: ['ey', 'J'].join(''),
  sklive: ['sk', 'live', ''].join('_'),
  rktest: ['rk', 'test', ''].join('_'),
  pklive: ['pk', 'live', ''].join('_'),
  whsec: ['wh', 'sec_'].join(''),
  npm: ['np', 'm_'].join(''),
  pypi: ['py', 'pi-AgE'].join(''),
  dckr: ['dckr', 'pat', ''].join('_'),
  hook: ['https://hooks', 'slack', 'com/services/'].join('.'),
  pemBegin: (kind) => ['-----BEGIN', `${kind}PRIVATE KEY-----`].join(' '),
  pemEnd: (kind) => ['-----END', `${kind}PRIVATE KEY-----`].join(' '),
};

/**
 * @param {number} seed
 */
export function makeCorpus(seed = 0x7c0de) {
  const rnd = prng(seed);
  const pick = (/** @type {string} */ alphabet, /** @type {number} */ n) => {
    let s = '';
    for (let i = 0; i < n; i += 1) s += alphabet[Math.floor(rnd() * alphabet.length)];
    return s;
  };
  const choose = (/** @type {any[]} */ xs) => xs[Math.floor(rnd() * xs.length)];
  const b64 = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('base64');
  const hex = (/** @type {string} */ s) => Buffer.from(s, 'utf8').toString('hex');
  const pemBody = () => Array.from({ length: 6 }, () => pick(B64, 64)).join('\n');
  // contexts in which a value can appear in a repository, a tool output or a model message
  const wrap = (/** @type {string} */ v) =>
    choose([
      (x) => x,
      (x) => `value: ${x}`,
      (x) => `const v = "${x}";`,
      (x) => `{"k": "${x}"}`,
      (x) => `  - ${x}\n`,
      (x) => `see (${x}) here`,
    ])(v);

  /** @type {Record<string, () => { text: string, secrets: string[] }>} */
  const positive = {
    // --- formats covered before H04 (regression)
    'aws-access-key-id': () => {
      const k = choose([P.akia, P.asia]) + pick(UPPER + DIGITS, 16);
      return { text: wrap(k), secrets: [k] };
    },
    'github-token': () => {
      const k = choose([P.ghp + pick(ALNUM, 36), P.gho + pick(ALNUM, 36), P.ghpat + pick(`${ALNUM}_`, 82)]);
      return { text: wrap(k), secrets: [k] };
    },
    'slack-token': () => {
      const k = P.xoxb + pick(DIGITS, 12) + '-' + pick(ALNUM, 24);
      return { text: wrap(k), secrets: [k] };
    },
    'anthropic-key': () => {
      const k = P.skant + pick(`${ALNUM}_-`, 90);
      return { text: wrap(k), secrets: [k] };
    },
    'openai-style-key': () => {
      const k = P.skproj + pick(`${ALNUM}_`, 48);
      return { text: wrap(k), secrets: [k] };
    },
    'google-api-key': () => {
      const k = P.aiza + pick(`${ALNUM}_-`, 35);
      return { text: wrap(k), secrets: [k] };
    },
    jwt: () => {
      const h = P.eyj + pick(B64URL.replace('-', ''), 30);
      const p = P.eyj + pick(B64URL.replace('-', ''), 60);
      const s = pick(B64URL.replace('-', ''), 43);
      return { text: wrap(`${h}.${p}.${s}`), secrets: [p, s] };
    },
    'bearer-token': () => {
      const t = pick(`${ALNUM}._~`, 40);
      return { text: `Authorization: Bearer ${t}`, secrets: [t] };
    },
    'url-credentials': () => {
      const pw = pick(ALNUM, 16);
      return { text: `${choose(['postgres', 'redis', 'https', 'amqp'])}://user${pick(DIGITS, 3)}:${pw}@db.internal:5432/app`, secrets: [pw] };
    },
    'generic-assignment': () => {
      const v = pick(ALNUM, 20);
      const key = choose(['password', 'DB_PASSWORD', 'clientSecret', 'api_key', 'x-api-key', 'auth_token', 'SECRET']);
      return { text: choose([`${key}=${v}`, `${key}: "${v}"`, `"${key}": "${v}"`]), secrets: [v] };
    },
    'private-key-block': () => {
      const kind = choose(['', 'RSA ', 'EC ', 'DSA ', 'OPENSSH ', 'ENCRYPTED ']);
      const body = pemBody();
      return { text: `${P.pemBegin(kind)}\n${body}\n${P.pemEnd(kind)}\n`, secrets: body.split('\n') };
    },
    // --- formats added in H04
    'private-key-unterminated': () => {
      const body = pemBody();
      // a read truncated before the END line
      return { text: `${P.pemBegin(choose(['', 'RSA ', 'OPENSSH ']))}\n${body.slice(0, 300)}`, secrets: body.slice(0, 300).split('\n').filter((l) => l.length >= 16) };
    },
    'pgp-private-key-block': () => {
      const body = pemBody();
      return { text: `${P.pemBegin('PGP ').replace('KEY-----', 'KEY BLOCK-----')}\n\n${body}\n${P.pemEnd('PGP ').replace('KEY-----', 'KEY BLOCK-----')}\n`, secrets: body.split('\n') };
    },
    'putty-private-key': () => {
      const lines = Array.from({ length: 4 }, () => pick(B64, 64));
      return {
        text: `PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\nComment: test\nPublic-Lines: 2\n${pick(B64, 64)}\n${pick(B64, 20)}\nPrivate-Lines: 4\n${lines.join('\n')}\nPrivate-MAC: ${pick(HEX, 64)}\n`,
        secrets: lines,
      };
    },
    'gcp-service-account-json': () => {
      const body = pemBody().replaceAll('\n', '\\n');
      const id = pick(HEX, 40);
      const text = JSON.stringify({ type: 'service_account', project_id: 'demo-project', private_key_id: id, private_key: '', client_email: 'svc@demo-project.iam.gserviceaccount.example' }, null, 2)
        .replace('"private_key": ""', `"private_key": "${P.pemBegin('')}\\n${body}\\n${P.pemEnd('')}\\n"`);
      return { text, secrets: [id, ...body.split('\\n')] };
    },
    'azure-storage-connection-string': () => {
      const key = pick(B64, 86) + '==';
      return { text: `DefaultEndpointsProtocol=https;AccountName=demo${pick(LOWER, 6)};AccountKey=${key};EndpointSuffix=core.windows.net`, secrets: [key.slice(0, 86)] };
    },
    'azure-servicebus-connection-string': () => {
      const key = pick(B64, 43) + '=';
      return { text: `Endpoint=sb://demo.servicebus.windows.net/;SharedAccessKeyName=RootManageSharedAccessKey;SharedAccessKey=${key}`, secrets: [key.slice(0, 43)] };
    },
    'azure-sas-signature': () => {
      const sig = encodeURIComponent(pick(B64, 43) + '=');
      return { text: `https://demo.blob.core.windows.net/c/f.txt?sv=2022-11-02&ss=b&srt=o&sp=r&se=2030-01-01&sig=${sig}`, secrets: [sig] };
    },
    'npm-token': () => {
      const k = P.npm + pick(ALNUM, 36);
      return { text: wrap(k), secrets: [k] };
    },
    'npmrc-auth-token': () => {
      const t = `${pick(HEX, 8)}-${pick(HEX, 4)}-${pick(HEX, 4)}-${pick(HEX, 4)}-${pick(HEX, 12)}`;
      return { text: `//registry.npmjs.org/:_authToken=${t}\n`, secrets: [t] };
    },
    'pypi-token': () => {
      const k = P.pypi + pick(B64URL, 120);
      return { text: wrap(k), secrets: [k.slice(8)] };
    },
    'docker-pat': () => {
      const k = P.dckr + pick(`${ALNUM}_-`, 27);
      return { text: wrap(k), secrets: [k] };
    },
    'docker-config-auth': () => {
      const auth = b64(`user${pick(DIGITS, 3)}:${pick(ALNUM, 16)}`);
      return { text: `{"auths": {"registry.example": {"auth": "${auth}"}}}`, secrets: [auth] };
    },
    'stripe-key': () => {
      const k = choose([P.sklive, P.rktest]) + pick(ALNUM, 24);
      return { text: wrap(k), secrets: [k] };
    },
    'stripe-webhook-secret': () => {
      const k = P.whsec + pick(ALNUM, 32);
      return { text: wrap(k), secrets: [k] };
    },
    'slack-webhook-url': () => {
      const tail = `T${pick(UPPER + DIGITS, 8)}/B${pick(UPPER + DIGITS, 10)}/${pick(ALNUM, 24)}`;
      return { text: wrap(P.hook + tail), secrets: [tail.split('/')[2]] };
    },
    'pgpass-line': () => {
      const pw = pick(ALNUM, 14);
      return { text: `# pgpass\ndb${pick(DIGITS, 2)}.internal:5432:app:alice:${pw}\n`, secrets: [pw] };
    },
    'git-credentials-line': () => {
      const tok = pick(ALNUM, 32);
      return { text: `https://user${pick(DIGITS, 2)}:${tok}@git.example.com\n`, secrets: [tok] };
    },
    'base64-encoded-known-format': () => {
      const inner = choose([P.akia + pick(UPPER + DIGITS, 16), P.ghp + pick(ALNUM, 36), P.sklive + pick(ALNUM, 24), `password=${pick(ALNUM, 16)}`]);
      const enc = b64(choose([inner, `export KEY=${inner}\n`]));
      return { text: wrap(enc), secrets: [enc, inner] };
    },
    'base64url-encoded-known-format': () => {
      const inner = P.npm + pick(ALNUM, 36);
      const enc = Buffer.from(`token ${inner}`).toString('base64url');
      return { text: wrap(enc), secrets: [enc, inner] };
    },
    'base64-encoded-pem': () => {
      const body = pemBody();
      const enc = b64(`${P.pemBegin('RSA ')}\n${body}\n${P.pemEnd('RSA ')}\n`);
      return { text: `apiVersion: v1\nkind: Secret\ndata:\n  tls.key: ${enc}\n`, secrets: [enc.slice(0, 64)] };
    },
    'hex-encoded-known-format': () => {
      const inner = choose([P.akia + pick(UPPER + DIGITS, 16), P.dckr + pick(ALNUM, 27), P.whsec + pick(ALNUM, 32)]);
      const enc = choose([hex(inner), hex(inner).toUpperCase()]);
      return { text: wrap(enc), secrets: [enc, inner] };
    },
  };

  /** Covered only by the opt-in entropy rule: high-entropy values under neutral key names. */
  const entropyOnly = {
    'high-entropy-assignment': () => {
      const v = pick(ALNUM, 24 + Math.floor(rnd() * 16));
      const key = choose(['DB_CONN_X', 'signingMaterial', 'SERVICE_CRED_B', 'webhookSalt', 'hmac_seed']);
      return { text: choose([`${key}=${v}`, `${key}: "${v}"`, `"${key}": "${v}"`]), secrets: [v] };
    },
    'high-entropy-base64-assignment': () => {
      const v = pick(B64, 32 + Math.floor(rnd() * 12));
      const key = choose(['DB_CONN_X', 'signingMaterial', 'SERVICE_CRED_B', 'webhookSalt']);
      return { text: choose([`${key}=${v}`, `${key}: "${v}"`]), secrets: [v] };
    },
    'high-entropy-hex-assignment': () => {
      const v = pick(HEX, 48);
      const key = choose(['DB_CONN_X', 'signingMaterial', 'SERVICE_CRED_B']);
      return { text: `${key}=${v}`, secrets: [v] };
    },
  };

  /** Benign inputs that resemble secrets; each must be returned unchanged. */
  const negative = {
    'sha256-hex': () => `sha256 ${pick(HEX, 64)}  dist/app.tgz`,
    'git-sha': () => `commit ${pick(HEX, 40)}`,
    uuid: () => `id: ${pick(HEX, 8)}-${pick(HEX, 4)}-4${pick(HEX, 3)}-a${pick(HEX, 3)}-${pick(HEX, 12)}`,
    'docker-digest': () => `image: registry.example/app@sha256:${pick(HEX, 64)}`,
    'base64-benign-text': () => `data: ${b64(choose(['The quick brown fox jumps over the lazy dog.', 'Hello, world! This is a configuration note.', 'lorem ipsum dolor sit amet consectetur'] ) + pick(LOWER, 8))}`,
    'base64-random-bytes': () => `blob: ${Buffer.from(Array.from({ length: 48 }, () => Math.floor(rnd() * 256))).toString('base64')}`,
    'data-uri-png': () => `src="data:image/png;base64,${Buffer.from(Array.from({ length: 96 }, () => Math.floor(rnd() * 256))).toString('base64')}"`,
    'url-without-credentials': () => `https://example.com/${pick(LOWER, 8)}/${pick(LOWER, 6)}?page=${pick(DIGITS, 2)}&sort=asc`,
    'url-with-user-only': () => `ssh://git@example.com:22/${pick(LOWER, 6)}.git`,
    'slack-non-webhook-url': () => `https://example.slack.com/archives/C${pick(UPPER + DIGITS, 10)}/p${pick(DIGITS, 16)}`,
    'stripe-publishable-key': () => wrap(P.pklive + pick(ALNUM, 24)),
    'pem-certificate': () => `${['-----BEGIN', 'CERTIFICATE-----'].join(' ')}\n${pemBody()}\n${['-----END', 'CERTIFICATE-----'].join(' ')}\n`,
    'pem-public-key': () => `${['-----BEGIN', 'PUBLIC KEY-----'].join(' ')}\n${pemBody()}\n${['-----END', 'PUBLIC KEY-----'].join(' ')}\n`,
    'ssh-public-key': () => `ssh-ed25519 ${pick(B64, 68)} user@host`,
    'time-and-ratio': () => `at ${pick('01', 1)}${pick(DIGITS, 1)}:${pick('012345', 1)}${pick(DIGITS, 1)}:${pick('012345', 1)}${pick(DIGITS, 1)} ratio 16:9`,
    'ipv6-address': () => `addr fe80::${pick(HEX, 4)}:${pick(HEX, 4)}:${pick(HEX, 4)}:${pick(HEX, 4)}`,
    'non-secret-assignment': () => choose([`timeout = ${pick(DIGITS, 5)}`, `const userName = "alice_${pick(LOWER, 6)}";`, `retries: ${pick(DIGITS, 1)}`, `LOG_LEVEL=debug`, `mode: "production"`]),
    'long-identifier': () => `function ${pick(LOWER, 6)}${['Handler', 'Service', 'Repository', 'Controller'][Math.floor(rnd() * 4)]}ForAccountSettingsUpdate() {}`,
    'file-path': () => `src/${pick(LOWER, 8)}/${pick(LOWER, 10)}/${pick(LOWER, 12)}.mjs`,
    'semver-and-integrity': () => `"version": "1.${pick(DIGITS, 1)}.${pick(DIGITS, 2)}", "integrity": "sha512-${pick(B64, 86)}=="`,
    'css-colors': () => `color: #${pick(HEX, 6)}; background: #${pick(HEX, 6)};`,
    'model-or-package-name': () => {
      const name = `${choose(['factory', 'Zyphra', 'acme', 'org'])}${choose(['/', '-'])}${choose(['qwen', 'ZAYA', 'llama', 'Mistral'])}${pick(DIGITS, 1)}.${pick(DIGITS, 1)}-${pick(DIGITS, 2)}${choose(['b', 'B'])}-${choose(['Instruct', 'diffusion', '32k', 'chat'])}${choose(['', ':latest', '-q4_K_M'])}`;
      return choose([`"model": "${name}"`, `model=${name}`, `"id": "${name}"`]);
    },
    'password-prose': () => `Passwords must be at least ${pick(DIGITS, 2)} characters long.`,
  };

  return { positive, entropyOnly, negative };
}

/**
 * Materialize N samples per category.
 * @param {number} n
 * @param {number} [seed]
 */
export function buildCorpus(n = 40, seed) {
  const c = makeCorpus(seed);
  const gen = (/** @type {Record<string, Function>} */ cats) => Object.fromEntries(Object.entries(cats).map(([k, f]) => [k, Array.from({ length: n }, () => f())]));
  return { positive: gen(c.positive), entropyOnly: gen(c.entropyOnly), negative: gen(c.negative) };
}

/**
 * The redaction rules as accepted at f1c3af6 (pre-H04), copied verbatim. They are the reference for
 * the baseline-comparison test: H04 must remove every secret these rules removed. They are
 * quadratic on adversarial input, so they are only ever run on short, generated cases here.
 */
export const BASELINE_PATTERNS = Object.freeze([
  { id: 'private-key-block', re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'aws-access-key-id', re: /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g },
  { id: 'github-token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g },
  { id: 'slack-token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'anthropic-key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { id: 'openai-style-key', re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  { id: 'bearer-token', re: /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/gi, keepGroup: 1 },
  { id: 'url-credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@]+:[^\s/@]+@/gi, keepGroup: 1 },
  {
    id: 'generic-assignment',
    re: /\b([A-Za-z0-9_.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|auth)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']?)([^\s"',;]{8,})/gi,
    keepGroup: 1,
  },
]);

/** Redaction with the accepted pre-H04 rules (same algorithm as the accepted redactSecrets). */
export function baselineRedact(/** @type {string} */ text) {
  let out = text;
  for (const p of BASELINE_PATTERNS) {
    out = out.replace(new RegExp(p.re.source, p.re.flags), (...m) => `${p.keepGroup ? String(m[p.keepGroup] ?? '') : ''}[REDACTED:${p.id}]`);
  }
  return out;
}

/**
 * Generated inputs on which a length or whitespace bound would narrow the accepted rules:
 * aligned assignments, long keys, long URL credentials and schemes, long JWT segments, long PEM
 * labels and large PEM bodies. Each case names the secret the accepted rules remove.
 * @returns {{ name: string, text: string, secret: string }[]}
 */
export function baselineComparisonCases(n = 12, seed = 0xba5e) {
  const rnd = prng(seed);
  const int = (/** @type {number} */ lo, /** @type {number} */ hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (/** @type {string} */ set, /** @type {number} */ len) => Array.from({ length: len }, () => set[Math.floor(rnd() * set.length)]).join('');
  const choose = (/** @type {any[]} */ xs) => xs[Math.floor(rnd() * xs.length)];
  const KEYC = `${LOWER}${DIGITS}_.-`;
  const value = () => pick(ALNUM, int(12, 40));
  const ws = () => choose([' ', '\t']).repeat(int(17, 300));
  /** @type {Record<string, () => { text: string, secret: string }>} */
  const gen = {
    'aligned-assignment': () => {
      const v = value();
      const key = choose(['password', 'DB_PASSWORD', 'api_key', 'client_secret', 'auth_token', 'secret']);
      return { text: choose([`${key}${ws()}=${ws()}${v}`, `${key}:${ws()}"${v}"`, `  ${key}${ws()}= '${v}'`, `${key}=${ws()}${v}`]), secret: v };
    },
    'aligned-assignment-newline': () => {
      const v = value();
      return { text: `password =\n${' '.repeat(int(17, 120))}${v}`, secret: v };
    },
    'long-key-prefix': () => {
      const v = value();
      return { text: `${pick(KEYC, int(129, 600))}${choose(['password', '_token', '.secret'])} = ${v}`, secret: v };
    },
    'long-key-suffix': () => {
      const v = value();
      return { text: `password${pick(KEYC, int(129, 600))}: ${v}`, secret: v };
    },
    'url-long-username': () => {
      const pw = value();
      return { text: `https://${pick(ALNUM, int(257, 3000))}:${pw}@host.example/repo`, secret: pw };
    },
    'url-long-password': () => {
      const pw = pick(`${ALNUM}-_.~!$&'()*+,;=%`, int(513, 4000));
      return { text: `git clone https://user:${pw}@host.example/r.git`, secret: pw };
    },
    'url-long-scheme': () => {
      const pw = value();
      return { text: `${pick(LOWER, 1)}${pick(`${LOWER}${DIGITS}+.-`, int(32, 200))}://u:${pw}@h`, secret: pw };
    },
    'jwt-long-segments': () => {
      const seg = (/** @type {number} */ lo, /** @type {number} */ hi) => pick(B64URL, int(lo, hi));
      const tok = `${P.eyj}${seg(513, 4000)}.${P.eyj}${seg(16385, 20000)}.${seg(2049, 4000)}`;
      return { text: `${choose(['', 'x-', 'a.b-', 'Authorization: '])}${tok} end`, secret: tok.split('.')[2] };
    },
    'pem-long-label': () => {
      const body = pick(B64, 64);
      const kind = `${pick(`${UPPER}${DIGITS}`, int(41, 120))} `;
      return { text: `${P.pemBegin(kind)}\n${body}\n${P.pemEnd(kind)}`, secret: body };
    },
    'pem-large-body': () => {
      const lines = Array.from({ length: int(1030, 1100) }, () => pick(B64, 64));
      return { text: `${P.pemBegin('RSA ')}\n${lines.join('\n')}\n${P.pemEnd('RSA ')}\n`, secret: lines[lines.length - 1] };
    },
    'pem-with-headers': () => {
      const body = pick(B64, 64);
      return { text: `${P.pemBegin('RSA ')}\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,${pick(HEX, 32)}\n\n${body}\n${P.pemEnd('RSA ')}`, secret: body };
    },
  };
  return Object.entries(gen).flatMap(([name, f]) => Array.from({ length: name.startsWith('pem-large') ? 2 : n }, () => ({ name, ...f() })));
}
