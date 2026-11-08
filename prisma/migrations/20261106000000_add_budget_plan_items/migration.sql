-- Next-month plan as a list of differences from the live budget (incomes, charges
-- and pockets), replacing the quota-only columns on BudgetPocket. Any plan already
-- prepared on those columns is carried over before they are dropped.
CREATE TABLE "BudgetPlanItem" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "op" TEXT NOT NULL,
    "sourceId" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BudgetPlanItem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BudgetPlanItem_householdId_month_kind_sourceId_key" ON "BudgetPlanItem"("householdId", "month", "kind", "sourceId");
CREATE INDEX "BudgetPlanItem_householdId_month_idx" ON "BudgetPlanItem"("householdId", "month");

ALTER TABLE "BudgetPlanItem" ADD CONSTRAINT "BudgetPlanItem_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "BudgetPlanItem" ("id", "householdId", "month", "kind", "op", "sourceId", "data", "updatedAt")
SELECT
    'plan_' || "id",
    "householdId",
    "plannedFor",
    'pocket',
    'update',
    "id",
    jsonb_strip_nulls(jsonb_build_object('quota', "plannedQuota", 'period', "plannedPeriod")),
    CURRENT_TIMESTAMP
FROM "BudgetPocket"
WHERE "plannedFor" IS NOT NULL;

ALTER TABLE "BudgetPocket" DROP COLUMN "plannedQuota";
ALTER TABLE "BudgetPocket" DROP COLUMN "plannedPeriod";
ALTER TABLE "BudgetPocket" DROP COLUMN "plannedFor";
