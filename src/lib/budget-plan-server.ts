import "server-only";

import type { Prisma } from "@prisma/client";

import { logWarn } from "@/lib/logger";
import { db } from "@/lib/db";
import { monthKey, type PlanKind } from "@/lib/budget-plan";

export type PlanValues =
  | { label: string; amount: number }
  | { label: string; amount: number; dayOfMonth: number | null; savingsBoxId: string | null }
  | { name: string; icon: string | null; color: string; period: string; quota: number };

type Tx = Prisma.TransactionClient;

function findLive(kind: PlanKind, id: string, householdId: string) {
  const where = { id, householdId };
  if (kind === "income") return db.budgetIncome.findFirst({ where });
  if (kind === "charge") return db.budgetCharge.findFirst({ where });
  return db.budgetPocket.findFirst({ where });
}

const comparable = (value: unknown) => (value != null && typeof value === "object" ? Number(value) : (value ?? null));

/**
 * Add or edit an item for next month. On a live item only the fields that differ
 * are stored, and a row equal to the live item is dropped, so « modifié » never
 * shows for a value that was merely retyped.
 */
export async function savePlanItem(params: { householdId: string; month: string; kind: PlanKind; id?: string; values: PlanValues }) {
  const { householdId, month, kind, id, values } = params;
  const data = values as Prisma.InputJsonObject;

  if (!id) {
    await db.budgetPlanItem.create({ data: { householdId, month, kind, op: "add", data } });
    return true;
  }

  const live = (await findLive(kind, id, householdId)) as Record<string, unknown> | null;
  if (!live) {
    const res = await db.budgetPlanItem.updateMany({ where: { id, householdId, month, kind, op: "add" }, data: { data } });
    return res.count > 0;
  }

  const changed = Object.fromEntries(
    Object.entries(values).filter(([field, value]) => comparable(live[field]) !== comparable(value)),
  ) as Prisma.InputJsonObject;

  if (Object.keys(changed).length === 0) {
    await db.budgetPlanItem.deleteMany({ where: { householdId, month, kind, sourceId: id } });
    return true;
  }
  await db.budgetPlanItem.upsert({
    where: { householdId_month_kind_sourceId: { householdId, month, kind, sourceId: id } },
    create: { householdId, month, kind, op: "update", sourceId: id, data: changed },
    update: { op: "update", data: changed },
  });
  return true;
}

/** Remove an item from next month: a live one is marked, a planned addition is dropped. */
export async function removePlanItem(params: { householdId: string; month: string; kind: PlanKind; id: string }) {
  const { householdId, month, kind, id } = params;
  const live = await findLive(kind, id, householdId);
  if (!live) {
    const res = await db.budgetPlanItem.deleteMany({ where: { id, householdId, month, kind, op: "add" } });
    return res.count > 0;
  }
  await db.budgetPlanItem.upsert({
    where: { householdId_month_kind_sourceId: { householdId, month, kind, sourceId: id } },
    create: { householdId, month, kind, op: "remove", sourceId: id, data: {} },
    update: { op: "remove", data: {} },
  });
  return true;
}

/** Undo the planned change on one live item. */
export async function revertPlanItem(params: { householdId: string; month: string; kind: PlanKind; id: string }) {
  const { householdId, month, kind, id } = params;
  await db.budgetPlanItem.deleteMany({ where: { householdId, month, kind, sourceId: id } });
}

export async function resetPlan(params: { householdId: string; month: string }) {
  await db.budgetPlanItem.deleteMany({ where: params });
}

type IncomeData = { label: string; amount: number };
type ChargeData = IncomeData & { dayOfMonth: number | null; savingsBoxId: string | null };
type PocketData = { name: string; icon: string | null; color: string; period: string; quota: number };

async function applyRow(
  tx: Tx,
  householdId: string,
  row: { kind: string; op: string; sourceId: string | null; data: Prisma.JsonValue },
) {
  const where = { id: row.sourceId ?? "", householdId };
  const scope = { householdId };

  if (row.kind === "income") {
    const data = row.data as IncomeData;
    if (row.op === "remove") await tx.budgetIncome.deleteMany({ where });
    else if (row.op === "update") await tx.budgetIncome.updateMany({ where, data });
    else await tx.budgetIncome.create({ data: { ...data, ...scope, sortOrder: await tx.budgetIncome.count({ where: scope }) } });
    return;
  }

  if (row.kind === "charge") {
    if (row.op === "remove") {
      await tx.budgetCharge.deleteMany({ where });
      return;
    }
    const data = row.data as ChargeData;
    // The savings box may have been deleted since the plan was written.
    const box = data.savingsBoxId
      ? await tx.savingsBox.findFirst({ where: { id: data.savingsBoxId, householdId }, select: { id: true } })
      : null;
    const values = data.savingsBoxId && !box ? { ...data, savingsBoxId: null } : data;
    if (row.op === "update") await tx.budgetCharge.updateMany({ where, data: values });
    else await tx.budgetCharge.create({ data: { ...values, ...scope, sortOrder: await tx.budgetCharge.count({ where: scope }) } });
    return;
  }

  if (row.kind === "pocket") {
    const data = row.data as PocketData;
    if (row.op === "remove") await tx.budgetPocket.deleteMany({ where });
    else if (row.op === "update") await tx.budgetPocket.updateMany({ where, data });
    else await tx.budgetPocket.create({ data: { ...data, ...scope, sortOrder: await tx.budgetPocket.count({ where: scope }) } });
  }
}

/**
 * Apply every planned change whose target month has started, so the switch needs
 * no cron: it runs before the overview is read. Each row is claimed by deleting it,
 * which makes two concurrent page loads apply it only once. A failure is logged and
 * retried on the next load rather than breaking the budget page.
 */
export async function applyPlannedBudgets(householdId: string, now: Date = new Date()): Promise<number> {
  const currentKey = monthKey(now);
  const rows = await db.budgetPlanItem.findMany({
    where: { householdId },
    orderBy: [{ month: "asc" }, { createdAt: "asc" }],
  });
  const due = rows.filter((row) => row.month <= currentKey);
  if (due.length === 0) return 0;

  try {
    return await db.$transaction(async (tx) => {
      let applied = 0;
      for (const row of due) {
        const claim = await tx.budgetPlanItem.deleteMany({ where: { id: row.id } });
        if (claim.count === 0) continue;
        await applyRow(tx, householdId, row);
        applied += 1;
      }
      return applied;
    });
  } catch (error) {
    logWarn("budget.apply_plan_failed", { householdId, error: error instanceof Error ? error.message : String(error) });
    return 0;
  }
}
