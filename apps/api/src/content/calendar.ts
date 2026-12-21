import type { CalendarSource } from "@g-bot/adapter-kit";
import type {
  Actor,
  CalendarEntry,
  CalendarRangeInput,
  CreateCalendarEntryInput,
  UpdateCalendarEntryInput,
} from "@g-bot/contracts";
import type { PrismaClient, ThreadEvents } from "@g-bot/db";
import {
  createWorkspaceCalendarEntry,
  deleteWorkspaceCalendarEntry,
  listWorkspaceCalendarRange,
  updateWorkspaceCalendarEntry,
} from "@g-bot/db";
import { requireSpaceMembership } from "./space-membership.js";

export async function listCalendarRange(
  prisma: PrismaClient,
  actor: Actor,
  input: CalendarRangeInput,
  extraSources: readonly CalendarSource[] = [],
): Promise<CalendarEntry[]> {
  await requireSpaceMembership(prisma, actor);
  return listWorkspaceCalendarRange(
    prisma,
    actor,
    {
      from: new Date(input.from),
      to: new Date(input.to),
      includeCancelled: input.includeCancelled,
    },
    extraSources,
  );
}

export async function createCalendarEntry(
  prisma: PrismaClient,
  actor: Actor,
  input: CreateCalendarEntryInput,
  events?: ThreadEvents,
): Promise<CalendarEntry> {
  await requireSpaceMembership(prisma, actor);
  return createWorkspaceCalendarEntry(prisma, actor, input, { events });
}

export async function updateCalendarEntry(
  prisma: PrismaClient,
  actor: Actor,
  input: UpdateCalendarEntryInput,
  events?: ThreadEvents,
): Promise<CalendarEntry> {
  await requireSpaceMembership(prisma, actor);
  return updateWorkspaceCalendarEntry(prisma, actor, input, events);
}

export async function deleteCalendarEntry(
  prisma: PrismaClient,
  actor: Actor,
  recordId: string,
  events?: ThreadEvents,
): Promise<{ ok: true }> {
  await requireSpaceMembership(prisma, actor);
  return deleteWorkspaceCalendarEntry(prisma, actor, recordId, events);
}
