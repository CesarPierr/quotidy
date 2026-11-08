import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dbMocks = vi.hoisted(() => ({
  householdFindUnique: vi.fn(),
  taskTemplateFindMany: vi.fn(),
  taskOccurrenceFindFirst: vi.fn(),
  taskOccurrenceFindMany: vi.fn(),
  taskOccurrenceCreate: vi.fn(),
  taskOccurrenceUpdate: vi.fn(),
  taskOccurrenceUpdateMany: vi.fn(),
  recurrenceRuleUpdate: vi.fn(),
  occurrenceActionLogCreate: vi.fn(),
  householdHolidayFindMany: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    household: { findUnique: dbMocks.householdFindUnique },
    taskTemplate: { findMany: dbMocks.taskTemplateFindMany },
    taskOccurrence: {
      findFirst: dbMocks.taskOccurrenceFindFirst,
      findMany: dbMocks.taskOccurrenceFindMany,
      create: dbMocks.taskOccurrenceCreate,
      update: dbMocks.taskOccurrenceUpdate,
      updateMany: dbMocks.taskOccurrenceUpdateMany,
    },
    recurrenceRule: { update: dbMocks.recurrenceRuleUpdate },
    occurrenceActionLog: { create: dbMocks.occurrenceActionLogCreate },
    householdHoliday: { findMany: dbMocks.householdHolidayFindMany },
  },
}));

import { format } from "date-fns";

import { generateOccurrences } from "@/lib/scheduling/generator";
import { generateRecurrenceDates } from "@/lib/scheduling/recurrence";
import { realignOverdueRecurrences, syncHouseholdOccurrences } from "@/lib/scheduling/service";

const ymd = (date: Date) => format(date, "yyyy-MM-dd");
const local = (y: number, m: number, day: number) => new Date(y, m - 1, day);

const member = { id: "m1", displayName: "A", isActive: true, availabilities: [] };
const assignmentRule = { mode: "fixed", eligibleMemberIds: ["m1"], rotationOrder: ["m1"], fixedMemberId: "m1", config: null };

function sliding(type: string, interval: number, anchorDate: Date, extra: Record<string, unknown> = {}) {
  return { id: "rule", type, mode: "SLIDING", interval, weekdays: null, dayOfMonth: null, anchorDate, dueOffsetDays: 0, config: null, ...extra };
}

function row(id: string, scheduledDate: Date, status: string, key: string, isManuallyModified = false) {
  return { id, taskTemplateId: "t1", scheduledDate, dueDate: scheduledDate, status, sourceGenerationKey: key, assignedMemberId: "m1", isManuallyModified, createdAt: scheduledDate };
}

function household(rule: unknown, occurrences: unknown[]) {
  return {
    id: "h1",
    members: [member],
    tasks: [{
      id: "t1",
      householdId: "h1",
      title: "Tâche",
      estimatedMinutes: 10,
      startsOn: local(2026, 1, 1),
      endsOn: null,
      lastCompletedAt: null,
      recurrenceRule: rule,
      assignmentRule,
      occurrences,
    }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 1, 12));
  dbMocks.taskOccurrenceFindMany.mockResolvedValue([]);
  dbMocks.taskOccurrenceCreate.mockImplementation(async ({ data }) => ({ id: "created", ...data }));
  dbMocks.householdHolidayFindMany.mockResolvedValue([]);
});

afterEach(() => vi.useRealTimers());

describe("monthly occurrences at a month change", () => {
  it("keeps the slot of a month whose 1st is before the window start", () => {
    // Le 01/11, la fenêtre démarre le 02/10 : le créneau du 30/10 y est bien.
    const dates = generateRecurrenceDates(
      sliding("monthly_simple", 1, local(2026, 9, 30)) as never,
      local(2026, 10, 2),
      local(2026, 12, 31),
      { baseDate: local(2026, 9, 30), baseIndex: 5 },
    );
    expect(dates.map(ymd)).toEqual(["2026-10-30", "2026-11-30", "2026-12-30"]);
  });

  it("still excludes a candidate that really is before the window", () => {
    const dates = generateRecurrenceDates(
      { ...sliding("monthly_simple", 1, local(2026, 9, 5)), mode: "FIXED" } as never,
      local(2026, 10, 10),
      local(2026, 11, 30),
    );
    expect(dates.map(ymd)).toEqual(["2026-11-05"]);
  });
});

describe("weekly SLIDING completed off its weekday", () => {
  it("does not reuse the completed row's key and lose the next slot", () => {
    const generated = generateOccurrences({
      template: {
        id: "t1",
        householdId: "h1",
        title: "Hebdo",
        estimatedMinutes: 10,
        startsOn: local(2026, 1, 1),
        recurrence: { type: "weekly", mode: "SLIDING", interval: 1, weekdays: [1], anchorDate: local(2026, 1, 5), dueOffsetDays: 0 },
        assignment: { mode: "fixed", eligibleMemberIds: ["m1"], rotationOrder: ["m1"], fixedMemberId: "m1" },
      } as never,
      members: [{ id: "m1", displayName: "A", isActive: true }],
      absences: [],
      // Fait un jeudi (29/10) alors que la tâche tombe le lundi.
      existingOccurrences: [{ sourceGenerationKey: "t1:sliding:5", scheduledDate: local(2026, 10, 29), dueDate: local(2026, 10, 29), assignedMemberId: "m1", status: "completed", isManuallyModified: true }],
      rangeStart: local(2026, 10, 2),
      rangeEnd: local(2026, 11, 20),
    });
    expect(generated[0]?.sourceGenerationKey).toBe("t1:sliding:6");
    expect(ymd(generated[0]!.scheduledDate)).toBe("2026-11-02");
  });
});

describe("realignOverdueRecurrences on SLIDING tasks", () => {
  it("does not rewrite the anchor: it would orphan the overdue row", async () => {
    dbMocks.taskTemplateFindMany.mockResolvedValue([{ id: "t1", recurrenceRule: sliding("monthly_simple", 3, local(2026, 7, 23)) }]);
    dbMocks.taskOccurrenceFindFirst.mockResolvedValueOnce({ scheduledDate: local(2026, 10, 23) }).mockResolvedValueOnce(null);
    await realignOverdueRecurrences("h1");
    expect(dbMocks.recurrenceRuleUpdate).not.toHaveBeenCalled();
  });
});

describe("orphan cancellation", () => {
  const cancelled = () => dbMocks.taskOccurrenceUpdateMany.mock.calls.at(-1)![0].where;

  it("does not cancel an undone overdue row just because it is no longer generated", async () => {
    dbMocks.householdFindUnique.mockResolvedValue(household(sliding("every_x_days", 7, local(2026, 12, 1)), [row("late", local(2026, 10, 20), "overdue", "t1:sliding:3")]));
    await syncHouseholdOccurrences("h1");
    const where = cancelled();
    expect(where.status).toBeUndefined();
    expect(where.OR).toEqual([{ status: { in: ["planned", "due"] } }]);
  });

  it("cancels an overdue row superseded by a later completion", async () => {
    const done = row("done", local(2026, 10, 28), "completed", "t1:sliding:4", true);
    dbMocks.taskOccurrenceFindMany.mockResolvedValueOnce([done]);
    dbMocks.householdFindUnique.mockResolvedValue(household(sliding("every_x_days", 7, local(2026, 1, 1)), [done, row("late", local(2026, 10, 20), "overdue", "t1:sliding:3")]));
    await syncHouseholdOccurrences("h1");
    expect(cancelled().OR).toContainEqual({ status: "overdue", scheduledDate: { lt: done.scheduledDate } });
  });

  it("still cancels every stale open row on an explicit overwrite", async () => {
    dbMocks.householdFindUnique.mockResolvedValue(household(sliding("every_x_days", 7, local(2026, 1, 1)), []));
    await syncHouseholdOccurrences("h1", { forceOverwriteManual: true });
    expect(cancelled().status).toEqual({ in: ["planned", "due", "overdue"] });
  });
});

describe("tasks whose next slot is beyond the generation window", () => {
  it("materialises the next slot of a long-interval task so it stays visible", async () => {
    // Balcons : tous les 3 mois, fait le 31/10 → prochain 31/01, hors fenêtre de 60 j.
    const done = row("done", local(2026, 10, 31), "completed", "t1:sliding:2", true);
    dbMocks.taskOccurrenceFindMany.mockResolvedValueOnce([done]);
    dbMocks.householdFindUnique.mockResolvedValue(household(sliding("monthly_simple", 3, local(2026, 4, 23)), [done]));
    await syncHouseholdOccurrences("h1");
    expect(dbMocks.taskOccurrenceCreate).toHaveBeenCalledTimes(1);
    const data = dbMocks.taskOccurrenceCreate.mock.calls[0][0].data;
    expect(ymd(data.scheduledDate)).toBe("2027-01-31");
    expect(data.sourceGenerationKey).toBe("t1:sliding:3");
  });

  it("does not look further ahead when the window already holds a slot", async () => {
    const done = row("done", local(2026, 10, 31), "completed", "t1:sliding:2", true);
    dbMocks.taskOccurrenceFindMany.mockResolvedValueOnce([done]);
    dbMocks.householdFindUnique.mockResolvedValue(household(sliding("every_x_days", 30, local(2026, 4, 23)), [done]));
    await syncHouseholdOccurrences("h1");
    const dates = dbMocks.taskOccurrenceCreate.mock.calls.map((call) => ymd(call[0].data.scheduledDate));
    expect(dates).toEqual(["2026-11-30", "2026-12-30"]);
  });
});
