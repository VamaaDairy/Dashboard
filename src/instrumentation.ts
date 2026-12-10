/**
 * Background jobs (src/lib/jobs.ts), and the Tally copy's sync (src/lib/tally/sync.ts, every minute): subscription orders create themselves after the 9 PM cut-off (India) and today's
 * are caught up if the server was down then; UPI Autopay notices and debits go out. Every 10 minutes.
 *
 * Each server process runs its own timer, but a run takes a database lock, so with several Dashboard copies only one
 * does the work each round. Set BACKGROUND_JOBS=off in .env to stop the timer in this process - for example when an
 * outside scheduler calls /api/cron/jobs instead, or on a copy that should only serve pages.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.BACKGROUND_JOBS === "off") {
    console.log("[jobs] BACKGROUND_JOBS=off: this process does not run the background jobs");
    return;
  }
  const g = globalThis as { __subscriptionTimer?: NodeJS.Timeout };
  if (g.__subscriptionTimer) return;

  const tick = async () => {
    try {
      const { runJobs } = await import("@/lib/jobs");
      await runJobs();
    } catch (e) {
      console.error("[jobs] run failed:", e instanceof Error ? e.message : e);
    }
  };
  g.__subscriptionTimer = setInterval(tick, 10 * 60 * 1000);
  setTimeout(tick, 30 * 1000);

  // Instamart PO mails -> orders (src/lib/instamart/mail.ts): every 10 minutes, only with INSTAMART_PO=on
  const im = globalThis as { __instamartTimer?: NodeJS.Timeout };
  if (process.env.INSTAMART_PO === "on" && !im.__instamartTimer) {
    const readPos = async () => {
      try {
        const { runInstamartPo } = await import("@/lib/instamart/mail");
        const r = await runInstamartPo();
        if (r.error) console.error("[instamart]", r.error);
      } catch (e) {
        console.error("[instamart] run failed:", e instanceof Error ? e.message : e);
      }
    };
    im.__instamartTimer = setInterval(readPos, 10 * 60 * 1000);
    setTimeout(readPos, 60 * 1000);
  }

  // DMart / Reliance PO mails to mfs@ -> orders (src/lib/chain-po/mail.ts): every 10 minutes, only with CHAIN_PO=on
  const cp = globalThis as { __chainPoTimer?: NodeJS.Timeout };
  if (process.env.CHAIN_PO === "on" && !cp.__chainPoTimer) {
    const readChain = async () => {
      try {
        const { runChainPo } = await import("@/lib/chain-po/mail");
        const r = await runChainPo();
        if (r.error) console.error("[chain-po]", r.error);
      } catch (e) {
        console.error("[chain-po] run failed:", e instanceof Error ? e.message : e);
      }
    };
    cp.__chainPoTimer = setInterval(readChain, 10 * 60 * 1000);
    setTimeout(readChain, 90 * 1000);
  }

  // our copy of Tally (src/lib/tally/sync.ts): every minute, copy whatever changed in Tally. TALLY_SYNC=off stops it.
  if (process.env.TALLY_SYNC === "off") return;
  const t = globalThis as { __tallyTimer?: NodeJS.Timeout };
  if (t.__tallyTimer) return;
  const sync = async () => {
    try {
      const { runTallySync } = await import("@/lib/tally/sync");
      await runTallySync();
    } catch (e) {
      console.error("[tally] run failed:", e instanceof Error ? e.message : e);
    }
  };
  t.__tallyTimer = setInterval(sync, 60 * 1000);
  setTimeout(sync, 45 * 1000);
}
