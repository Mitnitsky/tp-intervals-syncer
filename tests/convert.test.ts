import { describe, expect, it } from "vitest";
import {
  formatTrainingPeaksText,
  trainingPeaksStructureToIntervals,
  trainingPeaksWorkoutToEvent,
} from "../src/convert.js";

describe("TrainingPeaks text formatting", () => {
  const compact =
    "WU: 5min RPE 3 Mobility | MS: 3x15-20 reps Exercise A RPE 7, 60sec Rest | " +
    "3x12-15 reps Exercise B (each side) RPE 8, 60sec Rest | CD: 5min RPE 2 Stretching";
  const formatted =
    "WU:\n5min RPE 3 Mobility\n\nMS:\n3x15-20 reps Exercise A RPE 7, 60sec Rest\n\n" +
    "3x12-15 reps Exercise B (each side) RPE 8, 60sec Rest\n\nCD:\n5min RPE 2 Stretching";

  it("adds only whitespace in place of compact section separators", () => {
    const result = formatTrainingPeaksText(compact);

    expect(result).toBe(formatted);
    expect(result.replace(/\s/g, "")).toBe(compact.replace(/[|\s]/g, ""));
    expect(result).not.toMatch(/^-/m);
  });

  it("preserves the remaining paragraphs and is idempotent", () => {
    const paragraphs = "\n\nKeep all instructions unchanged.\nOptions: A | B";
    const result = formatTrainingPeaksText(compact + paragraphs);

    expect(result).toBe(formatted + paragraphs);
    expect(formatTrainingPeaksText(result)).toBe(result);
  });

  it.each([
    "",
    "Use option A | B.",
    "| Section | Instructions |\n| WU | 5min |",
    "Main 3x\n- 5m 85% Work | cue\n- 1m 50% intensity=rest",
    "WU: - 5m 50% | MS: - 20m 75%",
    "WU: Mobility | - 10m 60% | CD: Stretching",
    "WU: 5min RPE 3 Mobility\nMS: Keep this layout",
  ])("leaves unrelated or already multiline text unchanged: %s", (text) => {
    expect(formatTrainingPeaksText(text)).toBe(text);
  });

  it.each([7, 100, 3])(
    "formats descriptions and coach comments without changing other event fields (type %i)",
    (workoutTypeValueId) => {
      const workout = {
        workoutId: 25,
        workoutDay: "2026-08-22",
        workoutTypeValueId,
        title: "Training session",
        totalTimePlanned: 0.5,
        distancePlanned: 4000,
        tssPlanned: 25,
        ifPlanned: 0.7,
        description: compact,
        coachComments: compact,
      };
      const original = structuredClone(workout);
      const baseline = trainingPeaksWorkoutToEvent({
        ...workout,
        description: "Unformatted description",
        coachComments: "Unformatted coach comment",
      });
      const result = trainingPeaksWorkoutToEvent(workout);

      expect(result?.description).toContain(`${formatted}\n\nCoach:\n${formatted}`);
      expect(result).toEqual({ ...baseline, description: result?.description });
      expect(workout).toEqual(original);
    },
  );

  it("preserves structured steps and planned metrics alongside formatted source text", () => {
    const workout = {
      workoutId: 26,
      workoutDay: "2026-08-22",
      workoutTypeValueId: 3,
      totalTimePlanned: 0.5,
      tssPlanned: 25,
      ifPlanned: 0.7,
      structure: {
        primaryIntensityMetric: "percentOfThresholdHr",
        structure: [
          {
            type: "step",
            steps: [
              {
                length: { value: 1800, unit: "second" },
                targets: [{ minValue: 80, maxValue: 88 }],
              },
            ],
          },
        ],
      },
    };
    const original = structuredClone(workout);
    const baseline = trainingPeaksWorkoutToEvent(workout);
    const result = trainingPeaksWorkoutToEvent({ ...workout, description: compact });

    expect(result).toEqual({
      ...baseline,
      description: `${formatted}\n\n${baseline?.description}`,
    });
    expect(result?.description).toContain("Main\n- 30m 80-88% LTHR");
    expect(workout).toEqual(original);
  });
});

describe("TrainingPeaks conversion", () => {
  it("converts a structured run with repeats and recovery", () => {
    const result = trainingPeaksStructureToIntervals(
      {
        structure: [
          {
            type: "step",
            steps: [
              {
                name: "Warm up",
                length: { value: 600, unit: "second" },
                targets: [{ minValue: 70, maxValue: 80 }],
                intensityClass: "warmUp",
              },
            ],
          },
          {
            type: "repetition",
            length: { value: 3, unit: "repetition" },
            steps: [
              {
                name: "Fast",
                length: { value: 120, unit: "second" },
                targets: [{ minValue: 98, maxValue: 105 }],
                intensityClass: "active",
              },
              {
                name: "Easy",
                length: { value: 60, unit: "second" },
                targets: [{ minValue: 70, maxValue: 80 }],
                intensityClass: "rest",
              },
            ],
          },
        ],
      },
      "Run",
    );

    expect(result).toContain("Warmup\n- 10m 70-80% pace Warm up");
    expect(result).toContain("Main 3x");
    expect(result).toContain("- 2m 98-105% pace Fast");
    expect(result).toContain("- 1m 70-80% pace intensity=rest Easy");
  });

  it("labels threshold-HR run targets as LTHR instead of pace", () => {
    const result = trainingPeaksStructureToIntervals(
      {
        primaryIntensityMetric: "percentOfThresholdHr",
        structure: [
          {
            type: "step",
            steps: [
              {
                name: "Warm up",
                length: { value: 720, unit: "second" },
                targets: [{ minValue: 71, maxValue: 77 }],
                intensityClass: "warmUp",
              },
            ],
          },
          {
            type: "repetition",
            length: { value: 6, unit: "repetition" },
            steps: [
              {
                name: "Surge",
                length: { value: 20, unit: "second" },
                targets: [{ minValue: 98, maxValue: 105 }],
                intensityClass: "active",
              },
            ],
          },
        ],
      },
      "Run",
    );

    expect(result).toContain("- 12m 71-77% LTHR Warm up");
    expect(result).toContain("- 20s 98-105% LTHR Surge");
    expect(result).not.toContain("pace");
  });

  it("labels max-HR targets as HR", () => {
    const result = trainingPeaksStructureToIntervals(
      {
        primaryIntensityMetric: "percentOfMaxHr",
        structure: [
          {
            type: "step",
            steps: [
              {
                name: "Easy",
                length: { value: 600, unit: "second" },
                targets: [{ minValue: 65, maxValue: 70 }],
                intensityClass: "warmUp",
              },
            ],
          },
        ],
      },
      "Run",
    );

    expect(result).toContain("- 10m 65-70% HR Easy");
  });

  it("keeps FTP power targets as bare percentages", () => {
    const result = trainingPeaksStructureToIntervals(
      {
        primaryIntensityMetric: "percentOfFtp",
        structure: [
          {
            type: "step",
            steps: [
              {
                name: "Tempo",
                length: { value: 600, unit: "second" },
                targets: [{ minValue: 88, maxValue: 94 }],
                intensityClass: "active",
              },
            ],
          },
        ],
      },
      "Ride",
    );

    expect(result).toContain("- 10m 88-94% Tempo");
    expect(result).not.toContain("pace");
  });

  it("converts day off to a Rest Day note", () => {
    expect(
      trainingPeaksWorkoutToEvent({
        workoutId: 11,
        workoutDay: "2026-08-20T00:00:00",
        workoutTypeValueId: 7,
        title: "Day Off",
        description: "Coach ordered rest.",
      }),
    ).toEqual({
      start_date_local: "2026-08-20T00:00:00",
      name: "Rest Day",
      category: "NOTE",
      description: "Coach ordered rest.",
      external_id: "tp:11",
    });
  });

  it("converts content-only entries to notes with coach text", () => {
    const event = trainingPeaksWorkoutToEvent({
      workoutId: 12,
      workoutDay: "2026-08-21T00:00:00",
      workoutTypeValueId: 100,
      title: "Travel",
      coachComments: "No training.",
    });

    expect(event).toMatchObject({
      category: "NOTE",
      name: "Travel",
      description: "Coach:\nNo training.",
    });
    expect(event).not.toHaveProperty("type");
  });

  it("keeps planned load only for unstructured workouts", () => {
    const event = trainingPeaksWorkoutToEvent({
      workoutId: 13,
      workoutDay: "2026-08-22",
      workoutTypeValueId: 2,
      title: "Endurance",
      totalTimePlanned: 1.5,
      tssPlanned: 75.4,
      ifPlanned: 0.71,
    });

    expect(event).toMatchObject({
      category: "WORKOUT",
      type: "Ride",
      moving_time: 5400,
      icu_training_load: 75,
    });
    expect(event?.description).toContain("TrainingPeaks planned TSS: 75.4");
    expect(event?.description).toContain("TrainingPeaks planned IF: 0.71");
  });

  it("formats calculated metrics consistently without floating-point noise", () => {
    const event = trainingPeaksWorkoutToEvent({
      workoutId: 14,
      workoutDay: "2026-08-23",
      workoutTypeValueId: 3,
      title: "Brick",
      totalTimePlanned: 0.25,
      tssPlanned: 6.884998476190471,
      ifPlanned: 0.6774483251052404,
    });

    expect(event?.description).toContain("TrainingPeaks planned TSS: 6.885");
    expect(event?.description).toContain("TrainingPeaks planned IF: 0.677448");
    expect(event?.description).not.toContain("0.6774483251052404");
  });
});
