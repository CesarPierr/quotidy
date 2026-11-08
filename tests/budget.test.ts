import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    budgetIncome: { findMany: vi.fn() },
    budgetCharge: { findMany: vi.fn() },
    budgetPocket: { findMany: vi.fn(), update: vi.fn() },
    budgetExpense: { findMany: vi.fn() },
    budgetPlanItem: { findMany: vi.fn(), deleteMany: vi.fn() },
    savingsAutoFillRule: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { getBudgetOverview, monthKey, normalizePeriod } from "@/lib/budget";
import { db } from "@/lib/db";

const d = (s: string) => new Date(s);
// June 18 2026 → in-month week 3 (days 15–21), so weekly pockets only count
// expenses from the 15th–21st even though the month total is larger.
const NOW = new Date("2026-06-18T12:00:00");

beforeEach(() => {
  vi.clearAllMocks();

  vi.mocked(db.budgetIncome.findMany).mockResolvedValue([
    { id: "i1", label: "Salaire", amount: 2000, sortOrder: 0, createdAt: d("2026-06-01") },
  ] as never);

  vi.mocked(db.budgetCharge.findMany).mockResolvedValue([
    { id: "c1", label: "Loyer", amount: 800, dayOfMonth: 5, savingsBoxId: null, sortOrder: 0, createdAt: d("2026-06-01"), savingsBox: null },
  ] as never);

  vi.mocked(db.budgetPocket.findMany).mockResolvedValue([
    { id: "p1", name: "Alimentation", color: "#38735d", period: "monthly", quota: 400, sortOrder: 0, createdAt: d("2026-06-01") },
    { id: "p2", name: "Loisirs", color: "#2f6d88", period: "weekly", quota: 50, sortOrder: 1, createdAt: d("2026-06-01") },
  ] as never);

  vi.mocked(db.budgetExpense.findMany).mockResolvedValue([
    { id: "e1", label: "Courses", amount: 120, pocketId: "p1", spentAt: d("2026-06-10T10:00:00"), pocket: { name: "Alimentation", color: "#38735d" }, createdByMember: { displayName: "Alex" } },
    { id: "e2", label: "Ciné", amount: 30, pocketId: "p2", spentAt: d("2026-06-02T10:00:00"), pocket: { name: "Loisirs", color: "#2f6d88" }, createdByMember: null },
    { id: "e3", label: "Resto", amount: 15, pocketId: "p2", spentAt: d("2026-06-18T10:00:00"), pocket: { name: "Loisirs", color: "#2f6d88" }, createdByMember: null },
    { id: "e4", label: "Café", amount: 20, pocketId: null, spentAt: d("2026-06-15T10:00:00"), pocket: null, createdByMember: null },
  ] as never);

  vi.mocked(db.savingsAutoFillRule.findMany).mockResolvedValue([] as never);
  vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([] as never);
});

describe("normalizePeriod", () => {
  it("defaults anything but 'weekly' to monthly", () => {
    expect(normalizePeriod("weekly")).toBe("weekly");
    expect(normalizePeriod("monthly")).toBe("monthly");
    expect(normalizePeriod("bogus")).toBe("monthly");
    expect(normalizePeriod(null)).toBe("monthly");
  });
});

describe("getBudgetOverview", () => {
  it("computes the monthly account remaining = income − charges − month expenses", async () => {
    const o = await getBudgetOverview("h1", NOW);
    expect(o.totals.income).toBe(2000);
    expect(o.totals.charges).toBe(800);
    expect(o.totals.monthExpenses).toBe(185); // 120 + 30 + 15 + 20
    expect(o.totals.reste).toBe(1015); // 2000 − 800 − 185
    expect(o.totals.plannedReste).toBe(750); // 2000 − 800 − (400 + 50)
    expect(o.month).toBe("2026-06");
    expect(o.week.index).toBe(3); // days 15–21
    expect(o.week.label).toMatch(/juin/);
    expect(o.expenses.length).toBe(4);
    // Argent libre reserves each pocket's full budget: p1 monthly 400; p2 weekly
    // 50 × 5 in-month weeks = 250 → reserved 650; + uncategorised 20 →
    // 2000 − 800 − 650 − 20 = 530.
    expect(o.totals.freeMoney).toBe(530);
  });

  it("counts only charges already debited in « reste », the rest as à venir", async () => {
    // Loyer le 5 (déjà prélevé au 18) + Électricité le 25 (encore à venir).
    vi.mocked(db.budgetCharge.findMany).mockResolvedValue([
      { id: "c1", label: "Loyer", amount: 800, dayOfMonth: 5, savingsBoxId: null, sortOrder: 0, createdAt: d("2026-06-01"), savingsBox: null },
      { id: "c2", label: "Électricité", amount: 100, dayOfMonth: 25, savingsBoxId: null, sortOrder: 1, createdAt: d("2026-06-01"), savingsBox: null },
      // Pas de date → considérée prélevée le 1er.
      { id: "c3", label: "Netflix", amount: 15, dayOfMonth: null, savingsBoxId: null, sortOrder: 2, createdAt: d("2026-06-01"), savingsBox: null },
    ] as never);

    const o = await getBudgetOverview("h1", NOW);
    expect(o.totals.charges).toBe(915); // 800 + 100 + 15
    expect(o.totals.chargesPending).toBe(100); // seule l'électricité du 25
    // Solde réel aujourd'hui : les 100 € du 25 ne sont pas encore partis.
    expect(o.totals.reste).toBe(2000 - 815 - 185);
    // Une fois tout prélevé.
    expect(o.totals.restePrevu).toBe(2000 - 915 - 185);
    expect(o.charges.find((c) => c.id === "c2")?.pending).toBe(true);
    expect(o.charges.find((c) => c.id === "c1")?.pending).toBe(false);
    expect(o.charges.find((c) => c.id === "c3")?.pending).toBe(false);
    // L'argent libre reste conservateur : il retranche TOUTES les charges.
    expect(o.totals.freeMoney).toBe(2000 - 915 - 650 - 20);
  });

  it("keeps a future-dated expense out of the live balance, in « à venir »", async () => {
    vi.mocked(db.budgetExpense.findMany).mockResolvedValue([
      // Déjà dépensé (le 10, on est le 18).
      { id: "e1", label: "Courses", amount: 120, pocketId: "p1", spentAt: d("2026-06-10T10:00:00"), pocket: { name: "Alimentation", color: "#38735d" }, createdByMember: null },
      // Prévue le 25 : ne doit pas peser sur le solde du compte aujourd'hui.
      { id: "e2", label: "Billets train", amount: 90, pocketId: null, spentAt: d("2026-06-25T10:00:00"), pocket: null, createdByMember: null },
    ] as never);

    const o = await getBudgetOverview("h1", NOW);
    expect(o.totals.monthExpenses).toBe(210); // total du mois, prévu inclus
    expect(o.totals.expensesUpcoming).toBe(90);
    // Solde réel : seules les 120 € déjà dépensées sont retranchées.
    expect(o.totals.reste).toBe(2000 - 800 - 120);
    // Projection : tout est retranché.
    expect(o.totals.restePrevu).toBe(2000 - 800 - 210);
    expect(o.expenses.find((e) => e.id === "e2")?.upcoming).toBe(true);
    expect(o.expenses.find((e) => e.id === "e1")?.upcoming).toBe(false);
    // Argent libre : conservateur, la dépense prévue reste comptée.
    expect(o.totals.freeMoney).toBe(2000 - 800 - 650 - 90);
  });

  it("exposes next month's budget without touching the current one", async () => {
    vi.mocked(db.budgetPlanItem.findMany).mockResolvedValue([
      { id: "r1", kind: "pocket", op: "update", sourceId: "p1", data: { quota: 450 } },
      { id: "r2", kind: "income", op: "add", sourceId: null, data: { label: "Prime", amount: 100 } },
    ] as never);
    vi.mocked(db.budgetExpense.findMany).mockResolvedValue([] as never);

    const o = await getBudgetOverview("h1", NOW);
    expect(o.next.month).toBe("2026-07");
    expect(o.next.label).toMatch(/juillet/);
    expect(o.pockets[0].quota).toBe(400);
    expect(o.totals.income).toBe(2000);
    expect(o.next.pockets[0].quota).toBe(450);
    expect(o.next.pockets[0].state).toBe("updated");
    expect(o.next.income.map((i) => i.label)).toEqual(["Salaire", "Prime"]);
    expect(o.next.changes).toBe(2);
    // Juillet compte 5 blocs de 7 jours : p2 hebdo = 50 × 5 = 250.
    expect(o.next.totals.left).toBe(2100 - 800 - 450 - 250);
    expect(o.next.totals.baselineLeft).toBe(2000 - 800 - 400 - 250);
  });

  it("only counts an auto-versement next month if it is active then", async () => {
    vi.mocked(db.savingsAutoFillRule.findMany).mockResolvedValue([
      { boxId: "b1", amount: 50, type: "monthly_simple", interval: 1, weekdays: null, dayOfMonth: 1, startsOn: d("2026-07-10"), endsOn: null, box: { id: "b1", name: "Voiture" } },
      { boxId: "b2", amount: 70, type: "monthly_simple", interval: 1, weekdays: null, dayOfMonth: 1, startsOn: d("2026-01-01"), endsOn: d("2026-06-30"), box: { id: "b2", name: "Fini" } },
    ] as never);

    const o = await getBudgetOverview("h1", NOW);
    expect(o.next.charges.filter((c) => c.isAuto).map((c) => c.label)).toEqual(["Voiture"]);
    expect(o.next.totals.charges).toBe(850);
  });

  it("classifies the month's spending by type for the Analyse panel", async () => {
    const o = await getBudgetOverview("h1", NOW);
    expect(o.analysis.total).toBe(185);
    // p1=120, p2=30+15=45, uncategorised=20 → biggest first.
    expect(o.analysis.byType.map((t) => [t.name, t.amount])).toEqual([
      ["Alimentation", 120],
      ["Loisirs", 45],
      ["Sans poste", 20],
    ]);
    // By date: Ciné 30 → S1 (2nd), Courses 120 → S2 (10th), Resto 15 + Café 20 → S3 (15th/18th).
    const wk = Object.fromEntries(o.analysis.byWeek.map((w) => [w.label, w.amount]));
    expect(wk.S1).toBe(30);
    expect(wk.S2).toBe(120);
    expect(wk.S3).toBe(35);
  });

  it("tracks a monthly pocket against the whole month", async () => {
    const o = await getBudgetOverview("h1", NOW);
    const p1 = o.pockets.find((p) => p.id === "p1")!;
    expect(p1.period).toBe("monthly");
    expect(p1.spent).toBe(120);
    expect(p1.remaining).toBe(280);
    expect(p1.over).toBe(false);
  });

  it("tracks a weekly pocket against the in-month week only (not the whole month)", async () => {
    const o = await getBudgetOverview("h1", NOW);
    const p2 = o.pockets.find((p) => p.id === "p2")!;
    expect(p2.period).toBe("weekly");
    // Month total for p2 is 45 (30 on the 2nd + 15 on the 18th) but week 3
    // (15–21) only contains the 15 from the 18th.
    expect(p2.spent).toBe(15);
    expect(p2.remaining).toBe(35);
    expect(p2.over).toBe(false);
  });

  it("flags an over-budget pocket", async () => {
    vi.mocked(db.budgetExpense.findMany).mockResolvedValue([
      { id: "e1", label: "Courses", amount: 500, pocketId: "p1", spentAt: d("2026-06-10T10:00:00"), pocket: { name: "Alimentation", color: "#38735d" }, createdByMember: null },
    ] as never);
    const o = await getBudgetOverview("h1", NOW);
    const p1 = o.pockets.find((p) => p.id === "p1")!;
    expect(p1.spent).toBe(500);
    expect(p1.over).toBe(true);
    expect(p1.remaining).toBe(-100);
  });

  it("nets received refunds out of expenses and sums what's still owed", async () => {
    vi.mocked(db.budgetIncome.findMany).mockResolvedValue([
      { id: "i1", label: "Salaire", amount: 1000, sortOrder: 0, createdAt: d("2026-06-01") },
    ] as never);
    vi.mocked(db.budgetCharge.findMany).mockResolvedValue([] as never);
    vi.mocked(db.budgetPocket.findMany).mockResolvedValue([] as never);
    vi.mocked(db.budgetExpense.findMany).mockResolvedValue([
      // Pending: paid 50, expect 30 back, nothing received yet → net 50, owed 30.
      { id: "r1", label: "Médecin", amount: 50, refundExpected: 30, refundedAmount: null, pocketId: null, spentAt: d("2026-06-18T10:00:00"), pocket: null, createdByMember: null },
      // Fully refunded: paid 40, got 40 back → net 0, owed 0 (not pending).
      { id: "r2", label: "Kiné", amount: 40, refundExpected: 40, refundedAmount: 40, pocketId: null, spentAt: d("2026-06-17T10:00:00"), pocket: null, createdByMember: null },
    ] as never);

    const o = await getBudgetOverview("h1", NOW);
    expect(o.totals.monthExpenses).toBe(50); // (50−0) + (40−40)
    expect(o.totals.reste).toBe(950); // 1000 − 0 − 50
    expect(o.totals.awaitingRefund).toBe(30); // only r1 still owed
    expect(o.refunds.map((r) => r.id)).toEqual(["r1"]);
    expect(o.refunds[0]?.outstanding).toBe(30);
  });

  it("surfaces active auto-versements as derived charges and flags manual duplicates", async () => {
    vi.mocked(db.budgetIncome.findMany).mockResolvedValue([
      { id: "i1", label: "Salaire", amount: 2000, sortOrder: 0, createdAt: d("2026-06-01") },
    ] as never);
    vi.mocked(db.budgetCharge.findMany).mockResolvedValue([
      { id: "c1", label: "Loyer", amount: 800, dayOfMonth: 5, savingsBoxId: null, sortOrder: 0, createdAt: d("2026-06-01"), savingsBox: null },
      { id: "c2", label: "Épargne (manuel)", amount: 150, dayOfMonth: null, savingsBoxId: "box1", sortOrder: 1, createdAt: d("2026-06-01"), savingsBox: { name: "Précaution" } },
    ] as never);
    vi.mocked(db.budgetPocket.findMany).mockResolvedValue([] as never);
    vi.mocked(db.budgetExpense.findMany).mockResolvedValue([] as never);
    vi.mocked(db.savingsAutoFillRule.findMany).mockResolvedValue([
      { boxId: "box1", amount: 150, type: "monthly_simple", interval: 1, weekdays: null, dayOfMonth: 5, startsOn: d("2026-01-01"), endsOn: null, isPaused: false, box: { id: "box1", name: "Précaution" } },
    ] as never);

    const o = await getBudgetOverview("h1", NOW);
    const auto = o.charges.find((c) => c.isAuto);
    expect(auto?.amount).toBe(150); // monthly_simple → exact
    expect(auto?.savingsBoxId).toBe("box1");
    const dup = o.charges.find((c) => c.id === "c2");
    expect(dup?.duplicateOfAuto).toBe(true);
    // Loyer 800 (counted) + auto 150; the duplicate manual 150 is NOT counted.
    expect(o.totals.charges).toBe(950);
  });
});

describe("monthKey", () => {
  it("pads the month so keys sort chronologically as strings", () => {
    expect(monthKey(new Date("2026-06-18T12:00:00"))).toBe("2026-06");
    expect(monthKey(new Date("2026-12-31T12:00:00"))).toBe("2026-12");
    expect(monthKey(new Date("2027-01-01T12:00:00"))).toBe("2027-01");
    expect("2026-09" < "2026-10").toBe(true);
  });
});
