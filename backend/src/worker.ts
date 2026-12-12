import { runCollectionsTick } from "./collections/engine.js";
import { generateInAppReminders } from "./reminders/generate.js";

const INTERVAL_MS = 30_000; // 30s for localhost MVP testing

async function tick() {
  try {
    const r = await runCollectionsTick(new Date());
    const reminders = await generateInAppReminders(new Date());
    // eslint-disable-next-line no-console
    console.log("[worker] tick", r, reminders);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[worker] tick error", e);
  }
}

// eslint-disable-next-line no-console
console.log("[worker] started; interval_ms=", INTERVAL_MS);

void tick();
setInterval(tick, INTERVAL_MS);

