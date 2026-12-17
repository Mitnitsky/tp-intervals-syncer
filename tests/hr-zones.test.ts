import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPlannedHrZones } from "../src/hr-zones.js";
import { IntervalsClient } from "../src/intervals.js";
import type { IntervalsPlannedWorkout } from "../src/types.js";

const date = "2026-08-14";
const run: IntervalsPlannedWorkout = {
  id: 1,
  start_date_local: `${date}T06:00:00`,
  name: "Run Z2",
  category: "WORKOUT",
  type: "Run",
};
const settings = [
  { types: ["Ride", "VirtualRide"], hr_zones: [130, 144, 151] },
  { types: ["Run", "VirtualRun"], hr_zones: [148, 165, 170] },
];

function check(...events: IntervalsPlannedWorkout[]) {
  return checkPlannedHrZones({
    getPlannedWorkouts: async () => events,
    getSportSettings: async () => settings,
  }, date, date);
}

describe("planned HR zone check", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [149, 165, "match", "Z2"],
    [140, 148, "below", "Z1"],
    [166, 170, "above", "Z3"],
    [166, 160, "crosses", "Z2 to Z3"],
    [168, 172, "above", "Z3 to above Z3"],
  ] as const)("classifies %i-%i bpm against the planned zone", async (start, end, status, actualZones) => {
    const report = await check({
      ...run,
      workout_doc: {
        steps: [{ hr: { start: 86, end: 92, units: "%lthr" }, _hr: { start, end } }],
      },
    });
    expect(report.workouts[0]?.steps).toEqual([{
      step: 1,
      targetBpm: [Math.min(start, end), Math.max(start, end)],
      intendedZone: "Z2",
      intendedBpm: [149, 165],
      actualZones,
      status,
    }]);
  });

  it("recovers labels stripped by Intervals, without applying the title to multiple steps", async () => {
    const report = await check({
      ...run,
      description: [
        "Main 4x",
        "- 3m 86-92% LTHR Fast Z2",
        "- 1m 70% HR intensity=rest Easy",
        "- 1m 90% LTHR Pace Z4",
      ].join("\n"),
      workout_doc: { steps: [{ steps: [
        { hr: { start: 86, end: 92, units: "%lthr" }, _hr: { start: 151, end: 161 } },
        { hr: { value: 70, units: "%hr" }, _hr: { value: 140 } },
        { hr: { value: 90, units: "%lthr" }, _hr: { value: 158 } },
      ] }] },
    });

    expect(report.workouts[0]?.steps).toMatchObject([
      { step: 1, status: "match", intendedZone: "Z2" },
      { step: 2, status: "unlabeled", actualZones: "Z1" },
      { step: 3, status: "unlabeled", actualZones: "Z2" },
    ]);
  });

  it("does not reuse labels from unaligned text or treat missing data as a match", async () => {
    const report = await check({
      ...run,
      name: "Intervals",
      description: "- 10m 86-92% LTHR Z2",
      workout_doc: { steps: [
        { hr: { start: 80, end: 90, units: "%lthr" }, _hr: { start: 151, end: 165 } },
        { text: "Recovery Z1", hr: { value: 60, units: "%hr" } },
        { text: "Z4", hr: { value: 95, units: "%lthr" }, _hr: { value: 167 } },
      ] },
    });
    expect(report.workouts[0]?.steps).toMatchObject([
      { status: "unlabeled", actualZones: "Z2" },
      { status: "unavailable", intendedZone: "Z1" },
      { status: "unavailable", intendedZone: "Z4", actualZones: "Z3" },
    ]);
  });

  it("reads only the calendar and settings and checks native zones for the exact sport group", async () => {
    const virtualRide: IntervalsPlannedWorkout = {
      ...run,
      type: "VirtualRide",
      workout_doc: { steps: [
        { hr: { start: 2, end: 3, units: "hr_zone" }, _hr: { start: 131, end: 151 } },
      ] },
    };
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (request) => {
      const url = new URL(request instanceof Request ? request.url : request);
      if (url.pathname.endsWith("/events")) {
        expect(Object.fromEntries(url.searchParams)).toMatchObject({
          oldest: date, newest: date, category: "WORKOUT", resolve: "true", hrRange: "0",
        });
        return Response.json([
          virtualRide,
          { ...virtualRide, id: 2, paired_activity_id: "i123" },
          { ...virtualRide, id: 3, category: "NOTE" },
          { ...run, id: 4, workout_doc: { steps: [{ duration: 300, pace: { value: 85 } }] } },
        ]);
      }
      expect(url.pathname).toBe("/api/v1/athlete/i42/sport-settings");
      return Response.json(settings);
    });
    vi.stubGlobal("fetch", fetchMock);
    const report = await checkPlannedHrZones(new IntervalsClient("key", "i42"), date, date);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, request] of fetchMock.mock.calls) {
      expect(request?.method).toBe("GET");
    }
    expect(report.workoutsWithoutHr).toBe(1);
    expect(report.workouts).toHaveLength(1);
    expect(report.workouts[0]?.steps).toMatchObject([
      { status: "match", intendedZone: "Z2-Z3", intendedBpm: [131, 151] },
    ]);
  });
});
