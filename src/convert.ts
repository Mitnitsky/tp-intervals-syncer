import type {
  IntervalsEventPayload,
  TrainingPeaksBlock,
  TrainingPeaksLength,
  TrainingPeaksStep,
  TrainingPeaksStructure,
  TrainingPeaksWorkout,
} from "./types.js";

const sportTypes = new Map<number, string>([
  [1, "Swim"],
  [2, "Ride"],
  [3, "Run"],
]);

const trainingPeaksDayOffType = 7;

export function formatTrainingPeaksText(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      if (!/^[ \t]*(?:WU|MS|CD):/i.test(line) || !/[ \t]+\|[ \t]+/.test(line)) {
        return line;
      }
      const parts = line.split(/[ \t]+\|[ \t]+/);
      // Don't turn inline prose into new steps parsed by the workout builder.
      if (parts.some((part) => /^(?:(?:WU|MS|CD):[ \t]*)?-/i.test(part.trim()))) {
        return line;
      }
      return parts
        .map((part) => part.trim().replace(/^(WU|MS|CD):[ \t]*/i, "$1:\n"))
        .join("\n\n");
    })
    .join("\n");
}

function metricText(value: number): string {
  return Number.parseFloat(value.toPrecision(6)).toString();
}

function durationText(length: TrainingPeaksLength | null | undefined): string {
  const value = Number(length?.value ?? 0);
  if (length?.unit === "second") {
    const seconds = Math.round(value);
    return seconds > 0 && seconds % 60 === 0 ? `${seconds / 60}m` : `${seconds}s`;
  }
  if (length?.unit === "meter") {
    return `${Math.round(value)}mtr`;
  }
  if (length?.unit === "kilometer") {
    return `${value}km`;
  }
  return `${Math.round(value)}s`;
}

function targetPercent(step: TrainingPeaksStep): string | undefined {
  const target = step.targets?.[0];
  if (!target) {
    return undefined;
  }
  const minimum = Math.round(Number(target.minValue ?? 0));
  const maximum = Math.round(Number(target.maxValue ?? minimum));
  return minimum === maximum ? `${minimum}%` : `${minimum}-${maximum}%`;
}

// Maps the TrainingPeaks structure-level intensity metric to the Intervals.icu
// workout-builder target suffix. Falls back to the sport default (pace for
// Run/Swim, power/FTP for everything else) when TrainingPeaks omits the metric.
function intensitySuffix(
  structure: TrainingPeaksStructure | null | undefined,
  sport: string,
): string {
  switch (structure?.primaryIntensityMetric) {
    case "percentOfThresholdPace":
      return " pace";
    case "percentOfThresholdHr":
      return " LTHR";
    case "percentOfMaxHr":
      return " HR";
    case "percentOfFtp":
    case "percentOfThresholdPower":
      return "";
    default:
      return sport === "Run" || sport === "Swim" ? " pace" : "";
  }
}

function targetText(step: TrainingPeaksStep, suffix: string): string {
  const percentage = targetPercent(step);
  if (!percentage) {
    return "free";
  }
  return `${percentage}${suffix}`;
}

function stepLine(step: TrainingPeaksStep, suffix: string): string {
  const parts = [`- ${durationText(step.length)}`, targetText(step, suffix)];
  if (step.intensityClass === "rest") {
    parts.push("intensity=rest");
  }
  const name = step.name?.trim();
  if (name) {
    parts.push(name);
  }
  return parts.join(" ");
}

function normalizedBlocks(structure: TrainingPeaksStructure | null | undefined): TrainingPeaksBlock[] {
  const blocks = structure?.structure;
  if (!blocks) {
    return [];
  }
  return (Array.isArray(blocks) ? blocks : [blocks]).filter(
    (block): block is TrainingPeaksBlock => Boolean(block),
  );
}

export function trainingPeaksStructureToIntervals(
  structure: TrainingPeaksStructure | null | undefined,
  sport: string,
): string {
  const sections: string[] = [];
  let currentHeader: string | undefined;
  const suffix = intensitySuffix(structure, sport);

  const addHeader = (header: string): void => {
    if (currentHeader === header) {
      return;
    }
    if (sections.length > 0 && sections.at(-1) !== "") {
      sections.push("");
    }
    sections.push(header);
    currentHeader = header;
  };

  for (const block of normalizedBlocks(structure)) {
    const steps = block.steps ?? [];
    if (steps.length === 0) {
      continue;
    }
    if (block.type === "repetition") {
      if (sections.length > 0 && sections.at(-1) !== "") {
        sections.push("");
      }
      const repetitions = Math.max(1, Math.round(Number(block.length?.value ?? 1)));
      sections.push(`Main ${repetitions}x`, ...steps.map((step) => stepLine(step, suffix)), "");
      currentHeader = undefined;
      continue;
    }

    const intensity = steps[0]?.intensityClass;
    const header =
      intensity === "warmUp" ? "Warmup" : intensity === "coolDown" ? "Cooldown" : "Main";
    addHeader(header);

    if ((block.type === "rampUp" || block.type === "rampDown") && steps.length > 1) {
      const totalSeconds = steps.reduce((sum, step) => sum + Number(step.length?.value ?? 0), 0);
      const firstTarget = (targetPercent(steps[0]!) ?? "").replace("%", "");
      const lastTarget = targetPercent(steps.at(-1)!) ?? "";
      sections.push(
        `- ${durationText({ value: totalSeconds, unit: "second" })} ramp ${firstTarget}-${lastTarget}${suffix}`,
      );
    } else {
      sections.push(...steps.map((step) => stepLine(step, suffix)));
    }
  }

  return sections.join("\n").trim();
}

export function trainingPeaksWorkoutToEvent(
  workout: TrainingPeaksWorkout,
): IntervalsEventPayload | undefined {
  const workoutId = workout.workoutId;
  const workoutDay = workout.workoutDay?.slice(0, 10);
  if (!workoutId || !workoutDay) {
    return undefined;
  }

  const sport = workout.workoutTypeValueId
    ? sportTypes.get(workout.workoutTypeValueId)
    : undefined;
  const sourceText = [
    workout.description?.trim()
      ? formatTrainingPeaksText(workout.description.trim())
      : undefined,
    workout.coachComments?.trim()
      ? `Coach:\n${formatTrainingPeaksText(workout.coachComments.trim())}`
      : undefined,
  ]
    .filter((text): text is string => Boolean(text))
    .join("\n\n");
  const externalId = `tp:${workoutId}`;
  const hasWorkoutContent = Boolean(
    workout.totalTimePlanned ||
      workout.distancePlanned ||
      workout.structure ||
      workout.tssPlanned,
  );

  if (workout.workoutTypeValueId === trainingPeaksDayOffType) {
    return {
      start_date_local: `${workoutDay}T00:00:00`,
      name: "Rest Day",
      category: "NOTE",
      description: sourceText || "Rest Day",
      external_id: externalId,
    };
  }

  if (!sport || !hasWorkoutContent) {
    const title = workout.title?.trim() || "TrainingPeaks Note";
    return {
      start_date_local: `${workoutDay}T00:00:00`,
      name: title,
      category: "NOTE",
      description: sourceText || title,
      external_id: externalId,
    };
  }

  const workoutText = trainingPeaksStructureToIntervals(workout.structure, sport);
  const metrics = [
    workoutText && workout.distancePlanned != null
      ? `TrainingPeaks planned distance: ${metricText(workout.distancePlanned / 1_000)} km`
      : undefined,
    workout.tssPlanned == null
      ? undefined
      : `TrainingPeaks planned TSS: ${metricText(workout.tssPlanned)}`,
    workout.ifPlanned == null
      ? undefined
      : `TrainingPeaks planned IF: ${metricText(workout.ifPlanned)}`,
  ].filter((text): text is string => Boolean(text));
  const description =
    [sourceText, workoutText, metrics.join("\n")]
      .filter((text) => Boolean(text))
      .join("\n\n") || "Imported from TrainingPeaks.";

  const payload: IntervalsEventPayload = {
    start_date_local: `${workoutDay}T00:00:00`,
    name: workout.title?.trim() || "TrainingPeaks workout",
    category: "WORKOUT",
    type: sport,
    description,
    external_id: externalId,
  };
  if (workout.totalTimePlanned != null) {
    payload.moving_time = Math.trunc(Number(workout.totalTimePlanned) * 3600);
  }
  if (workout.distancePlanned != null && !workoutText) {
    payload.distance = Number(workout.distancePlanned);
  }
  if (workout.tssPlanned != null && !workoutText) {
    payload.icu_training_load = Math.round(Number(workout.tssPlanned));
  }
  return payload;
}
