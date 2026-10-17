import { trainingPeaksWorkoutToEvent } from "./convert.js";
import type { IntervalsApi } from "./intervals.js";
import { schedulePlannedWorkouts } from "./schedule.js";
import type {
  IntervalsEvent,
  IntervalsEventPayload,
  IntervalsActivity,
  ChangeDetail,
  SyncItem,
  SyncResult,
  TrainingPeaksWorkout,
} from "./types.js";

function naturalEventKey(event: IntervalsEvent): string {
  return [
    event.start_date_local.slice(0, 10),
    event.name ?? "",
    event.category ?? "",
    event.type ?? "",
  ].join("\u0000");
}

function naturalPayloadKey(payload: IntervalsEventPayload): string {
  return [
    payload.start_date_local.slice(0, 10),
    payload.name,
    payload.category,
    payload.type ?? "",
  ].join("\u0000");
}

function completedInIntervals(
  payload: IntervalsEventPayload,
  events: IntervalsEvent[],
  activities: IntervalsActivity[],
): IntervalsActivity | undefined {
  if (payload.category !== "WORKOUT") {
    return undefined;
  }
  const title = payload.name.trim().toLowerCase().replace(/\s+/g, " ");
  return activities.find((activity) => {
    if (activity.start_date_local.slice(0, 10) !== payload.start_date_local.slice(0, 10)) {
      return false;
    }
    if (activity.paired_event_id != null) {
      return events.some((event) => event.id === activity.paired_event_id);
    }
    const sport = activity.type?.replace(/^Virtual/, "");
    if (sport !== payload.type) {
      return false;
    }
    const activityTitle = activity.name?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";
    return activityTitle === title || activityTitle.endsWith(` - ${title}`);
  });
}

function changedFields(event: IntervalsEvent, payload: IntervalsEventPayload): string[] {
  const eventValues: Record<string, unknown> = {
    start_date_local: event.start_date_local,
    name: event.name,
    category: event.category,
    type: event.type,
    description: event.description,
    moving_time: event.moving_time,
    distance: event.distance,
    icu_training_load: event.icu_training_load,
    external_id: event.external_id,
  };
  return Object.entries(payload)
    .filter(([key, value]) => eventValues[key] !== value)
    .map(([key]) => key);
}

function durationValue(value: unknown): string {
  if (typeof value !== "number") {
    return "not set";
  }
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const seconds = value % 60;
  return [
    hours > 0 ? `${hours}h` : "",
    minutes > 0 ? `${minutes}m` : "",
    seconds > 0 ? `${seconds}s` : "",
  ]
    .filter(Boolean)
    .join(" ") || "0s";
}

function fieldValue(field: string, value: unknown, compact: boolean): string {
  if (value == null || value === "") {
    return "not set";
  }
  if (field === "start_date_local" && typeof value === "string") {
    return value.replace("T", " ").replace(/:00$/, "");
  }
  if (field === "description" && typeof value === "string") {
    return compact ? `${value.length} characters` : value || "empty";
  }
  if (field === "moving_time") {
    return durationValue(value);
  }
  if (field === "distance" && typeof value === "number") {
    return `${Number.parseFloat((value / 1_000).toFixed(3))} km`;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "changed";
}

function changeDetails(
  event: IntervalsEvent,
  payload: IntervalsEventPayload,
  fields: string[],
): ChangeDetail[] {
  const eventValues: Record<string, unknown> = {
    start_date_local: event.start_date_local,
    name: event.name,
    category: event.category,
    type: event.type,
    description: event.description,
    moving_time: event.moving_time,
    distance: event.distance,
    icu_training_load: event.icu_training_load,
    external_id: event.external_id,
  };
  const payloadValues = payload as unknown as Record<string, unknown>;
  return fields.map((field) => ({
    field,
    before: fieldValue(field, eventValues[field], false),
    after: fieldValue(field, payloadValues[field], false),
    summary: `${fieldValue(field, eventValues[field], true)} → ${fieldValue(
      field,
      payloadValues[field],
      true,
    )}`,
  }));
}

function itemFromPayload(payload: IntervalsEventPayload): SyncItem {
  return {
    externalId: payload.external_id,
    date: payload.start_date_local.slice(0, 10),
    name: payload.name,
    category: payload.category,
    ...(payload.type ? { type: payload.type } : {}),
  };
}

export interface SyncOptions {
  oldest: string;
  newest: string;
  skipDates: ReadonlySet<string>;
  dryRun: boolean;
}

export async function syncWorkouts(
  sourceWorkouts: TrainingPeaksWorkout[],
  intervals: IntervalsApi,
  options: SyncOptions,
): Promise<SyncResult> {
  const payloads: IntervalsEventPayload[] = [];
  const skipped: SyncResult["skipped"] = [];
  const seenExternalIds = new Set<string>();

  for (const workout of sourceWorkouts) {
    const workoutDay = workout.workoutDay?.slice(0, 10) ?? "";
    if (workoutDay < options.oldest || workoutDay > options.newest) {
      continue;
    }
    if (options.skipDates.has(workoutDay)) {
      skipped.push({
        ...(workout.workoutId !== undefined ? { workoutId: workout.workoutId } : {}),
        date: workoutDay,
        reason: "excluded_date",
      });
      continue;
    }
    const payload = trainingPeaksWorkoutToEvent(workout);
    if (!payload) {
      skipped.push({
        ...(workout.workoutId !== undefined ? { workoutId: workout.workoutId } : {}),
        ...(workoutDay ? { date: workoutDay } : {}),
        reason: "unsupported_or_incomplete",
      });
      continue;
    }
    if (seenExternalIds.has(payload.external_id)) {
      throw new Error(`TrainingPeaks returned duplicate workout ID ${payload.external_id}.`);
    }
    seenExternalIds.add(payload.external_id);
    payloads.push(payload);
  }

  const scheduledPayloads = schedulePlannedWorkouts(payloads);
  const [existingEvents, activities] = await Promise.all([
    intervals.getEvents(options.oldest, options.newest),
    intervals.getActivities(options.oldest, options.newest),
  ]);
  const managedEvents = existingEvents.filter((event) => event.external_id?.startsWith("tp:"));
  const existingByExternalId = new Map<string, IntervalsEvent[]>();
  for (const event of managedEvents) {
    existingByExternalId.set(event.external_id!, [
      ...(existingByExternalId.get(event.external_id!) ?? []),
      event,
    ]);
  }
  const retainedEventIds = new Set<number>();
  const untaggedByKey = new Map<string, IntervalsEvent[]>();
  for (const event of existingEvents) {
    if (event.external_id) {
      continue;
    }
    const key = naturalEventKey(event);
    untaggedByKey.set(key, [...(untaggedByKey.get(key) ?? []), event]);
  }

  const created: SyncItem[] = [];
  const updated: SyncItem[] = [];
  const unchanged: SyncItem[] = [];

  for (const payload of scheduledPayloads) {
    const matches = existingByExternalId.get(payload.external_id) ?? [];
    let existing = matches.find(
      (event) => event.start_date_local.slice(0, 10) === payload.start_date_local.slice(0, 10),
    ) ?? matches[0];
    let adopted = false;
    if (!existing) {
      const candidates = untaggedByKey.get(naturalPayloadKey(payload)) ?? [];
      if (candidates.length === 1) {
        existing = candidates.pop();
        adopted = true;
      }
    }

    const item = itemFromPayload(payload);
    const completed = completedInIntervals(
      payload,
      adopted && existing ? [existing] : matches,
      activities,
    );
    if (completed) {
      const completedEventId = completed.paired_event_id ?? existing?.id;
      if (completedEventId !== undefined) {
        retainedEventIds.add(completedEventId);
      }
      skipped.push({
        workoutId: Number(payload.external_id.slice(3)),
        date: item.date,
        name: item.name,
        reason: "completed_in_intervals",
      });
      continue;
    }
    if (existing) {
      retainedEventIds.add(existing.id);
    }
    const differences = existing ? changedFields(existing, payload) : [];
    if (existing && differences.length === 0) {
      unchanged.push({ ...item, eventId: existing.id });
    } else if (existing) {
      const saved = options.dryRun
        ? existing
        : await intervals.updateEvent(existing.id, payload);
      updated.push({
        ...item,
        eventId: saved.id,
        ...(adopted ? { adoptedExistingEvent: true } : {}),
        changedFields: differences,
        changeDetails: changeDetails(existing, payload, differences),
      });
    } else {
      const saved = options.dryRun ? undefined : await intervals.createEvent(payload);
      created.push({ ...item, ...(saved ? { eventId: saved.id } : {}) });
    }
  }

  const staleEvents = managedEvents.filter((event) => !retainedEventIds.has(event.id));
  const deleted = staleEvents
    .map((event) => ({
      eventId: event.id,
      externalId: event.external_id!,
      date: event.start_date_local.slice(0, 10),
      ...(event.name !== undefined ? { name: event.name } : {}),
    }));
  if (!options.dryRun) {
    for (const event of staleEvents) {
      await intervals.deleteEvent(event.id);
    }
  }

  return {
    dateRange: { oldest: options.oldest, newest: options.newest },
    sourceCount: sourceWorkouts.length,
    eligibleCount: scheduledPayloads.length,
    created,
    updated,
    unchanged,
    skipped,
    deleted,
    dryRun: options.dryRun,
    sourceOfTruth: "TrainingPeaks",
  };
}
