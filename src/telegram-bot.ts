import type { HrZoneReport } from "./hr-zones.js";
import { TelegramApi, type TelegramConfig } from "./telegram-api.js";
import { TelegramNotifier } from "./telegram.js";

export interface TelegramUpdate {
  update_id: number;
  message?: {
    text?: string;
    chat: { id: number; type: string };
  };
  callback_query?: {
    id: string;
    data?: string;
    message?: { chat: { id: number; type: string } };
  };
}

export class TelegramBot {
  readonly #api: TelegramApi;
  readonly #notifier: TelegramNotifier;

  constructor(
    private readonly config: TelegramConfig,
    private readonly sync: (dryRun: boolean) => Promise<void>,
    private readonly checkHrZones: () => Promise<HrZoneReport>,
  ) {
    this.#api = new TelegramApi(config.botToken);
    this.#notifier = new TelegramNotifier(config);
  }

  async configure(): Promise<void> {
    const webhook = await this.#api.request<{ url: string }>("getWebhookInfo", {});
    if (webhook.url) {
      throw new Error("Telegram has an active webhook; remove it before starting the polling bot.");
    }
    await this.#api.request("setMyCommands", {
      commands: [
        { command: "start", description: "Show bot help" },
        { command: "sync", description: "Sync TrainingPeaks to Intervals.icu" },
        { command: "dry_run", description: "Preview changes without writing" },
        { command: "hr_zones", description: "Check planned HR targets without syncing" },
      ],
      scope: { type: "chat", chat_id: this.config.chatId },
    });
    await this.#api.request("setChatMenuButton", {
      chat_id: this.config.chatId,
      menu_button: { type: "commands" },
    });
  }

  getUpdates(offset: number): Promise<TelegramUpdate[]> {
    return this.#api.request("getUpdates", {
      offset,
      timeout: 30,
      allowed_updates: ["message", "callback_query"],
    }, 40_000);
  }

  async handleUpdate(update: TelegramUpdate): Promise<void> {
    const callback = update.callback_query;
    const chat = update.message?.chat ?? callback?.message?.chat;
    if (!chat || String(chat.id) !== this.config.chatId) {
      if (callback) {
        await this.#api.request("answerCallbackQuery", {
          callback_query_id: callback.id,
          text: "This chat is not authorized to run sync.",
          show_alert: true,
        });
      }
      return;
    }

    const command = callback?.data ?? update.message?.text?.trim().split(/\s/)[0]?.split("@")[0];
    const sync = command === "/sync" || command === "run_sync";
    const dryRun = command === "/dry_run" || command === "dry_run";
    if (callback) {
      await this.#api.request("answerCallbackQuery", {
        callback_query_id: callback.id,
        text: sync || dryRun ? "Starting sync..." : "Unknown action.",
      });
    }
    if (sync || dryRun) {
      await this.sync(dryRun);
    } else if (command === "/hr_zones" && !callback) {
      let report: HrZoneReport;
      try {
        report = await this.checkHrZones();
      } catch (error) {
        await this.#notifier.sendMessage("Could not check planned HR zones in Intervals.icu.");
        throw error;
      }
      await this.#notifier.sendHrZoneReport(report);
    } else if (!callback) {
      await this.#notifier.sendMessage(
        "Use /sync to sync TrainingPeaks to Intervals.icu, /dry_run to preview without changes, or /hr_zones to check planned HR targets. All commands are available in Menu below.",
      );
    }
  }
}
