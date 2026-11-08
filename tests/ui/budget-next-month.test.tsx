// @vitest-environment jsdom
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { render } from "../test-utils";
import { BudgetNextMonth } from "@/components/budget/budget-next-month";
import type { BudgetOverview } from "@/lib/budget";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const next: BudgetOverview["next"] = {
  month: "2026-12",
  label: "décembre 2026",
  weekCount: 5,
  income: [
    { id: "i1", label: "Salaire", amount: 2000, state: "same", currentAmount: 2000 },
    { id: "i2", label: "Prime", amount: 300, state: "updated", currentAmount: 100 },
    { id: "i3", label: "Loyer perçu", amount: 500, state: "removed", currentAmount: 500 },
  ],
  charges: [{ id: "auto-b1", label: "Voiture", amount: 150, dayOfMonth: 1, savingsBoxId: "b1", state: "same", currentAmount: 150, isAuto: true, duplicateOfAuto: false }],
  pockets: [],
  expenses: [],
  changes: 2,
  totals: { income: 2300, charges: 150, pockets: 0, expenses: 0, left: 2150, baselineLeft: 1950 },
};

function setup(overrides: Partial<{ online: boolean; next: BudgetOverview["next"] }> = {}) {
  const mutate = vi.fn().mockResolvedValue(true);
  render(
    <BudgetNextMonth
      busy={false}
      householdId="h1"
      mutate={mutate}
      online={overrides.online ?? true}
      overview={{ pockets: [], next: overrides.next ?? next } as unknown as BudgetOverview}
      savingsBoxes={[]}
      todayIso="2026-11-06"
    />,
  );
  return { mutate, user: userEvent.setup() };
}

describe("BudgetNextMonth", () => {
  beforeEach(() => vi.clearAllMocks());

  test("shows what's left and the plan's effect on it", () => {
    setup();
    expect(screen.getByText(/2\s150,00/)).toBeInTheDocument();
    expect(screen.getByText("2 changements")).toBeInTheDocument();
    expect(screen.getByText(/\+200,00.*sur le reste/)).toBeInTheDocument();
    expect(screen.getByText(/Ce mois 100,00.*\+200,00/)).toBeInTheDocument();
  });

  test("saves an amount typed in place to the plan", async () => {
    const { mutate, user } = setup();
    const input = screen.getByLabelText(/Montant de Salaire/);
    await user.clear(input);
    await user.type(input, "2100,5{Enter}");
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith({ _action: "plan.save", kind: "income", id: "i1", label: "Salaire", amount: "2100.5" }),
    );
  });

  test("doesn't save an unchanged amount, and refuses an invalid one", async () => {
    const { mutate, user } = setup();
    const input = screen.getByLabelText(/Montant de Salaire/);
    await user.click(input);
    await user.tab();
    await user.clear(input);
    await user.type(input, "abc{Enter}");
    expect(await screen.findByText("Montant invalide.")).toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
    expect(input).toHaveValue("2000");
  });

  test("removes, reverts and restores from the row", async () => {
    const { mutate, user } = setup();
    await user.click(screen.getByRole("button", { name: /Retirer Salaire/ }));
    expect(mutate).toHaveBeenLastCalledWith({ _action: "plan.remove", kind: "income", id: "i1" });
    await user.click(screen.getByRole("button", { name: /Annuler le changement sur Prime/ }));
    expect(mutate).toHaveBeenLastCalledWith({ _action: "plan.revert", kind: "income", id: "i2" });
    await user.click(screen.getByRole("button", { name: "Rétablir" }));
    expect(mutate).toHaveBeenLastCalledWith({ _action: "plan.revert", kind: "income", id: "i3" });
  });

  test("routes the shared editor to the plan, not to the live budget", async () => {
    const { mutate, user } = setup();
    await user.click(screen.getByRole("button", { name: "Ajouter un revenu" }));
    expect(screen.getByText(/Pour décembre 2026 uniquement/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Ex. Salaire Alex"), "Bonus");
    await user.type(screen.getByPlaceholderText("0,00"), "50");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    expect(mutate).toHaveBeenCalledWith({ _action: "plan.save", kind: "income", id: "", label: "Bonus", amount: "50" });
  });

  test("asks for confirmation before resetting the whole plan", async () => {
    const { mutate, user } = setup();
    await user.click(screen.getByRole("button", { name: "Réinitialiser" }));
    expect(mutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /Tout annuler/ }));
    expect(mutate).toHaveBeenCalledWith({ _action: "plan.reset" });
  });

  test("blocks editing offline", () => {
    setup({ online: false });
    expect(screen.getByLabelText(/Montant de Salaire/)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ajouter un revenu" })).toBeDisabled();
  });
});
