import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

/**
 * Canonical E.164 normalisation with libphonenumber-js.
 * 0712345678 / 0112345678 / 254712345678 / +254712345678 -> +254712345678
 * Equivalent input forms resolve to one canonical identity.
 */
export function normalizePhone(input: unknown, defaultCountry: CountryCode = "KE"): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (!raw || raw.length < 7 || raw.length > 32) return null;
  try {
    const parsed = parsePhoneNumberFromString(raw, defaultCountry);
    if (!parsed || !parsed.isValid()) return null;
    // Mobile numbers only for SMS OTP in v1: reject landlines/fixed.
    // libphonenumber-js labels some Nairobi landlines FIXED_LINE_OR_MOBILE,
    // so for Kenya also require the 7x/1x mobile ranges explicitly.
    const e164 = parsed.format("E.164");
    const type = parsed.getType();
    if (type && type !== "MOBILE" && type !== "FIXED_LINE_OR_MOBILE") return null;
    if (parsed.country === "KE" && !/^\+254(7|1)\d{8}$/.test(e164)) return null;
    return e164;
  } catch {
    return null;
  }
}

export function phoneCountry(e164: string): string {
  try {
    const parsed = parsePhoneNumberFromString(e164);
    return parsed?.country ?? "";
  } catch {
    return "";
  }
}

export function isSupportedDestination(e164: string, supported: string[]): boolean {
  const country = phoneCountry(e164);
  return supported.includes(country);
}

/** Mask a phone for logs/admin lists: +2547••• ••678 */
export function maskPhone(e164: string): string {
  if (e164.length <= 8) return "•••";
  return `${e164.slice(0, 5)}••• ••${e164.slice(-3)}`;
}

/** Estimate SMS segments. GSM-7: 160 chars single, 153/segment concatenated. */
export function estimateSegments(body: string): number {
  const gsm = /^[\x20-\x7E\n\r]*$/.test(body);
  const per = gsm ? 153 : 67;
  const single = gsm ? 160 : 70;
  if (body.length <= single) return 1;
  return Math.max(1, Math.ceil(body.length / per));
}

/** Format a national number for display while typing (KE grouping 07XX XXX XXX). */
export function formatNationalInput(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 10);
  return digits.replace(/(\d{4})(\d{3})(\d{0,3})/, (_m, a, b, c) => [a, b, c].filter(Boolean).join(" ")).trim();
}
