export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

export class TelegramApi {
  constructor(private readonly botToken: string) {}

  async request<T = unknown>(
    method: string,
    body: Record<string, unknown>,
    timeout = 15_000,
  ): Promise<T> {
    const response = await fetch(`https://api.telegram.org/bot${this.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      throw new Error(`Telegram ${method} failed with HTTP ${response.status}.`);
    }
    const payload = (await response.json()) as { ok: boolean; result: T };
    if (!payload.ok) {
      throw new Error(`Telegram ${method} returned an unsuccessful response.`);
    }
    return payload.result;
  }
}
