// @ts-check
/**
 * Paths that are never listed, read, searched or targeted by patch proposals.
 * Matching is case-insensitive (APFS and NTFS are case-insensitive by default).
 * PROTECTED PATH: changes require human review.
 */

/** Directory names denied anywhere in a path. */
const DENIED_SEGMENTS = new Set([
  '.git', '.hg', '.svn', '.ssh', '.gnupg', '.aws', '.azure', '.gcloud', '.kube', '.docker',
  'secrets', '.secrets', '.tantular-coder',
]);

/** Exact file names denied anywhere. */
const DENIED_NAMES = new Set([
  '.npmrc', '.pypirc', '.netrc', '_netrc', '.git-credentials', '.htpasswd', 'credentials', 'credentials.json',
  'service-account.json', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519', 'known_hosts', 'authorized_keys',
  '.bash_history', '.zsh_history', 'settings.local.json',
  // H04: further credential files (database, cloud CLI, registry, vault and app credential stores)
  '.pgpass', 'pgpass.conf', '.my.cnf', '.s3cfg', '.boto', '.dockercfg', '.vault-token', '.terraformrc',
  'terraform.rc', 'credentials.tfrc.json', 'application_default_credentials.json', 'credentials.yml.enc',
  'wallet.dat', 'kubeconfig',
]);

/** File-name regexes denied anywhere. */
const DENIED_NAME_PATTERNS = [
  { id: 'env-file', re: /^\.env(\..*)?$/ },
  { id: 'env-file', re: /^.*\.env$/ },
  { id: 'key-material', re: /\.(pem|key|p12|pfx|jks|keystore|p8|ppk|asc|gpg|kdbx)$/ },
  { id: 'ssh-key', re: /^id_(rsa|dsa|ecdsa|ed25519)(_sk)?(\.pub)?$/ },
  { id: 'service-account', re: /^service[-_]?account.*\.json$/ },
  { id: 'kubeconfig', re: /\.kubeconfig$/ },
  { id: 'keychain', re: /\.(keychain|keychain-db)$/ },
  { id: 'terraform-state', re: /\.tfstate(\.backup)?$/ },
  { id: 'tfvars', re: /\.tfvars(\.json)?$/ },
];

/**
 * @param {string} relPath POSIX-style path relative to the workspace root
 * @returns {string|null} the denial rule id, or null if not denied
 */
export function deniedPathRule(relPath) {
  if (typeof relPath !== 'string') return 'path-invalid';
  const segments = relPath.split('/').filter((s) => s !== '' && s !== '.');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i].toLowerCase();
    if (i < segments.length - 1 && DENIED_SEGMENTS.has(seg)) return `denied-directory:${seg}`;
    if (i === segments.length - 1) {
      if (DENIED_SEGMENTS.has(seg)) return `denied-directory:${seg}`;
      if (DENIED_NAMES.has(seg)) return `denied-file:${seg}`;
      for (const p of DENIED_NAME_PATTERNS) if (p.re.test(seg)) return `denied-pattern:${p.id}`;
    }
  }
  return null;
}
