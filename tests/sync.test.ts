import { describe, expect, it, vi } from "vitest";
import type { IntervalsApi } from "../src/intervals.js";
import { syncWorkouts } from "../src/sync.js";
import type { IntervalsActivity, IntervalsEvent, IntervalsEventPayload } from "../src/types.js";

class FakeIntervals implements IntervalsApi {
  readonly createEvent = vi.fn(async (payload: IntervalsEventPayload) => ({
    id: 2001,
    ...payload,
  }));

  readonly updateEvent = vi.fn(
    async (eventId: number, payload: IntervalsEventPayload) => ({
      id: eventId,
      ...payload,
    }),
  );

  readonly deleteEvent = vi.fn(async () => undefined);

  constructor(
    private readonly events: IntervalsEvent[],
    private readonly activities: IntervalsActivity[] = [],
  ) {}

  async getEvents(): Promise<IntervalsEvent[]> {
    return this.events;
  }

  async getActivities(): Promise<IntervalsActivity[]> {
    return this.activities;
  }
}

const options = {
  oldest: "2026-08-13",
  newest: "2026-08-30",
  skipDates: new Set<string>(),
  dryRun: false,
};

describe("authoritative sync", () => {
  const plannedRide = {
    workoutId: 106,
    workoutDay: options.oldest,
    workoutTypeValueId: 2,
    title: "Indoor Endurance + Hills",
    totalTimePlanned: 2,
  };

  it("does not recreate a completed unpaired ride with a platform-prefixed title", async () => {
    const intervals = new FakeIntervals([], [{
      id: "ride",
      start_date_local: `${options.oldest}T05:56:27`,
      type: "VirtualRide",
      name: "MyWhoosh - Indoor Endurance + Hills",
      paired_event_id: null,
    }]);
    const result = await syncWorkouts([plannedRide, {
      ...plannedRide, workoutId: 107, title: "Evening Ride",
    }], intervals, options);
    expect(result.skipped).toEqual([{
      workoutId: 106,
      date: options.oldest,
      name: plannedRide.title,
      reason: "completed_in_intervals",
    }]);
    expect(result.created).toEqual([expect.objectContaining({ externalId: "tp:107" })]);
    expect(intervals.createEvent).toHaveBeenCalledTimes(1);
  });

  it.each([
    { date: "2026-08-12", type: "Ride", name: plannedRide.title },
    { date: options.oldest, type: "Run", name: plannedRide.title },
    { date: options.oldest, type: "Ride", name: "Morning Ride" },
    { date: options.oldest, type: "Ride", name: `${plannedRide.title} recovery` },
  ])("does not mistake an unrelated activity for a completed plan: %j", async (activity) => {
    const intervals = new FakeIntervals([], [{
      id: "activity",
      start_date_local: `${activity.date}T06:00:00`,
      type: activity.type,
      name: activity.name,
    }]);
    const result = await syncWorkouts([plannedRide], intervals, options);
    expect(result.created).toHaveLength(1);
    expect(result.skipped).toHaveLength(0);
  });

  it("preserves a paired managed event without overwriting the completed workout", async () => {
    const event = {
      id: 1012,
      external_id: "tp:106",
      start_date_local: `${options.oldest}T06:00:00`,
      name: plannedRide.title,
      category: "WORKOUT",
      type: "Ride",
    };
    const intervals = new FakeIntervals([event], [{
      id: "ride",
      start_date_local: `${options.oldest}T06:15:00`,
      name: "Morning Ride",
      type: "Ride",
      paired_event_id: event.id,
    }]);
    const result = await syncWorkouts([plannedRide], intervals, options);
    expect(result.skipped).toEqual([expect.objectContaining({ reason: "completed_in_intervals" })]);
    expect(result.created).toHaveLength(0);
    expect(result.updated).toHaveLength(0);
    expect(result.deleted).toHaveLength(0);
    expect(intervals.updateEvent).not.toHaveBeenCalled();
    expect(intervals.deleteEvent).not.toHaveBeenCalled();
  });

  it("syncs the first day and does not repeatedly overwrite structured distance", async () => {
    const workouts = [{
      workoutId: 104,
      workoutDay: options.oldest,
      workoutTypeValueId: 3,
      title: "HR run",
      totalTimePlanned: 50 / 60,
      distancePlanned: 7668,
      structure: {
        primaryIntensityMetric: "percentOfThresholdHr",
        structure: [{
          type: "step",
          steps: [{ length: { value: 3000, unit: "second" }, targets: [{ minValue: 75, maxValue: 85 }] }],
        }],
      },
    }];
    const intervals = new FakeIntervals([]);
    const first = await syncWorkouts(workouts, intervals, options);
    expect(first.created).toHaveLength(1);
    const payload = intervals.createEvent.mock.calls[0]![0];
    expect(payload.description).toContain("TrainingPeaks planned distance: 7.668 km");
    expect(payload).not.toHaveProperty("distance");
    const next = new FakeIntervals([{ id: 2001, ...payload, distance: 0 }]);
    const second = await syncWorkouts(workouts, next, options);
    expect(second.unchanged).toHaveLength(1);
    expect(second.updated).toHaveLength(0);
    expect(next.updateEvent).not.toHaveBeenCalled();
  });

  it("adopts a unique manual import and overwrites it from TrainingPeaks", async () => {
    const intervals = new FakeIntervals([
      {
        id: 1001,
        start_date_local: "2026-08-14T00:00:00",
        name: "Easy Run",
        category: "WORKOUT",
        type: "Run",
        description: "Manual import",
      },
    ]);

    const result = await syncWorkouts(
      [
        {
          workoutId: 99,
          workoutDay: "2026-08-14T00:00:00",
          workoutTypeValueId: 3,
          title: "Easy Run",
          totalTimePlanned: 0.5,
          tssPlanned: 20,
        },
      ],
      intervals,
      options,
    );

    expect(result.created).toHaveLength(0);
    expect(result.updated).toEqual([
      expect.objectContaining({
        eventId: 1001,
        externalId: "tp:99",
        adoptedExistingEvent: true,
        changedFields: expect.arrayContaining([
          "description",
          "moving_time",
          "icu_training_load",
          "external_id",
        ]),
        changeDetails: expect.arrayContaining([
          {
            field: "description",
            before: "Manual import",
            after: "TrainingPeaks planned TSS: 20",
            summary: "13 characters → 29 characters",
          },
          {
            field: "moving_time",
            before: "not set",
            after: "30m",
            summary: "not set → 30m",
          },
        ]),
      }),
    ]);
    expect(intervals.updateEvent).toHaveBeenCalledWith(
      1001,
      expect.objectContaining({
        start_date_local: "2026-08-14T06:00:00",
        external_id: "tp:99",
        description: expect.stringContaining("TrainingPeaks planned TSS: 20"),
      }),
    );
  });

  it("is unchanged when all managed fields match", async () => {
    const existing: IntervalsEvent = {
      id: 1002,
      start_date_local: "2026-08-15T00:00:00",
      name: "Rest Day",
      category: "NOTE",
      description: "Rest Day",
      external_id: "tp:100",
    };
    const intervals = new FakeIntervals([existing]);

    const result = await syncWorkouts(
      [
        {
          workoutId: 100,
          workoutDay: "2026-08-15",
          workoutTypeValueId: 7,
          title: "Day Off",
        },
      ],
      intervals,
      options,
    );

    expect(result.unchanged).toHaveLength(1);
    expect(intervals.updateEvent).not.toHaveBeenCalled();
    expect(intervals.createEvent).not.toHaveBeenCalled();
  });

  it("updates only compact descriptions and preserves the formatting on later syncs", async () => {
    const existing: IntervalsEvent = {
      id: 1005,
      start_date_local: "2026-08-15T00:00:00",
      name: "Strength",
      category: "NOTE",
      description: "WU: 5min RPE 3 Mobility | MS: 3x15 reps Exercise A, 60sec Rest",
      external_id: "tp:103",
    };
    const workouts = [
      {
        workoutId: 103,
        workoutDay: "2026-08-15",
        workoutTypeValueId: 100,
        title: existing.name ?? null,
        description: existing.description ?? null,
      },
    ];
    const intervals = new FakeIntervals([existing]);

    const result = await syncWorkouts(workouts, intervals, options);
    const formatted = "WU:\n5min RPE 3 Mobility\n\nMS:\n3x15 reps Exercise A, 60sec Rest";

    expect(result.updated).toEqual([
      expect.objectContaining({ eventId: 1005, changedFields: ["description"] }),
    ]);
    expect(intervals.updateEvent).toHaveBeenCalledExactlyOnceWith(1005, {
      start_date_local: existing.start_date_local,
      name: existing.name,
      category: existing.category,
      external_id: existing.external_id,
      description: formatted,
    });
    expect(intervals.createEvent).not.toHaveBeenCalled();
    expect(intervals.deleteEvent).not.toHaveBeenCalled();

    const nextSync = new FakeIntervals([{ ...existing, description: formatted }]);
    const nextResult = await syncWorkouts(workouts, nextSync, options);

    expect(nextResult.updated).toHaveLength(0);
    expect(nextResult.unchanged).toHaveLength(1);
    expect(nextSync.updateEvent).not.toHaveBeenCalled();
  });

  it("deletes managed events removed from TrainingPeaks", async () => {
    const intervals = new FakeIntervals([
      {
        id: 1003,
        start_date_local: "2026-08-16T00:00:00",
        name: "Old workout",
        category: "WORKOUT",
        type: "Ride",
        external_id: "tp:101",
      },
    ]);

    const result = await syncWorkouts([], intervals, options);

    expect(result.deleted).toEqual([
      {
        eventId: 1003,
        externalId: "tp:101",
        date: "2026-08-16",
        name: "Old workout",
      },
    ]);
    expect(intervals.deleteEvent).toHaveBeenCalledWith(1003);
  });

  it("removes a stale duplicate left behind when a workout moved out of today", async () => {
    const current = {
      id: 1010,
      start_date_local: "2026-08-15T00:00:00",
      name: "Rest Day",
      category: "NOTE",
      description: "Rest Day",
      external_id: "tp:105",
    };
    const stale = { ...current, id: 1011, start_date_local: `${options.oldest}T00:00:00` };
    const intervals = new FakeIntervals([current, stale]);
    const result = await syncWorkouts([{
      workoutId: 105,
      workoutDay: "2026-08-15",
      workoutTypeValueId: 7,
    }], intervals, options);
    expect(result.unchanged).toEqual([expect.objectContaining({ eventId: current.id })]);
    expect(result.deleted).toEqual([expect.objectContaining({ eventId: stale.id })]);
    expect(intervals.deleteEvent).toHaveBeenCalledExactlyOnceWith(stale.id);
    expect(intervals.updateEvent).not.toHaveBeenCalled();
  });

  it("preserves unrelated Intervals events", async () => {
    const intervals = new FakeIntervals([
      {
        id: 1004,
        start_date_local: "2026-08-16T00:00:00",
        name: "Manual workout",
        category: "WORKOUT",
        type: "Run",
      },
    ]);

    const result = await syncWorkouts([], intervals, options);

    expect(result.deleted).toHaveLength(0);
    expect(intervals.deleteEvent).not.toHaveBeenCalled();
  });

  it("does not make writes in dry-run mode", async () => {
    const intervals = new FakeIntervals([]);
    const result = await syncWorkouts(
      [
        {
          workoutId: 102,
          workoutDay: "2026-08-17",
          workoutTypeValueId: 1,
          title: "Swim",
          totalTimePlanned: 1,
        },
      ],
      intervals,
      { ...options, dryRun: true },
    );

    expect(result.created).toHaveLength(1);
    expect(intervals.createEvent).not.toHaveBeenCalled();
    expect(intervals.deleteEvent).not.toHaveBeenCalled();
  });
});
