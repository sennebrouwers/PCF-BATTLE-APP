import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "vite";

test("fixed deposit, remaining balance and overpayment use confirmed payments only", async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: "error",
    resolve: { alias: { "@": process.cwd() } },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { calculateParticipationAmounts, FIXED_DEPOSIT_AMOUNT } =
      await vite.ssrLoadModule("/lib/delegation-payment-workflow.ts");
    assert.equal(FIXED_DEPOSIT_AMOUNT, 1560);
    for (const [size, total, remaining] of [
      [16, 5200, 3640],
      [15, 4875, 3315],
      [14, 4550, 2990],
      [13, 4225, 2665],
      [12, 3900, 2340],
      [10, 3250, 1690],
      [8, 2600, 1040],
    ]) {
      const result = calculateParticipationAmounts(size, 1560);
      assert.equal(result.totalParticipationFee, total);
      assert.equal(result.remainingBalance, remaining);
    }
    assert.equal(calculateParticipationAmounts(10, 0).remainingBalance, 3250);
    assert.deepEqual(
      calculateParticipationAmounts(4, 1560),
      {
        delegationSize: 4,
        unitPrice: 325,
        totalParticipationFee: 1300,
        fixedDepositAmount: 1560,
        depositPaid: 1560,
        remainingBalance: 0,
        overpayment: 260,
        totalOutstanding: 0,
      },
    );
  } finally {
    await vite.close();
  }
});

test("date-only deadlines stay open throughout the date in Brussels", async () => {
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: "error",
    resolve: { alias: { "@": process.cwd() } },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });
  try {
    const { brusselsDateKey, isOnOrBeforeDeadline } =
      await vite.ssrLoadModule("/lib/delegation-payment-workflow.ts");
    assert.equal(brusselsDateKey("2027-02-15T22:59:59.000Z"), "2027-02-15");
    assert.equal(isOnOrBeforeDeadline("2027-02-15T22:59:59.000Z", "2027-02-15"), true);
    assert.equal(isOnOrBeforeDeadline("2027-02-15T23:00:00.000Z", "2027-02-15"), false);
  } finally {
    await vite.close();
  }
});
