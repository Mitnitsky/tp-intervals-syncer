import { afterEach, describe, expect, it, vi } from "vitest";
import { TelegramBot } from "../src/telegram-bot.js";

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
      const bot = new TelegramBot({ botToken: "token", chatId: "42" }, sync);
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

  it("rejects commands and callback buttons from other chats", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, result: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const sync = vi.fn(async () => undefined);
    const bot = new TelegramBot({ botToken: "token", chatId: "42" }, sync);
    const chat = { id: 99, type: "private" };
    await bot.handleUpdate({ update_id: 1, message: { chat, text: "/sync" } });
    await bot.handleUpdate({
      update_id: 2, callback_query: { id: "denied", data: "run_sync", message: { chat } },
    });
    expect(sync).not.toHaveBeenCalled();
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
    await new TelegramBot({ botToken: "token", chatId: "42" }, vi.fn()).configure();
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
    await expect(new TelegramBot({ botToken: "token", chatId: "42" }, vi.fn()).configure())
      .rejects.toThrow("active webhook");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
