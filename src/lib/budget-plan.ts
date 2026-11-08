/**
 * « Mois prochain » — pure merge of the live budget with the planned differences.
 * The plan stores only what differs (one row per added, edited or removed item), so
 * anything edited in the current month still flows into next month unless the plan
 * overrides that item. No server or DB import: the client uses these types too.
 */

export type BudgetPeriod = "monthly" | "weekly";
export type PlanKind = "income" | "charge" | "pocket";
export type PlanOp = "add" | "update" | "remove";
export type PlanState = "same" | "added" | "updated" | "removed";

export const PLAN_KINDS: readonly PlanKind[] = ["income", "charge", "pocket"];

export type PlanRow = {
  id: string;
  kind: string;
  op: string;
  sourceId: string | null;
  data: unknown;
};

export type LiveIncome = { id: string; label: string; amount: number };
export type LiveCharge = { id: string; label: string; amount: number; dayOfMonth: number | null; savingsBoxId: string | null };
export type LivePocket = { id: string; name: string; icon: string | null; color: string; period: BudgetPeriod; quota: number };

export type PlannedIncome = LiveIncome & { state: PlanState; currentAmount: number | null };
export type PlannedCharge = LiveCharge & {
  state: PlanState;
  currentAmount: number | null;
  /** Derived from a savings auto-versement: read-only here, managed in the box. */
  isAuto: boolean;
  /** Manual charge duplicating an auto-versement: shown, not counted. */
  duplicateOfAuto: boolean;
};
export type PlannedPocket = LivePocket & {
  state: PlanState;
  /** Cost over next month: a weekly quota is multiplied by its in-month weeks. */
  monthlyBudget: number;
  currentMonthly: number | null;
  /** Already dated next month on this pocket (real expenses). */
  plannedSpent: number;
};

export type NextMonthTotals = {
  income: number;
  charges: number;
  pockets: number;
  /** Planned expenses a pocket doesn't absorb: unbudgeted, or over its quota. */
  expenses: number;
  left: number;
  /** Same computation without any planned change, to show the plan's effect. */
  baselineLeft: number;
};

export type NextMonthPlan = {
  income: PlannedIncome[];
  charges: PlannedCharge[];
  pockets: PlannedPocket[];
  totals: NextMonthTotals;
  changes: number;
};

/** "YYYY-MM" key used to stamp a plan with the month it applies to. */
export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

/** The month after `date`, as a Date on its 1st (safe across year boundaries). */
export function startOfNextMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 1);
}

export function normalizePeriod(value: string | null | undefined): BudgetPeriod {
  return value === "weekly" ? "weekly" : "monthly";
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function overlay<T extends { id: string }>(kind: PlanKind, live: T[], rows: PlanRow[]) {
  const ofKind = rows.filter((row) => row.kind === kind);
  const bySource = new Map(ofKind.filter((row) => row.sourceId).map((row) => [row.sourceId as string, row]));

  const kept = live.map((item) => {
    const row = bySource.get(item.id);
    if (!row) return { values: item, live: item as T | null, state: "same" as PlanState };
    if (row.op === "remove") return { values: item, live: item as T | null, state: "removed" as PlanState };
    return { values: { ...item, ...(row.data as Partial<T>) }, live: item as T | null, state: "updated" as PlanState };
  });
  const added = ofKind
    .filter((row) => row.op === "add")
    .map((row) => ({ values: { ...(row.data as T), id: row.id }, live: null as T | null, state: "added" as PlanState }));

  return [...kept, ...added];
}

export function buildNextMonthPlan(input: {
  income: LiveIncome[];
  charges: LiveCharge[];
  pockets: LivePocket[];
  rows: PlanRow[];
  /** Auto-versements active next month; they can't be planned, only displayed. */
  autoCharges: { id: string; label: string; amount: number; dayOfMonth: number | null; savingsBoxId: string }[];
  /** Real expenses dated next month, net of refunds. */
  expenses: { pocketId: string | null; net: number }[];
  weekCount: number;
}): NextMonthPlan {
  const { rows, weekCount } = input;
  const monthly = (quota: number, period: BudgetPeriod) => (period === "weekly" ? quota * weekCount : quota);

  const spentByPocket = new Map<string, number>();
  for (const expense of input.expenses) {
    if (expense.pocketId) spentByPocket.set(expense.pocketId, (spentByPocket.get(expense.pocketId) ?? 0) + expense.net);
  }
  const autoBoxIds = new Set(input.autoCharges.map((charge) => charge.savingsBoxId));
  const autoCharges: PlannedCharge[] = input.autoCharges.map((charge) => ({
    ...charge,
    state: "same",
    currentAmount: charge.amount,
    isAuto: true,
    duplicateOfAuto: false,
  }));

  const income: PlannedIncome[] = overlay("income", input.income, rows).map((item) => ({
    ...item.values,
    state: item.state,
    currentAmount: item.live?.amount ?? null,
  }));
  const charges: PlannedCharge[] = [
    ...overlay("charge", input.charges, rows).map((item) => ({
      ...item.values,
      state: item.state,
      currentAmount: item.live?.amount ?? null,
      isAuto: false,
      duplicateOfAuto: item.values.savingsBoxId != null && autoBoxIds.has(item.values.savingsBoxId),
    })),
    ...autoCharges,
  ];
  const pockets: PlannedPocket[] = overlay("pocket", input.pockets, rows).map((item) => ({
    ...item.values,
    state: item.state,
    monthlyBudget: round2(monthly(item.values.quota, item.values.period)),
    currentMonthly: item.live ? round2(monthly(item.live.quota, item.live.period)) : null,
    plannedSpent: spentByPocket.get(item.values.id) ?? 0,
  }));

  const totalExpenses = input.expenses.reduce((sum, expense) => sum + expense.net, 0);
  const allocate = (budgets: { id: string; budget: number }[], incomeTotal: number, chargesTotal: number) => {
    const pocketsTotal = budgets.reduce((sum, pocket) => sum + pocket.budget, 0);
    const absorbed = budgets.reduce((sum, pocket) => sum + Math.min(pocket.budget, spentByPocket.get(pocket.id) ?? 0), 0);
    const expenses = totalExpenses - absorbed;
    return { pocketsTotal, expenses, left: incomeTotal - chargesTotal - pocketsTotal - expenses };
  };

  const incomeTotal = income.filter((item) => item.state !== "removed").reduce((sum, item) => sum + item.amount, 0);
  const chargesTotal = charges
    .filter((item) => item.state !== "removed" && !item.duplicateOfAuto)
    .reduce((sum, item) => sum + item.amount, 0);
  const planned = allocate(
    pockets.filter((item) => item.state !== "removed").map((item) => ({ id: item.id, budget: item.monthlyBudget })),
    incomeTotal,
    chargesTotal,
  );
  const baseline = allocate(
    input.pockets.map((item) => ({ id: item.id, budget: monthly(item.quota, item.period) })),
    input.income.reduce((sum, item) => sum + item.amount, 0),
    input.charges
      .filter((item) => item.savingsBoxId == null || !autoBoxIds.has(item.savingsBoxId))
      .reduce((sum, item) => sum + item.amount, 0) + input.autoCharges.reduce((sum, item) => sum + item.amount, 0),
  );

  const changes = [...income, ...charges, ...pockets].filter((item) => item.state !== "same").length;

  return {
    income,
    charges,
    pockets,
    changes,
    totals: {
      income: round2(incomeTotal),
      charges: round2(chargesTotal),
      pockets: round2(planned.pocketsTotal),
      expenses: round2(planned.expenses),
      left: round2(planned.left),
      baselineLeft: round2(baseline.left),
    },
  };
}
