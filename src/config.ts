import { createHash, randomBytes } from "node:crypto";

export interface ConnectConfig {
  port: number;
  host: string;
  databaseUrl: string;
  otpSecret: string;
  encryptionKeyHex: string; // 64 hex chars
  adminToken: string;
  allowMock: boolean;
  supportedCountries: string[];
  globalDailyLimit: number;
  costPerSegmentCents: number;
  otpTtlSeconds: number;
  otpMaxAttempts: number;
  otpResendCooldownSeconds: number;
  messageRetentionDays: number;
  otpRetentionDays: number;
  isProduction: boolean;
  usingMemoryStore: boolean;
}

function envInt(name: string, fallback: number): number {
  const v = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

export function loadConfig(): ConnectConfig {
  const isProduction = process.env.NODE_ENV === "production";
  const otpSecret = process.env.E302_OTP_SECRET ?? "";
  const encryptionKeyHex = process.env.E302_ENCRYPTION_KEY ?? "";
  const databaseUrl = process.env.DATABASE_URL ?? "";

  // In tests we allow short secrets; in real runs they must be strong.
  const testLike = process.env.NODE_ENV === "test" || process.env.VITEST === "true";
  if (!testLike) {
    if (otpSecret.length < 32) throw new Error("E302_OTP_SECRET must be at least 32 characters. Refusing to start.");
    if (!/^[a-f0-9]{64}$/i.test(encryptionKeyHex)) throw new Error("E302_ENCRYPTION_KEY must be 64 hex characters (32 bytes). Refusing to start.");
  }
  const key = /^[a-f0-9]{64}$/i.test(encryptionKeyHex)
    ? encryptionKeyHex.toLowerCase()
    : createHash("sha256").update(encryptionKeyHex || otpSecret || "test-only").digest("hex");

  return {
    port: envInt("PORT", 3100),
    host: process.env.HOST ?? "127.0.0.1",
    databaseUrl,
    otpSecret: otpSecret || "test-otp-secret-not-for-production!!",
    encryptionKeyHex: key,
    adminToken: process.env.E302_ADMIN_TOKEN ?? "",
    // Mock delivery is never allowed in production, whatever the env says.
    allowMock: (process.env.E302_ALLOW_MOCK === "true") && !isProduction,
    supportedCountries: (process.env.E302_SUPPORTED_COUNTRIES ?? "KE").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean),
    globalDailyLimit: envInt("E302_GLOBAL_DAILY_LIMIT", 2000),
    costPerSegmentCents: envInt("E302_COST_PER_SEGMENT_CENTS", 30),
    otpTtlSeconds: envInt("E302_OTP_TTL_SECONDS", 300),
    otpMaxAttempts: envInt("E302_OTP_MAX_ATTEMPTS", 5),
    otpResendCooldownSeconds: envInt("E302_OTP_RESEND_COOLDOWN_SECONDS", 60),
    messageRetentionDays: envInt("E302_MESSAGE_RETENTION_DAYS", 90),
    otpRetentionDays: envInt("E302_OTP_RETENTION_DAYS", 30),
    isProduction,
    usingMemoryStore: !databaseUrl,
  };
}

/** Generate a one-time secret. Caller shows it once, stores only its hash. */
export function newSecret(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
