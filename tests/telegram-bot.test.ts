import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPlannedHrZones } from "../src/hr-zones.js";
import { IntervalsClient } from "../src/intervals.js";
import { TelegramBot } from "../src/telegram-bot.js";

const config = { botToken: "token", chatId: "42" };

describe("Telegram bot", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["/sync", "/sync@sync_bot", "run_sync", "/dry_run", "dry_run"])(
    "runs %s directly without dispatching to GitHub",
    async (command) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const sync = vi.fn(async () => undefined);
      const bot = new TelegramBot(config, sync, vi.fn());
      const chat = { id: 42, type: "private" };
      await bot.handleUpdate({
        update_id: 1,
        ...(command.startsWith("/")
          ? { message: { chat, text: command } }
          : { callback_query: { id: "callback", data: command, message: { chat } } }),
      });
      expect(sync).toHaveBeenCalledExactlyOnceWith(command.includes("dry_run"));
      if (!command.startsWith("/")) {
        expect(fetchMock).toHaveBeenCalledWith(
          "https://api.telegram.org/bottoken/answerCallbackQuery",
          expect.objectContaining({ method: "POST" }),
        );
        expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(sync.mock.invocationCallOrder[0]!);
      }
    },
  );

  it("reads planned HR targets from Intervals and reports them in the authorized chat without syncing", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (request, init) => {
      const url = new URL(request instanceof Request ? request.url : request);
      if (url.pathname.endsWith("/events")) {
        expect(init?.method).toBe("GET");
        expect(url.searchParams.get("resolve")).toBe("true");
        return Response.json([{
          id: 1,
          name: "Planned run",
          start_date_local: "2026-08-14T06:00:00",
          type: "Run",
          category: "WORKOUT",
          workout_doc: {
            steps: [
              { text: "Z2", hr: { value: 90, units: "%lthr" }, _hr: { value: 155 } },
              { hr: { value: 80, units: "%lthr" }, _hr: { value: 140 } },
            ],
          },
        }]);
      }
      if (url.pathname.endsWith("/sport-settings")) {
        expect(init?.method).toBe("GET");
        return Response.json([{ types: ["Run"], hr_zones: [148, 165, 170] }]);
      }
      expect(url.href).toBe("https://api.telegram.org/bottoken/sendMessage");
      return Response.json({ ok: true, result: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const sync = vi.fn();
    const intervals = new IntervalsClient("key", "i42");
    const bot = new TelegramBot(config, sync, () =>
      checkPlannedHrZones(intervals, "2026-08-14", "2026-08-21"),
    );
    await bot.handleUpdate({
      update_id: 1,
      message: { chat: { id: 42, type: "private" }, text: "/hr_zones@sync_bot" },
    });

    expect(sync).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const message = JSON.parse(fetchMock.mock.calls[2]?.[1]?.body as string) as {
      chat_id: string;
      text: string;
    };
    expect(message.chat_id).toBe("42");
    expect(message.text).toContain("2026-08-14 to 2026-08-21");
    expect(message.text).toContain("Planned run");
    expect(message.text).toContain("155 bpm (Z2) matches Z2 (149-165 bpm)");
    expect(message.text).toContain("140 bpm (Z1); no intended zone labeled");
  });

  it("replies when the HR check fails without sending API error details", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({ ok: true, result: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const bot = new TelegramBot(config, vi.fn(), vi.fn().mockRejectedValue(new Error("API error details")));
    await expect(bot.handleUpdate({
      update_id: 1,
      message: { chat: { id: 42, type: "private" }, text: "/hr_zones" },
    })).rejects.toThrow("API error details");
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toMatchObject({
      chat_id: "42",
      text: "Could not check planned HR zones in Intervals.icu.",
    });
  });

  it("rejects commands and callback buttons from other chats", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sync = vi.fn(async () => undefined);
    const checkHrZones = vi.fn();
    const bot = new TelegramBot(config, sync, checkHrZones);
    const chat = { id: 99, type: "private" };
    await bot.handleUpdate({ update_id: 1, message: { chat, text: "/sync" } });
    await bot.handleUpdate({
      update_id: 2, callback_query: { id: "denied", data: "run_sync", message: { chat } },
    });
    await bot.handleUpdate({ update_id: 3, message: { chat, text: "/hr_zones" } });
    expect(sync).not.toHaveBeenCalled();
    expect(checkHrZones).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      callback_query_id: "denied",
      text: "This chat is not authorized to run sync.",
      show_alert: true,
    });
  });

  it("replaces the web menu with commands", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: { url: "" } })))
      .mockImplementation(async () => new Response(JSON.stringify({ ok: true, result: true })));
    vi.stubGlobal("fetch", fetchMock);
    await new TelegramBot(config, vi.fn(), vi.fn()).configure();
    const commands = JSON.parse(fetchMock.mock.calls[1]?.[1]?.body as string) as {
      commands: { command: string }[];
      scope: { type: string; chat_id: string };
    };
    expect(commands.scope).toEqual({ type: "chat", chat_id: "42" });
    expect(commands.commands.map(({ command }) => command)).toEqual(["start", "sync", "dry_run", "hr_zones"]);
    expect(fetchMock.mock.calls[2]?.[0]).toContain("/setChatMenuButton");
    expect(JSON.parse(fetchMock.mock.calls[2]?.[1]?.body as string)).toEqual({
      chat_id: "42", menu_button: { type: "commands" },
    });
  });

  it("refuses to compete with an existing webhook", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, result: { url: "https://example.com/bot" } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    await expect(new TelegramBot(config, vi.fn(), vi.fn()).configure())
      .rejects.toThrow("active webhook");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
