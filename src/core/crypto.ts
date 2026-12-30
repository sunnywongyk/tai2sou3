export interface EncryptedVaultEnvelope {
  format: 'tai2sou3-e2e-vault-v1';
  alg: 'AES-GCM-256';
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  createdAt: string;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  sha256: string;
  /** 'ciphertext' hashes salt+iv+ciphertext (no plaintext leak); omitted on legacy v1 files. */
  hashScope?: 'ciphertext' | 'plaintext';
}

const PBKDF2_ITERATIONS = 150_000;

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const rawKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    rawKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function derivePinPbkdf2Hex(pin: string, saltHex: string, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const rawKey = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(`tai2sou3:pin:v5:${pin}`),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: new TextEncoder().encode(saltHex),
      iterations,
      hash: 'SHA-256',
    },
    rawKey,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function encryptVaultPayload(plaintextJson: string, passphrase: string): Promise<EncryptedVaultEnvelope> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error('加密密碼至少需要 4 個字元');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, PBKDF2_ITERATIONS);
  const encoded = new TextEncoder().encode(plaintextJson);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  const cipherBytes = new Uint8Array(cipherBuf);
  const saltB64 = bytesToBase64(salt);
  const ivB64 = bytesToBase64(iv);
  const ciphertextB64 = bytesToBase64(cipherBytes);
  // Hash only ciphertext envelope fields (never plaintext) so identical plaintexts remain indistinguishable;
  // AES-GCM 128-bit auth tag already guarantees plaintext authenticity & integrity.
  const checksum = await sha256Hex(`${saltB64}:${ivB64}:${ciphertextB64}`);

  return {
    format: 'tai2sou3-e2e-vault-v1',
    alg: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
    saltB64,
    ivB64,
    ciphertextB64,
    sha256: checksum,
    hashScope: 'ciphertext',
  };
}

export async function decryptVaultPayload(envelope: EncryptedVaultEnvelope, passphrase: string): Promise<string> {
  if (!envelope || envelope.format !== 'tai2sou3-e2e-vault-v1') {
    throw new Error('無效的睇數加密備份格式');
  }
  if (!passphrase) throw new Error('請輸入解密密碼');
  if (envelope.hashScope === 'ciphertext' && envelope.sha256) {
    const actualCipherHash = await sha256Hex(`${envelope.saltB64}:${envelope.ivB64}:${envelope.ciphertextB64}`);
    if (!constantTimeEquals(actualCipherHash, envelope.sha256)) {
      throw new Error('備份完整性校驗失敗（SHA-256 不符）');
    }
  }
  const salt = base64ToBytes(envelope.saltB64);
  const iv = base64ToBytes(envelope.ivB64);
  const ciphertext = base64ToBytes(envelope.ciphertextB64);
  const rawIterations = Number(envelope.iterations || PBKDF2_ITERATIONS);
  if (!Number.isInteger(rawIterations) || rawIterations < 10_000 || rawIterations > 2_000_000) {
    throw new Error('加密備份的 PBKDF2 參數異常，已拒絕解密以防安全風險');
  }
  const key = await deriveAesKey(passphrase, salt, rawIterations);
  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
  } catch {
    throw new Error('密碼錯誤或加密檔案已損毀');
  }
  const plaintext = new TextDecoder().decode(plainBuf);
  if (envelope.hashScope !== 'ciphertext' && envelope.sha256) {
    const actual = await sha256Hex(plaintext);
    if (!constantTimeEquals(actual, envelope.sha256)) {
      throw new Error('備份完整性校驗失敗（SHA-256 不符）');
    }
  }
  return plaintext;
}

export async function hashPin(
  pin: string,
  existingSalt?: string
): Promise<{ hash: string; salt: string; kdf: 'pbkdf2-v5' }> {
  const salt = existingSalt || bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const derived = await derivePinPbkdf2Hex(pin, salt, PBKDF2_ITERATIONS);
  return { hash: `pbkdf2-v5:${derived}`, salt, kdf: 'pbkdf2-v5' };
}

export async function verifyPin(
  pin: string,
  storedHash?: string,
  storedSalt?: string,
  storedKdf?: 'sha256-v4' | 'pbkdf2-v5'
): Promise<boolean> {
  if (!storedHash || !storedSalt) return false;
  if (storedHash.startsWith('pbkdf2-v5:') || storedKdf === 'pbkdf2-v5') {
    const expectedHex = storedHash.startsWith('pbkdf2-v5:') ? storedHash.slice('pbkdf2-v5:'.length) : storedHash;
    const derived = await derivePinPbkdf2Hex(pin, storedSalt, PBKDF2_ITERATIONS);
    return constantTimeEquals(derived, expectedHex);
  }
  // Backward compatibility for legacy v4 single-round SHA-256 PINs
  const legacyHash = await sha256Hex(`tai2sou3:pin:v4:${storedSalt}:${pin}`);
  return constantTimeEquals(legacyHash, storedHash);
}
