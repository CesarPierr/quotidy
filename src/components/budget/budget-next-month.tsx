"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { CalendarClock, Plus, Receipt, Repeat, RotateCcw, Trash2, TrendingUp, Undo2, Wallet } from "lucide-react";

import { ChargeEditor, ExpenseEditor, IncomeEditor, PocketEditor } from "@/components/budget/budget-editors";
import { useToast } from "@/components/ui/toast";
import type { BudgetOverview, SerializedExpense } from "@/lib/budget";
import type { PlanKind, PlanState, PlannedCharge, PlannedIncome, PlannedPocket } from "@/lib/budget-plan";
import { formatCurrency } from "@/lib/savings/currency";
import { cn } from "@/lib/utils";

type Mutate = (fields: Record<string, string>) => Promise<boolean>;

type Sheet =
  | { kind: "income"; entity?: PlannedIncome }
  | { kind: "charge"; entity?: PlannedCharge }
  | { kind: "pocket"; entity?: PlannedPocket }
  | { kind: "expense"; entity?: SerializedExpense }
  | null;

function parseAmount(value: string): number | null {
  const n = Number.parseFloat(value.replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}

const signed = (n: number) => `${n > 0 ? "+" : "−"}${formatCurrency(Math.abs(n))}`;

/** Amount typed in place: the change is saved on blur or Enter, without a form. */
function AmountInput({
  label,
  value,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onCommit: (amount: number) => Promise<void>;
}) {
  const { error: showError } = useToast();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? String(value).replace(".", ",");

  const commit = async () => {
    if (draft === null) return;
    const amount = parseAmount(draft);
    if (amount === null) showError("Montant invalide.");
    else if (amount !== value) await onCommit(amount);
    setDraft(null);
  };

  return (
    <span className="relative w-24 shrink-0">
      {/* `.field` sets its own width and padding: the wrapper sizes it, and the
          inline padding keeps the amount clear of the € sign. */}
      <input
        aria-label={label}
        className="field h-11 text-right font-bold tabular-nums"
        style={{ paddingRight: "1.5rem", paddingLeft: "0.5rem" }}
        disabled={disabled}
        inputMode="decimal"
        onBlur={() => void commit()}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        value={shown}
      />
      <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs font-semibold text-ink-400">€</span>
    </span>
  );
}

function StateBadge({ state }: { state: PlanState }) {
  if (state === "added") return <span className="rounded-full bg-sky-600/10 px-1.5 py-0.5 text-[0.6rem] font-bold text-sky-700">nouveau</span>;
  if (state === "updated") return <span className="rounded-full bg-sky-600/10 px-1.5 py-0.5 text-[0.6rem] font-bold text-sky-700">modifié</span>;
  if (state === "removed") return <span className="rounded-full bg-red-500/10 px-1.5 py-0.5 text-[0.6rem] font-bold text-red-700">retiré</span>;
  return null;
}

function PlanRowShell({
  title,
  hint,
  state,
  leading,
  online,
  busy,
  onEdit,
  amount,
  onRemove,
  onRevert,
}: {
  title: string;
  hint?: string;
  state: PlanState;
  leading?: ReactNode;
  online: boolean;
  busy: boolean;
  onEdit: () => void;
  amount: ReactNode;
  onRemove: () => void;
  onRevert: () => void;
}) {
  const removed = state === "removed";
  return (
    <li
      className={cn(
        "soft-panel rounded-xl border p-2",
        state === "same" ? "border-line" : removed ? "border-dashed border-line opacity-70" : "border-sky-600/40",
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left disabled:cursor-default"
          disabled={!online || removed}
          onClick={onEdit}
          type="button"
        >
          {leading}
          <span className={cn("min-w-0 truncate text-sm font-semibold text-ink-950", removed && "line-through")}>{title}</span>
        </button>
        {removed ? (
          <button
            className="btn-secondary inline-flex min-h-11 shrink-0 items-center gap-1.5 px-3 text-xs font-bold disabled:opacity-50"
            disabled={!online || busy}
            onClick={onRevert}
            type="button"
          >
            <Undo2 className="size-3.5" /> Rétablir
          </button>
        ) : (
          <>
            {amount}
            {state === "updated" ? (
              <button
                aria-label={`Annuler le changement sur ${title}`}
                className="flex size-11 shrink-0 items-center justify-center rounded-full text-sky-700 transition-colors hover:bg-black/[0.05] disabled:opacity-50"
                disabled={!online || busy}
                onClick={onRevert}
                type="button"
              >
                <Undo2 className="size-4" />
              </button>
            ) : (
              <button
                aria-label={`Retirer ${title} du mois prochain`}
                className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-red-600 disabled:opacity-50"
                disabled={!online || busy}
                onClick={onRemove}
                type="button"
              >
                <Trash2 className="size-4" />
              </button>
            )}
          </>
        )}
      </div>
      {hint || state !== "same" ? (
        <p className="flex items-center gap-1.5 px-1 pb-0.5 text-[0.7rem] text-ink-500">
          <StateBadge state={state} />
          {hint ? <span className="min-w-0 truncate">{hint}</span> : null}
        </p>
      ) : null}
    </li>
  );
}

function PlanSection({
  icon: Icon,
  accent,
  kicker,
  title,
  total,
  addLabel,
  online,
  onAdd,
  children,
}: {
  icon: typeof Wallet;
  accent: string;
  kicker: string;
  title: string;
  total: number;
  addLabel: string;
  online: boolean;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <section className="app-surface rounded-[1.4rem] p-4 sm:rounded-[1.6rem] sm:p-5">
      <div className="mb-3 flex items-center gap-2.5">
        <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", accent)}>
          <Icon className="size-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="section-kicker block">{kicker}</span>
          <span className="display-title block truncate text-lg leading-none sm:text-xl">{title}</span>
        </span>
        <span className="shrink-0 text-sm font-bold tabular-nums text-ink-800">{formatCurrency(total)}</span>
      </div>
      <ul className="space-y-2">{children}</ul>
      <button
        className="mt-2 inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-line text-sm font-semibold text-ink-600 transition-colors hover:bg-black/[0.03] disabled:opacity-40"
        disabled={!online}
        onClick={onAdd}
        type="button"
      >
        <Plus className="size-4" /> {addLabel}
      </button>
    </section>
  );
}

/**
 * « Mois prochain » — the whole budget as it will be next month, editable like the
 * current one. Every change is stored as a difference from the live budget and goes
 * live on the 1st; the current month is never touched (planned expenses are the
 * exception: they are real expenses, simply dated next month).
 */
export function BudgetNextMonth({
  overview,
  householdId,
  savingsBoxes,
  todayIso,
  online,
  busy,
  mutate,
}: {
  overview: BudgetOverview;
  householdId: string;
  savingsBoxes: { id: string; name: string }[];
  todayIso: string;
  online: boolean;
  busy: boolean;
  mutate: Mutate;
}) {
  const router = useRouter();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const { next } = overview;
  const { totals } = next;
  const delta = totals.left - totals.baselineLeft;

  const close = () => setSheet(null);
  const scopeHint = `Pour ${next.label} uniquement — ce mois-ci ne change pas.`;
  const boxName = (id: string | null) => savingsBoxes.find((box) => box.id === id)?.name;

  async function run(fields: Record<string, string>) {
    const done = await mutate(fields);
    if (done) close();
    return done;
  }

  const save = async (kind: PlanKind, fields: Record<string, string>) => {
    await run({ _action: "plan.save", kind, ...fields });
  };
  const remove = (kind: PlanKind, id: string) => void run({ _action: "plan.remove", kind, id });
  const revert = (kind: PlanKind, id: string) => void run({ _action: "plan.revert", kind, id });

  // The live editors emit `income.update`, `charge.delete`… Reused as is, their
  // actions are rerouted to the plan so the forms stay identical in both months.
  const submitToPlan = (fields: Record<string, string>) => {
    const { _action, ...rest } = fields;
    const [kind, verb] = _action.split(".");
    return run(verb === "delete" ? { _action: "plan.remove", kind, id: rest.id } : { _action: "plan.save", kind, ...rest });
  };

  const incomeFields = (item: PlannedIncome, amount: number) => ({ id: item.id, label: item.label, amount: String(amount) });
  const chargeFields = (item: PlannedCharge, amount: number) => ({
    id: item.id,
    label: item.label,
    amount: String(amount),
    dayOfMonth: item.dayOfMonth ? String(item.dayOfMonth) : "",
    savingsBoxId: item.savingsBoxId ?? "",
  });
  const pocketFields = (item: PlannedPocket, quota: number) => ({
    id: item.id,
    name: item.name,
    icon: item.icon ?? "",
    color: item.color,
    period: item.period,
    quota: String(quota),
  });

  const compared = (amount: number, current: number | null) =>
    current != null && current !== amount ? `Ce mois ${formatCurrency(current)} · ${signed(amount - current)}` : undefined;

  const chargeHint = (item: PlannedCharge) => {
    if (item.duplicateOfAuto) return "Doublon d'un auto-versement · non compté";
    return (
      compared(item.amount, item.currentAmount) ??
      ([item.dayOfMonth ? `Le ${item.dayOfMonth} du mois` : null, boxName(item.savingsBoxId)].filter(Boolean).join(" · ") ||
        undefined)
    );
  };
  const pocketHint = (item: PlannedPocket) => {
    const parts = [
      item.period === "weekly" ? `Par semaine · ${formatCurrency(item.monthlyBudget)} sur le mois` : null,
      item.currentMonthly != null && item.currentMonthly !== item.monthlyBudget
        ? `Ce mois ${formatCurrency(item.currentMonthly)} · ${signed(item.monthlyBudget - item.currentMonthly)}`
        : null,
      item.plannedSpent > 0 ? `${formatCurrency(item.plannedSpent)} déjà prévus` : null,
    ];
    return parts.filter(Boolean).join(" · ") || undefined;
  };

  const bar = [
    { label: "Charges", value: totals.charges, className: "bg-ink-500" },
    { label: "Enveloppes", value: totals.pockets, className: "bg-sky-600" },
    { label: "Dépenses", value: totals.expenses, className: "bg-coral-500" },
    { label: "Reste", value: Math.max(totals.left, 0), className: "bg-leaf-500" },
  ];
  const barTotal = bar.reduce((sum, part) => sum + part.value, 0);
  const firstOfNext = `${next.month}-01`;
  const expensePockets = overview.pockets.filter((pocket) => next.pockets.some((p) => p.id === pocket.id && p.state !== "removed"));

  return (
    <div className="space-y-3 animate-in fade-in sm:space-y-4">
      {/* Le reste, gardé visible pendant qu'on modifie les montants plus bas */}
      <div aria-live="polite" className="app-surface sticky top-[4.75rem] z-20 rounded-[1.4rem] px-4 py-3 sm:rounded-[1.6rem] sm:px-5 lg:top-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="section-kicker">Reste à allouer</p>
            <p className={cn("display-title text-3xl leading-tight tabular-nums sm:text-4xl", totals.left < 0 ? "text-red-600" : "text-leaf-600")}>
              {formatCurrency(totals.left)}
            </p>
          </div>
          {next.changes > 0 ? (
            <p className="shrink-0 text-right text-xs text-ink-500">
              <span className="block font-semibold text-sky-700">
                {next.changes} changement{next.changes > 1 ? "s" : ""}
              </span>
              {delta !== 0 ? <span className="tabular-nums">{signed(delta)} sur le reste</span> : null}
            </p>
          ) : null}
        </div>
        {barTotal > 0 ? (
          <div className="mt-2 flex h-2 w-full gap-px overflow-hidden rounded-full bg-black/[0.06]">
            {bar.map((part) =>
              part.value > 0 ? (
                <div className={part.className} key={part.label} style={{ width: `${(part.value / barTotal) * 100}%` }} title={part.label} />
              ) : null,
            )}
          </div>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          { label: "Revenus", value: totals.income, tone: "text-leaf-600", dot: "bg-leaf-500" },
          { label: "Charges", value: totals.charges, tone: "text-ink-800", dot: "bg-ink-500" },
          { label: "Enveloppes", value: totals.pockets, tone: "text-sky-700", dot: "bg-sky-600" },
          { label: "Dépenses", value: totals.expenses, tone: "text-coral-600", dot: "bg-coral-500" },
        ].map((stat) => (
          <div className="rounded-xl border border-line bg-white/60 p-2.5 dark:bg-surface/60" key={stat.label}>
            <dt className="flex items-center gap-1.5 text-[0.62rem] font-bold uppercase tracking-wide text-ink-500">
              <span className={cn("size-2 shrink-0 rounded-full", stat.dot)} />
              {stat.label}
            </dt>
            <dd className={cn("mt-0.5 text-sm font-bold tabular-nums", stat.tone)}>{formatCurrency(stat.value)}</dd>
          </div>
        ))}
      </dl>

      {totals.left < 0 ? (
        <p className="rounded-xl bg-red-500/10 px-3 py-2 text-sm font-semibold text-red-700">
          Vous allouez {formatCurrency(-totals.left)} de plus que vos revenus.
        </p>
      ) : null}

      <PlanSection
        accent="text-leaf-600 bg-leaf-600/10"
        addLabel="Ajouter un revenu"
        icon={TrendingUp}
        kicker="Entrées"
        onAdd={() => setSheet({ kind: "income" })}
        online={online}
        title="Revenus"
        total={totals.income}
      >
        {next.income.map((item) => (
          <PlanRowShell
            amount={
              <AmountInput
                disabled={!online}
                label={`Montant de ${item.label} en ${next.label}`}
                onCommit={(amount) => save("income", incomeFields(item, amount))}
                value={item.amount}
              />
            }
            busy={busy}
            hint={compared(item.amount, item.currentAmount)}
            key={item.id}
            onEdit={() => setSheet({ kind: "income", entity: item })}
            onRemove={() => remove("income", item.id)}
            onRevert={() => revert("income", item.id)}
            online={online}
            state={item.state}
            title={item.label}
          />
        ))}
      </PlanSection>

      <PlanSection
        accent="text-ink-800 bg-black/[0.06]"
        addLabel="Ajouter une charge"
        icon={Repeat}
        kicker="Sorties fixes"
        onAdd={() => setSheet({ kind: "charge" })}
        online={online}
        title="Charges fixes"
        total={totals.charges}
      >
        {next.charges.map((item) =>
          item.isAuto ? (
            <li className="soft-panel rounded-xl border border-line" key={item.id}>
              <button
                className="flex min-h-11 w-full items-center justify-between gap-3 p-3 text-left"
                onClick={() => router.push(`/app/epargne?household=${householdId}`)}
                type="button"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold text-ink-950">{item.label}</span>
                  <span className="block truncate text-[0.7rem] text-ink-500">Versement automatique — géré dans l&apos;épargne</span>
                </span>
                <span className="shrink-0 text-sm font-bold tabular-nums text-ink-950">{formatCurrency(item.amount)}</span>
              </button>
            </li>
          ) : (
            <PlanRowShell
              amount={
                <AmountInput
                  disabled={!online}
                  label={`Montant de ${item.label} en ${next.label}`}
                  onCommit={(amount) => save("charge", chargeFields(item, amount))}
                  value={item.amount}
                />
              }
              busy={busy}
              hint={chargeHint(item)}
              key={item.id}
              onEdit={() => setSheet({ kind: "charge", entity: item })}
              onRemove={() => remove("charge", item.id)}
              onRevert={() => revert("charge", item.id)}
              online={online}
              state={item.state}
              title={item.label}
            />
          ),
        )}
      </PlanSection>

      <PlanSection
        accent="text-sky-600 bg-sky-600/10"
        addLabel="Ajouter une enveloppe"
        icon={Wallet}
        kicker="Budgets"
        onAdd={() => setSheet({ kind: "pocket" })}
        online={online}
        title="Enveloppes"
        total={totals.pockets}
      >
        {next.pockets.map((item) => (
          <PlanRowShell
            amount={
              <AmountInput
                disabled={!online}
                label={`Budget de ${item.name} en ${next.label}`}
                onCommit={(quota) => save("pocket", pocketFields(item, quota))}
                value={item.quota}
              />
            }
            busy={busy}
            hint={pocketHint(item)}
            key={item.id}
            leading={
              item.icon ? (
                <span className="shrink-0 text-base leading-none">{item.icon}</span>
              ) : (
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.color }} />
              )
            }
            onEdit={() => setSheet({ kind: "pocket", entity: item })}
            onRemove={() => remove("pocket", item.id)}
            onRevert={() => revert("pocket", item.id)}
            online={online}
            state={item.state}
            title={item.name}
          />
        ))}
      </PlanSection>

      <PlanSection
        accent="text-coral-600 bg-coral-500/10"
        addLabel="Prévoir une dépense"
        icon={Receipt}
        kicker="Ponctuelles"
        onAdd={() => setSheet({ kind: "expense" })}
        online={online}
        title="Dépenses prévues"
        total={next.expenses.reduce((sum, expense) => sum + expense.amount, 0)}
      >
        {next.expenses.map((expense) => (
          <li className="soft-panel flex items-center gap-1.5 rounded-xl border border-line p-2" key={expense.id}>
            <button
              className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg px-1 text-left disabled:cursor-default"
              disabled={!online}
              onClick={() => setSheet({ kind: "expense", entity: expense })}
              type="button"
            >
              <span className="truncate text-sm font-semibold text-ink-950">{expense.label || expense.pocketName || "Dépense"}</span>
              <span className="truncate text-[0.7rem] text-ink-500">
                {new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(expense.spentAt))}
                {" · "}
                {expense.pocketName ?? "Hors enveloppe"}
              </span>
            </button>
            <span className="shrink-0 text-sm font-bold tabular-nums text-coral-600">−{formatCurrency(expense.amount)}</span>
            <button
              aria-label={`Supprimer ${expense.label || "la dépense"}`}
              className="flex size-11 shrink-0 items-center justify-center rounded-full text-ink-400 transition-colors hover:bg-black/[0.05] hover:text-red-600 disabled:opacity-50"
              disabled={!online || busy}
              onClick={() => void run({ _action: "expense.delete", id: expense.id })}
              type="button"
            >
              <Trash2 className="size-4" />
            </button>
          </li>
        ))}
      </PlanSection>

      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="flex min-w-0 flex-1 items-start gap-1.5 text-xs text-ink-500">
          <CalendarClock className="mt-0.5 size-3.5 shrink-0" />
          <span>
            Vos changements remplaceront le budget au 1<sup>er</sup> {next.label}. Ce mois-ci n&apos;est pas modifié.
          </span>
        </p>
        {next.changes > 0 ? (
          confirmingReset ? (
            <span className="flex shrink-0 items-center gap-1.5">
              <button className="min-h-11 rounded-full px-3 text-xs font-semibold text-ink-500" onClick={() => setConfirmingReset(false)} type="button">
                Garder
              </button>
              <button
                className="min-h-11 rounded-full bg-red-600 px-3 text-xs font-bold text-white disabled:opacity-50"
                disabled={!online || busy}
                onClick={() => {
                  setConfirmingReset(false);
                  void run({ _action: "plan.reset" });
                }}
                type="button"
              >
                Tout annuler ({next.changes})
              </button>
            </span>
          ) : (
            <button
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-ink-600 hover:bg-black/[0.04] disabled:opacity-50"
              disabled={!online}
              onClick={() => setConfirmingReset(true)}
              type="button"
            >
              <RotateCcw className="size-3.5" /> Réinitialiser
            </button>
          )
        ) : null}
      </div>

      {sheet?.kind === "income" ? (
        <IncomeEditor busy={busy} entity={sheet.entity} hint={scopeHint} key={sheet.entity?.id ?? "new"} onClose={close} onDelete={submitToPlan} onSubmit={submitToPlan} open />
      ) : null}
      {sheet?.kind === "charge" ? (
        <ChargeEditor busy={busy} entity={sheet.entity} hint={scopeHint} key={sheet.entity?.id ?? "new"} onClose={close} onDelete={submitToPlan} onSubmit={submitToPlan} open savingsBoxes={savingsBoxes} />
      ) : null}
      {sheet?.kind === "pocket" ? (
        <PocketEditor busy={busy} entity={sheet.entity} hint={scopeHint} key={sheet.entity?.id ?? "new"} onClose={close} onDelete={submitToPlan} onSubmit={submitToPlan} open />
      ) : null}
      {sheet?.kind === "expense" ? (
        <ExpenseEditor
          busy={busy}
          defaultDate={firstOfNext}
          expense={sheet.entity}
          key={sheet.entity?.id ?? "new"}
          onClose={close}
          onSubmit={run}
          open
          pockets={expensePockets}
          todayIso={todayIso}
        />
      ) : null}
    </div>
  );
}
