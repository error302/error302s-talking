import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { ConnectConfig } from "./config.js";

/** Cryptographically secure six-digit OTP. Never Math.random. */
export function generateOtp(): string {
  return String(randomInt(100000, 1000000));
}

export function otpDigest(cfg: ConnectConfig, challengeId: string, code: string): string {
  return createHmac("sha256", cfg.otpSecret).update(`${challengeId}:${code}`).digest("hex");
}

export function otpMatches(cfg: ConnectConfig, challengeId: string, code: string, expectedHex: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actual = Buffer.from(otpDigest(cfg, challengeId, code), "hex");
  const expected = Buffer.from(expectedHex, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Keyed fingerprint for rate-limit keys and logs (never store the raw value). */
export function fingerprint(cfg: ConnectConfig, scope: string, value: string): string {
  return createHmac("sha256", cfg.otpSecret).update(`${scope}:${value}`).digest("hex").slice(0, 32);
}

/** AES-256-GCM encryption of queued message payloads at rest. Format: iv.ciphertext.tag (base64url). */
export function encryptPayload(cfg: ConnectConfig, plaintext: string): string {
  const key = Buffer.from(cfg.encryptionKeyHex, "hex");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, ct, tag].map((b) => b.toString("base64url")).join(".");
}

export function decryptPayload(cfg: ConnectConfig, stored: string): string {
  const key = Buffer.from(cfg.encryptionKeyHex, "hex");
  const [ivB, ctB, tagB] = stored.split(".");
  if (!ivB || !ctB || !tagB) throw new Error("Malformed ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivB, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB, "base64url")), decipher.final()]).toString("utf8");
}

export function constantEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
