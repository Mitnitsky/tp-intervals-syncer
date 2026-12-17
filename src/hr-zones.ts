import type { IntervalsClient } from "./intervals.js";
import type { IntervalsWorkoutStep, IntervalsWorkoutTarget } from "./types.js";

type Range = [lower: number, upper: number];
type Status = "match" | "below" | "above" | "crosses" | "unlabeled" | "unavailable";

interface HrZoneStep {
  step: number;
  status: Status;
  targetBpm?: Range;
  actualZones?: string;
  intendedZone?: string;
  intendedBpm?: Range;
}

export interface HrZoneReport {
  dateRange: { oldest: string; newest: string };
  workoutsWithoutHr: number;
  workouts: Array<{ eventId: number; date: string; name: string; steps: HrZoneStep[] }>;
}

function leafSteps(steps: IntervalsWorkoutStep[]): IntervalsWorkoutStep[] {
  return steps.flatMap((step) => step.steps?.length ? leafSteps(step.steps) : [step]);
}

function targetRange(target: IntervalsWorkoutTarget | null | undefined): Range | undefined {
  const first = target?.start ?? target?.value;
  const last = target?.end ?? target?.value;
  return first != null && last != null && Number.isFinite(first) && Number.isFinite(last)
    ? [Math.min(first, last), Math.max(first, last)]
    : undefined;
}

function zoneLabel([first, last]: Range): string {
  return first === last ? `Z${first}` : `Z${first}-Z${last}`;
}

function intendedFromLabel(text: string): Range[] {
  return [...text.matchAll(/\b(?:Z|zone\s+)([1-9]\d*)(?:\s*[-–]\s*(?:Z|zone\s+)([1-9]\d*))?\b(\s+(?:pace|power|ftp)\b)?/gi)]
    .filter((match) => !match[3] && !/\b(?:pace|power|ftp)\s+$/i.test(text.slice(0, match.index)))
    .map((match) => [Number(match[1]), Number(match[2] ?? match[1])]);
}

function descriptionLabels(description: string, steps: IntervalsWorkoutStep[]): Map<IntervalsWorkoutStep, string> {
  const numeric = steps.filter((step) => ["%hr", "%lthr", "bpm"].includes(step.hr?.units ?? ""));
  const lines = [...description.matchAll(
    /^[ \t]*-[ \t]+\S+[ \t]+(?:ramp[ \t]+)?(\d+(?:\.\d+)?)(?:[ \t]*[-–][ \t]*(\d+(?:\.\d+)?))?[ \t]*(%[ \t]*(?:LTHR|HR)|bpm)\b([^\r\n]*)/gim,
  )];
  // Intervals can consume a trailing bare Z2 as a power target and omit it from step.text.
  // Only recover labels from the source lines when they align with the parsed HR targets.
  if (lines.length !== numeric.length || !numeric.every((step, index) => {
    const [, first, last, units] = lines[index]!;
    const range = targetRange(step.hr);
    const source = [Number(first), Number(last ?? first)];
    return step.hr?.units === units?.replace(/\s/g, "").toLowerCase()
      && range?.[0] === Math.min(...source) && range[1] === Math.max(...source);
  })) {
    return new Map();
  }
  return new Map(numeric.map((step, index) => [step, lines[index]![4] ?? ""]));
}

function actualZone(bpm: number, limits: number[]): string {
  const index = limits.findIndex((limit) => bpm <= limit);
  return index < 0 ? `above Z${limits.length}` : `Z${index + 1}`;
}

function checkStep(
  step: IntervalsWorkoutStep,
  index: number,
  sourceLabel: string,
  title: string,
  limits: number[],
): HrZoneStep {
  const result: HrZoneStep = { step: index + 1, status: "unavailable" };
  const nativeZone = step.hr?.units === "hr_zone" ? targetRange(step.hr) : undefined;
  const stepLabels = intendedFromLabel(`${step.text ?? ""} ${sourceLabel}`);
  const labels = stepLabels.length ? stepLabels : intendedFromLabel(title);
  const intended = nativeZone ?? (new Set(labels.map(zoneLabel)).size === 1 ? labels[0] : undefined);
  if (intended) {
    result.intendedZone = zoneLabel(intended);
  }
  const target = targetRange(step._hr);
  if (target && target[0] > 0) {
    result.targetBpm = target;
  }
  if (!result.targetBpm || !limits.length) {
    return result;
  }

  const [low, high] = result.targetBpm;
  const firstZone = actualZone(low, limits);
  const lastZone = actualZone(high, limits);
  result.actualZones = firstZone === lastZone ? firstZone : `${firstZone} to ${lastZone}`;
  if (!intended) {
    result.status = "unlabeled";
    return result;
  }
  const [first, last] = intended;
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first || last > limits.length) {
    return result;
  }

  const lower = first === 1 ? 0 : limits[first - 2]! + 1;
  const upper = limits[last - 1]!;
  result.intendedBpm = [lower, upper];
  result.status = high < lower ? "below" : low > upper ? "above"
    : low < lower || high > upper ? "crosses" : "match";
  return result;
}

export async function checkPlannedHrZones(
  intervals: Pick<IntervalsClient, "getPlannedWorkouts" | "getSportSettings">,
  oldest: string,
  newest: string,
): Promise<HrZoneReport> {
  const [events, settings] = await Promise.all([
    intervals.getPlannedWorkouts(oldest, newest),
    intervals.getSportSettings(),
  ]);
  const limitsBySport = new Map<string, number[]>();
  for (const { types, hr_zones: limits } of settings) {
    if (limits?.every((limit, index) => Number.isInteger(limit) && limit > (limits[index - 1] ?? 0))) {
      for (const type of types ?? []) {
        limitsBySport.set(type, limits);
      }
    }
  }

  const report: HrZoneReport = { dateRange: { oldest, newest }, workoutsWithoutHr: 0, workouts: [] };
  for (const event of events) {
    if (event.category !== "WORKOUT" || event.paired_activity_id) {
      continue;
    }
    const steps = leafSteps(event.workout_doc?.steps ?? []);
    if (!steps.some((step) => step.hr)) {
      report.workoutsWithoutHr += 1;
      continue;
    }
    const labels = descriptionLabels(event.description ?? "", steps);
    const name = event.name ?? `Workout ${event.id}`;
    const limits = limitsBySport.get(event.type ?? "") ?? [];
    report.workouts.push({
      eventId: event.id,
      date: event.start_date_local.slice(0, 10),
      name,
      steps: steps.flatMap((step, index) => step.hr
        ? [checkStep(step, index, labels.get(step) ?? "", steps.length === 1 ? name : "", limits)]
        : []),
    });
  }
  return report;
}
