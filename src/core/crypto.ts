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
}

const PBKDF2_ITERATIONS = 150_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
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
  const checksum = await sha256Hex(plaintextJson);

  return {
    format: 'tai2sou3-e2e-vault-v1',
    alg: 'AES-GCM-256',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    createdAt: new Date().toISOString(),
    saltB64: bytesToBase64(salt),
    ivB64: bytesToBase64(iv),
    ciphertextB64: bytesToBase64(cipherBytes),
    sha256: checksum,
  };
}

export async function decryptVaultPayload(envelope: EncryptedVaultEnvelope, passphrase: string): Promise<string> {
  if (!envelope || envelope.format !== 'tai2sou3-e2e-vault-v1') {
    throw new Error('無效的睇數加密備份格式');
  }
  if (!passphrase) throw new Error('請輸入解密密碼');
  const salt = base64ToBytes(envelope.saltB64);
  const iv = base64ToBytes(envelope.ivB64);
  const ciphertext = base64ToBytes(envelope.ciphertextB64);
  const key = await deriveAesKey(passphrase, salt, envelope.iterations || PBKDF2_ITERATIONS);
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
  if (envelope.sha256) {
    const actual = await sha256Hex(plaintext);
    if (actual !== envelope.sha256) {
      throw new Error('備份完整性校驗失敗（SHA-256 不符）');
    }
  }
  return plaintext;
}

export async function hashPin(pin: string, existingSalt?: string): Promise<{ hash: string; salt: string }> {
  const salt = existingSalt || bytesToHex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await sha256Hex(`tai2sou3:pin:v4:${salt}:${pin}`);
  return { hash, salt };
}

export async function verifyPin(pin: string, storedHash?: string, storedSalt?: string): Promise<boolean> {
  if (!storedHash || !storedSalt) return false;
  const { hash } = await hashPin(pin, storedSalt);
  if (hash.length !== storedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) {
    diff |= hash.charCodeAt(i) ^ storedHash.charCodeAt(i);
  }
  return diff === 0;
}
