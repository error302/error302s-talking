import { loadConfig } from "./config.js";
import { createApp } from "./server.js";

/** Background worker: expires stale OTPs/messages and reports gateway liveness. */
const deps = createApp();
const intervalMs = 60_000;

async function tick() {
  try {
    const pruned = await deps.engine.prune();
    if (pruned.otps || pruned.messages) console.log(`[worker] pruned otps=${pruned.otps} messages=${pruned.messages}`);
    const live = await deps.engine.hasLiveGateway();
    console.log(`[worker] ${new Date().toISOString()} store=${deps.store.kind} gatewayLive=${live}`);
  } catch (error) {
    console.error("[worker] tick failed", error);
  }
}

console.log(`error302-connect worker starting (every ${intervalMs / 1000}s, store=${deps.store.kind})`);
await tick();
setInterval(tick, intervalMs);
void loadConfig;
