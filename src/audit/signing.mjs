// @ts-check
/**
 * Local Ed25519 evidence signing (Phase 1B H06), built on node:crypto.
 *
 * Trust boundary: the key, the evidence and the ledger all live in the LOCAL trust boundary (the
 * producing machine and its account). A signature proves that the holder of the private key signed
 * the stated chain head and manifest digest; it does not prove that the content is true, and anyone
 * who controls the key can sign anything. Signing happens in a separate command, after a run is
 * sealed: the confined process that handles model output is never given access to the key.
 *
 * Private key material is only ever read from the key file, held as a KeyObject, and never
 * returned, printed, logged or written anywhere except the key file created by generateSigningKey.
 */
import { generateKeyPairSync, createPrivateKey, createPublicKey, sign, verify, createHash } from 'node:crypto';
import { writeFileSync, readFileSync, lstatSync, mkdirSync, existsSync, chmodSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PolicyError } from '../core/errors.mjs';
import { canonicalPath } from './evidence-location.mjs';

/** The default private key location: outside the default evidence root (~/.tantular-coder/runs). */
export function defaultPrivateKeyPath(home = os.homedir()) {
  return path.join(home, '.tantular-coder', 'keys', 'evidence-signing-ed25519.pem');
}

/** @param {string} home */
const defaultRunsRoot = (home) => path.join(home, '.tantular-coder', 'runs');

/**
 * The fingerprint of a public key: "sha256:" + hex SHA-256 of its DER SubjectPublicKeyInfo bytes.
 * @param {import('node:crypto').KeyObject} publicKey
 */
export function publicKeyFingerprint(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return `sha256:${createHash('sha256').update(der).digest('hex')}`;
}

/**
 * True when `child` is `parent` or lies inside it, compared by path components. The relative path is
 * outside only when it is absolute, exactly "..", or starts with ".." followed by the separator; a
 * descendant whose name merely begins with two dots (for example "..cache") is inside.
 * @param {string} parent @param {string} child
 */
export const isWithin = (parent, child) => {
  const rel = path.relative(parent, child);
  if (rel === '') return true;
  return !(path.isAbsolute(rel) || rel === '..' || rel.startsWith(`..${path.sep}`));
};

/** @param {unknown} e */
const errCode = (e) => /** @type {any} */ (e)?.code;

/**
 * Refuse a key or ledger location inside an evidence directory, the default evidence root, or a
 * repository working tree (a directory with a .git entry). Workspaces that are not repositories
 * cannot be recognised here; the operator must keep the key out of them (see the H06 report).
 * @param {string} file
 * @param {{ label: string, evidenceDirs?: string[], home?: string }} o
 * @returns {string} the canonical path
 */
export function assertProtectedLocation(file, o) {
  const rule = `${o.label}-location`;
  /** Resolve a path; any failure other than a missing tail is a location error (fail closed). @param {string} p */
  const resolve = (p) => {
    try {
      return canonicalPath(p);
    } catch (e) {
      throw new PolicyError(rule, `cannot inspect the ${o.label} location (${/** @type {any} */ (e)?.rule ?? errCode(e) ?? 'error'}); refusing to use it`);
    }
  };
  const target = resolve(file);
  const home = o.home ?? os.homedir();
  const runs = resolve(defaultRunsRoot(home));
  if (isWithin(runs, target)) throw new PolicyError(rule, `the ${o.label} must not be inside the default evidence root`);
  for (const ev of o.evidenceDirs ?? []) {
    if (isWithin(resolve(ev), target)) throw new PolicyError(rule, `the ${o.label} must not be inside an evidence directory`);
  }
  // Every EXISTING ancestor must be inspectable. A directory that does not exist yet (ENOENT) is
  // skipped, so a new key or ledger directory can be created under a permitted parent; any other
  // failure refuses the location before anything is read or written.
  for (let dir = path.dirname(target); ; dir = path.dirname(dir)) {
    let exists = true;
    try {
      lstatSync(dir);
    } catch (e) {
      if (errCode(e) !== 'ENOENT') throw new PolicyError(rule, `cannot inspect ${o.label} location ancestor ${dir} (${errCode(e) ?? 'error'}); refusing to use it`);
      exists = false;
    }
    if (exists) {
      /** @type {string[]} */
      let names;
      try {
        names = readdirSync(dir);
      } catch (e) {
        throw new PolicyError(rule, `cannot inspect ${o.label} location ancestor ${dir} (${errCode(e) ?? 'error'}); refusing to use it`);
      }
      if (names.includes('.git')) throw new PolicyError(rule, `the ${o.label} must not be inside a repository working tree`);
      if (names.includes('events.jsonl') || names.includes('manifest.json')) throw new PolicyError(rule, `the ${o.label} must not be inside an evidence directory`);
    }
    if (dir === path.dirname(dir)) break;
  }
  return target;
}

/**
 * Create the parent directory (mode 0700) if needed and check that it is a directory owned by the
 * current user that only that user can write.
 * @param {string} dir @param {string} label
 */
function prepareParent(dir, label) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new PolicyError(`${label}-location`, `the ${label} directory must be a real directory`);
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new PolicyError(`${label}-location`, `the ${label} directory is owned by another user`);
  if ((st.mode & 0o022) !== 0) throw new PolicyError(`${label}-location`, `the ${label} directory is writable by other users`);
}

/**
 * Generate an Ed25519 key pair. The private key is written to `privateKeyPath` (PKCS#8 PEM, mode
 * 0600, created exclusively) and the public key next to it as `<file>.pub` (SPKI PEM, mode 0644).
 * @param {{ privateKeyPath: string, home?: string }} o
 * @returns {{ privateKeyPath: string, publicKeyPath: string, fingerprint: string }}
 */
export function generateSigningKey(o) {
  const target = assertProtectedLocation(o.privateKeyPath, { label: 'signing-key', home: o.home });
  prepareParent(path.dirname(target), 'signing-key');
  const publicPath = `${target}.pub`;
  if (existsSync(target) || existsSync(publicPath)) throw new PolicyError('signing-key-exists', 'a key already exists at that location; it is never overwritten');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(target, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  chmodSync(target, 0o600);
  writeFileSync(publicPath, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644, flag: 'wx' });
  return { privateKeyPath: target, publicKeyPath: publicPath, fingerprint: publicKeyFingerprint(publicKey) };
}

/**
 * Load a private signing key after checking its file: a regular file (not a link) owned by the
 * current user with no group or other permission bits (0600 or stricter), outside evidence
 * directories and repositories. Errors never include key material.
 * @param {string} file
 * @param {{ evidenceDirs?: string[], home?: string }} [o]
 * @returns {{ privateKey: import('node:crypto').KeyObject, publicKey: import('node:crypto').KeyObject, fingerprint: string }}
 */
export function loadPrivateKey(file, o = {}) {
  // The path AS GIVEN must not be a symbolic link (the location check below resolves links).
  try {
    if (lstatSync(path.resolve(file)).isSymbolicLink()) throw new PolicyError('signing-key-insecure', 'the private key must be a regular file, not a link');
  } catch (e) {
    if (e instanceof PolicyError) throw e;
  }
  const target = assertProtectedLocation(file, { label: 'signing-key', evidenceDirs: o.evidenceDirs, home: o.home });
  let st;
  try {
    st = lstatSync(target);
  } catch {
    throw new PolicyError('signing-key-missing', 'the private key file does not exist');
  }
  if (st.isSymbolicLink() || !st.isFile()) throw new PolicyError('signing-key-insecure', 'the private key must be a regular file, not a link');
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) throw new PolicyError('signing-key-insecure', 'the private key file is owned by another user');
  if ((st.mode & 0o077) !== 0) throw new PolicyError('signing-key-insecure', 'the private key file must have mode 0600 (no group or other permissions)');
  let privateKey;
  try {
    privateKey = createPrivateKey(readFileSync(target));
  } catch {
    throw new PolicyError('signing-key-invalid', 'the private key file is not a readable PEM private key');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new PolicyError('signing-key-invalid', 'the private key is not an Ed25519 key');
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey, fingerprint: publicKeyFingerprint(publicKey) };
}

/**
 * Load a caller-supplied public key (SPKI PEM).
 * @param {string} file
 * @returns {{ publicKey: import('node:crypto').KeyObject, fingerprint: string }}
 */
export function loadPublicKey(file) {
  let publicKey;
  try {
    const text = readFileSync(file, 'utf8');
    if (/PRIVATE KEY/.test(text)) throw new PolicyError('public-key-invalid', 'a private key was supplied where a public key is expected; it was not used');
    publicKey = createPublicKey(text);
  } catch (e) {
    if (e instanceof PolicyError) throw e;
    throw new PolicyError('public-key-invalid', 'the public key file is not a readable PEM public key');
  }
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new PolicyError('public-key-invalid', 'the public key is not an Ed25519 key');
  return { publicKey, fingerprint: publicKeyFingerprint(publicKey) };
}

/**
 * @param {import('node:crypto').KeyObject} privateKey @param {string} bytes UTF-8 text to sign
 * @returns {string} base64 signature
 */
export function signText(privateKey, bytes) {
  return sign(null, Buffer.from(bytes, 'utf8'), privateKey).toString('base64');
}

/**
 * @param {import('node:crypto').KeyObject} publicKey @param {string} bytes @param {unknown} signature base64
 */
export function verifyText(publicKey, bytes, signature) {
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) return false;
  try {
    return verify(null, Buffer.from(bytes, 'utf8'), publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}
