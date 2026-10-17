import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const credentials = {
  trainingPeaks: { username: "user", password: "password" },
  intervals: { apiKey: "key", athleteId: "athlete" },
};

describe("today's sync configuration", () => {
  it.each([undefined, {}])("includes today with default sync settings: %j", (sync) => {
    expect(loadConfig(JSON.stringify({ ...credentials, sync })).sync.includeToday).toBe(true);
  });

  it("preserves an explicit opt-out", () => {
    expect(loadConfig(JSON.stringify({
      ...credentials, sync: { includeToday: false },
    })).sync.includeToday).toBe(false);
  });
});
