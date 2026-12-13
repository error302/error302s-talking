/**
 * Provider adapters. The delivery engine talks only to this interface.
 *  - AndroidGatewayProvider: the initial, real implementation (this repo's Android app).
 *  - MockProvider: automated tests ONLY. Blocked in production by config and by the API layer.
 *  - GsmModemProvider / DirectCarrierProvider: defined contracts for future authorised
 *    hardware/carrier links. No invented endpoints or credentials.
 */
import type { ConnectConfig } from "./config.js";
import type { MessageRow } from "./store.js";

export type ProviderKind = "android-gateway" | "mock" | "gsm-modem" | "direct-carrier";

export interface SmsProvider {
  kind: ProviderKind;
  /** True when this provider can accept a job right now. */
  available(): Promise<boolean>;
  /** Dispatch one message. Must never claim DELIVERED without a delivery report. */
  send(message: MessageRow, plaintextBody: string): Promise<{ providerRef: string }>;
}

export class MockProvider implements SmsProvider {
  kind = "mock" as const;
  constructor(private cfg: ConnectConfig) {}
  async available() { return this.cfg.allowMock; }
  async send(_m: MessageRow, _body: string): Promise<{ providerRef: string }> {
    if (!this.cfg.allowMock) throw new Error("MockProvider is disabled. It runs only in tests with e302_test_ keys.");
    return { providerRef: `mock-${Date.now()}` };
  }
}

/** Real path: jobs are claimed by the Android gateway over outbound HTTPS (see /v1/gateways/*). */
export class AndroidGatewayProvider implements SmsProvider {
  kind = "android-gateway" as const;
  constructor(private hasLiveGateway: () => Promise<boolean>) {}
  async available() { return this.hasLiveGateway(); }
  async send(_m: MessageRow, _body: string): Promise<{ providerRef: string }> {
    throw new Error("AndroidGatewayProvider dispatches via gateway job claims, not direct sends.");
  }
}

/** Future: authorised GSM modem bank attached to the worker host. Not enabled in v1. */
export class GsmModemProvider implements SmsProvider {
  kind = "gsm-modem" as const;
  async available() { return false; }
  async send(_m: MessageRow, _body: string): Promise<{ providerRef: string }> { throw new Error("GSM modem provider is not configured in this deployment."); }
}

/** Future: authorised SMPP/HTTPS link to a mobile operator. Needs a signed agreement first. */
export class DirectCarrierProvider implements SmsProvider {
  kind = "direct-carrier" as const;
  async available() { return false; }
  async send(_m: MessageRow, _body: string): Promise<{ providerRef: string }> { throw new Error("Direct carrier provider requires an authorised operator agreement."); }
}
