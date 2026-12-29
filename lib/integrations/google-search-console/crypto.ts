import { base64Url, fromBase64Url } from "@/lib/agent/crypto";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const VERSION = "v1";
const IV_BYTES = 12;

function toBytes(value: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

function decodeKey(keyBase64: string): Uint8Array<ArrayBuffer> {
  const compact = keyBase64.trim();
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(compact);
  } catch {
    throw new Error("Encryption key is not valid base64");
  }
  if (bytes.byteLength !== 32) {
    throw new Error("Encryption key must be 32 bytes");
  }
  return toBytes(bytes);
}

async function importAesKey(
  keyBase64: string,
  usage: KeyUsage,
): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", decodeKey(keyBase64), "AES-GCM", false, [
    usage,
  ]);
}

/**
 * Encrypts a secret with AES-256-GCM. Output is `v1.<iv>.<ciphertext>` where
 * both parts are base64url and the GCM auth tag is part of the ciphertext.
 */
export async function encryptSecret(
  plaintext: string,
  keyBase64: string,
  aad: string,
): Promise<string> {
  const key = await importAesKey(keyBase64, "encrypt");
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(aad),
    },
    key,
    encoder.encode(plaintext),
  );
  return `${VERSION}.${base64Url(iv)}.${base64Url(new Uint8Array(ciphertext))}`;
}

/** Reverses `encryptSecret`. Throws on tampering, wrong key or wrong AAD. */
export async function decryptSecret(
  value: string,
  keyBase64: string,
  aad: string,
): Promise<string> {
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== VERSION) {
    throw new Error("Encrypted value is malformed");
  }
  const iv = toBytes(fromBase64Url(parts[1]));
  const ciphertext = toBytes(fromBase64Url(parts[2]));
  if (iv.byteLength !== IV_BYTES || ciphertext.byteLength === 0) {
    throw new Error("Encrypted value is malformed");
  }
  const key = await importAesKey(keyBase64, "decrypt");
  const plaintext = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: encoder.encode(aad),
    },
    key,
    ciphertext,
  );
  return decoder.decode(plaintext);
}
