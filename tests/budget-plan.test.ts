import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  budgetPlanItem: { deleteMany: vi.fn() },
  budgetIncome: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  budgetCharge: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  budgetPocket: { create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn() },
  savingsBox: { findFirst: vi.fn() },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    budgetIncome: { findFirst: vi.fn() },
    budgetCharge: { findFirst: vi.fn() },
    budgetPocket: { findFirst: vi.fn() },
    budgetPlanItem: { create: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    $transaction: vi.fn((run: (client: unknown) => unknown) => run(tx)),
  },
}));

import { buildNextMonthPlan, type PlanRow } from "@/lib/budget-plan";
import { applyPlannedBudgets, removePlanItem, savePlanItem } from "@/lib/budget-plan-server";
import { db } from "@/lib/db";

const row = (over: Partial<PlanRow>): PlanRow => ({ id: "r", kind: "income", op: "update", sourceId: null, data: {}, ...over });

const base = {
  income: [{ id: "i1", label: "Salaire", amount: 2000 }],
  charges: [{ id: "c1", label: "Loyer", amount: 800, dayOfMonth: 5, savingsBoxId: null }],
  pockets: [{ id: "p1", name: "Bouffe", icon: null, color: "#000000", period: "monthly" as const, quota: 400 }],
  rows: [] as PlanRow[],
  autoCharges: [],
  expenses: [],
  weekCount: 5,
};

describe("buildNextMonthPlan", () => {
  it("mirrors the live budget when nothing is planned", () => {
    const plan = buildNextMonthPlan(base);
    expect(plan.changes).toBe(0);
    expect(plan.totals.left).toBe(800);
    expect(plan.totals.baselineLeft).toBe(800);
    expect(plan.income[0].state).toBe("same");
  });

  it("overlays edits and additions, and a live edit still shows through other fields", () => {
    const plan = buildNextMonthPlan({
      ...base,
      rows: [
        row({ sourceId: "i1", data: { amount: 2100 } }),
        row({ id: "new-charge", kind: "charge", op: "add", data: { label: "Salle", amount: 30, dayOfMonth: null, savingsBoxId: null } }),
      ],
    });
    expect(plan.income[0]).toMatchObject({ label: "Salaire", amount: 2100, state: "updated", currentAmount: 2000 });
    expect(plan.charges[1]).toMatchObject({ id: "new-charge", state: "added", currentAmount: null });
    expect(plan.totals.left).toBe(2100 - 830 - 400);
    expect(plan.totals.baselineLeft).toBe(800);
    expect(plan.changes).toBe(2);
  });

  it("keeps a removed item visible but stops counting it", () => {
    const plan = buildNextMonthPlan({ ...base, rows: [row({ kind: "pocket", op: "remove", sourceId: "p1" })] });
    expect(plan.pockets[0].state).toBe("removed");
    expect(plan.totals.pockets).toBe(0);
    expect(plan.totals.left).toBe(1200);
  });

  it("ignores a row whose live item no longer exists", () => {
    const plan = buildNextMonthPlan({ ...base, rows: [row({ sourceId: "gone", data: { amount: 1 } })] });
    expect(plan.changes).toBe(0);
    expect(plan.income).toHaveLength(1);
  });

  it("costs a weekly quota over the month's weeks", () => {
    const plan = buildNextMonthPlan({ ...base, rows: [row({ kind: "pocket", sourceId: "p1", data: { period: "weekly", quota: 100 } })] });
    expect(plan.pockets[0]).toMatchObject({ monthlyBudget: 500, currentMonthly: 400 });
    expect(plan.totals.pockets).toBe(500);
  });

  it("charges only the planned expenses a pocket doesn't absorb", () => {
    const plan = buildNextMonthPlan({
      ...base,
      expenses: [
        { pocketId: "p1", net: 450 }, // 400 absorbés, 50 de dépassement
        { pocketId: null, net: 30 },
      ],
    });
    expect(plan.pockets[0].plannedSpent).toBe(450);
    expect(plan.totals.expenses).toBe(80);
    expect(plan.totals.left).toBe(2000 - 800 - 400 - 80);
  });

  it("charges a removed pocket's planned expenses as unbudgeted", () => {
    const plan = buildNextMonthPlan({
      ...base,
      rows: [row({ kind: "pocket", op: "remove", sourceId: "p1" })],
      expenses: [{ pocketId: "p1", net: 50 }],
    });
    expect(plan.totals.expenses).toBe(50);
  });

  it("doesn't count a manual charge that duplicates an auto-versement", () => {
    const plan = buildNextMonthPlan({
      ...base,
      charges: [{ id: "c1", label: "Épargne", amount: 150, dayOfMonth: null, savingsBoxId: "b1" }],
      autoCharges: [{ id: "auto-b1", label: "Voiture", amount: 150, dayOfMonth: 1, savingsBoxId: "b1" }],
    });
    expect(plan.charges[0].duplicateOfAuto).toBe(true);
    expect(plan.totals.charges).toBe(150);
  });
});

describe("plan storage", () => {
  const params = { householdId: "h1", month: "2026-12", kind: "income" as const };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db.budgetPlanItem.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(db.budgetPlanItem.deleteMany).mockResolvedValue({ count: 1 } as never);
  });

  it("stores only the fields that differ from the live item", async () => {
    vi.mocked(db.budgetIncome.findFirst).mockResolvedValue({ id: "i1", label: "Salaire", amount: { toString: () => "2000" } } as never);
    await savePlanItem({ ...params, id: "i1", values: { label: "Salaire", amount: 2100 } });
    expect(db.budgetPlanItem.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ op: "update", data: { amount: 2100 } }) }));
  });

  it("drops the row when the value goes back to the live one", async () => {
    vi.mocked(db.budgetIncome.findFirst).mockResolvedValue({ id: "i1", label: "Salaire", amount: { toString: () => "2000" } } as never);
    await savePlanItem({ ...params, id: "i1", values: { label: "Salaire", amount: 2000 } });
    expect(db.budgetPlanItem.upsert).not.toHaveBeenCalled();
    expect(db.budgetPlanItem.deleteMany).toHaveBeenCalledWith({ where: { householdId: "h1", month: "2026-12", kind: "income", sourceId: "i1" } });
  });

  it("creates a planned addition, then edits that same row", async () => {
    await savePlanItem({ ...params, values: { label: "Prime", amount: 100 } });
    expect(db.budgetPlanItem.create).toHaveBeenCalledWith({ data: expect.objectContaining({ op: "add", data: { label: "Prime", amount: 100 } }) });

    vi.mocked(db.budgetIncome.findFirst).mockResolvedValue(null);
    expect(await savePlanItem({ ...params, id: "row-1", values: { label: "Prime", amount: 150 } })).toBe(true);
    expect(db.budgetPlanItem.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ id: "row-1", op: "add" }), data: { data: { label: "Prime", amount: 150 } } });
  });

  it("rejects an id from another household", async () => {
    vi.mocked(db.budgetIncome.findFirst).mockResolvedValue(null);
    vi.mocked(db.budgetPlanItem.updateMany).mockResolvedValue({ count: 0 } as never);
    expect(await savePlanItem({ ...params, id: "foreign", values: { label: "X", amount: 1 } })).toBe(false);
  });

  it("marks a live item removed but deletes a planned addition outright", async () => {
    vi.mocked(db.budgetIncome.findFirst).mockResolvedValueOnce({ id: "i1" } as never);
    await removePlanItem({ ...params, id: "i1" });
    expect(db.budgetPlanItem.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ op: "remove" }) }));

    vi.mocked(db.budgetIncome.findFirst).mockResolvedValueOnce(null);
    await removePlanItem({ ...params, id: "row-1" });
    expect(db.budgetPlanItem.deleteMany).toHaveBeenCalledWith({ where: expect.objectContaining({ id: "row-1", op: "add" }) });
  });
});

describe("applyPlannedBudgets", () => {
  const NOW = new Date("2026-07-01T08:00:00");

  beforeEach(() => {
    vi.clearAllMocks();
    tx.budgetPlanItem.deleteMany.mockResolvedValue({ count: 1 });
    tx.budgetPocket.count.mockResolvedValue(3);
  });

  it("leaves a plan untouched while its target month is still ahead", async () => {
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([{ id: "r1", month: "2026-08", kind: "pocket", op: "remove", sourceId: "p1", data: {} }] as never);
    expect(await applyPlannedBudgets("h1", NOW)).toBe(0);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("applies additions, edits and removals once the month has started", async () => {
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([
      { id: "r1", month: "2026-07", kind: "income", op: "update", sourceId: "i1", data: { amount: 2100 } },
      { id: "r2", month: "2026-07", kind: "charge", op: "remove", sourceId: "c1", data: {} },
      { id: "r3", month: "2026-07", kind: "pocket", op: "add", sourceId: null, data: { name: "Vacances", icon: null, color: "#000000", period: "monthly", quota: 200 } },
    ] as never);

    expect(await applyPlannedBudgets("h1", NOW)).toBe(3);
    expect(tx.budgetIncome.updateMany).toHaveBeenCalledWith({ where: { id: "i1", householdId: "h1" }, data: { amount: 2100 } });
    expect(tx.budgetCharge.deleteMany).toHaveBeenCalledWith({ where: { id: "c1", householdId: "h1" } });
    expect(tx.budgetPocket.create).toHaveBeenCalledWith({ data: expect.objectContaining({ name: "Vacances", householdId: "h1", sortOrder: 3 }) });
  });

  it("skips a row another request already claimed, so nothing is created twice", async () => {
    tx.budgetPlanItem.deleteMany.mockResolvedValue({ count: 0 });
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([
      { id: "r3", month: "2026-07", kind: "pocket", op: "add", sourceId: null, data: { name: "Vacances" } },
    ] as never);
    expect(await applyPlannedBudgets("h1", NOW)).toBe(0);
    expect(tx.budgetPocket.create).not.toHaveBeenCalled();
  });

  it("drops a charge's link to a savings box deleted in the meantime", async () => {
    tx.savingsBox.findFirst.mockResolvedValue(null);
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([
      { id: "r1", month: "2026-07", kind: "charge", op: "add", sourceId: null, data: { label: "Épargne", amount: 50, dayOfMonth: null, savingsBoxId: "gone" } },
    ] as never);
    await applyPlannedBudgets("h1", NOW);
    expect(tx.budgetCharge.create).toHaveBeenCalledWith({ data: expect.objectContaining({ savingsBoxId: null }) });
  });

  it("logs a failure instead of breaking the page, and leaves the plan to retry", async () => {
    tx.budgetIncome.updateMany.mockRejectedValueOnce(new Error("boom"));
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([{ id: "r1", month: "2026-07", kind: "income", op: "update", sourceId: "i1", data: {} }] as never);
    expect(await applyPlannedBudgets("h1", NOW)).toBe(0);
  });
});
