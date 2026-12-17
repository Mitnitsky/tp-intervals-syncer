import { spawn } from "node:child_process";
import { readFile, mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { syncDateRange } from "./dates.js";
import { checkPlannedHrZones } from "./hr-zones.js";
import { IntervalsClient } from "./intervals.js";
import { TelegramBot } from "./telegram-bot.js";

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.telegram) {
    throw new Error("Telegram configuration is required for bot mode.");
  }
  const statePath = process.env.TP_INTERVALS_BOT_STATE ?? "bot-state.json";
  let offset = 0;
  try {
    const raw = await readFile(statePath, "utf8");
    offset = z.object({ offset: z.number().int().nonnegative() }).parse(JSON.parse(raw)).offset;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
      throw error;
    }
  }
  const intervals = new IntervalsClient(config.intervals.apiKey, config.intervals.athleteId);
  const sync = async (dryRun: boolean): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [
        fileURLToPath(new URL("./index.js", import.meta.url)),
        ...(dryRun ? ["--dry-run"] : []),
      ], { stdio: "inherit" });
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`Sync process exited with ${signal ?? code}.`));
        }
      });
    });
  };
  const bot = new TelegramBot(config.telegram, sync, () => {
    const { oldest, newest } = syncDateRange(new Date(), config.sync);
    return checkPlannedHrZones(intervals, oldest, newest);
  });
  await bot.configure();
  console.log("Telegram bot ready; listening for authorized commands.");
  for (;;) {
    try {
      const updates = await bot.getUpdates(offset);
      for (const update of updates) {
        // Persist before execution so a restart cannot replay a write request.
        const nextOffset = update.update_id + 1;
        await mkdir(dirname(statePath), { recursive: true });
        await writeFile(`${statePath}.tmp`, JSON.stringify({ offset: nextOffset }), { mode: 0o600 });
        await rename(`${statePath}.tmp`, statePath);
        offset = nextOffset;
        await bot.handleUpdate(update).catch((error: unknown) => {
          console.error("Telegram command failed:", error instanceof Error ? error.message : String(error));
        });
      }
    } catch (error) {
      console.error("Telegram polling failed:", error instanceof Error ? error.message : String(error));
      await setTimeout(5_000);
    }
  }
}

main().catch((error: unknown) => {
  console.error("Telegram bot failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
