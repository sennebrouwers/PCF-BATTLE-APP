export const PARTICIPATION_FEE_PER_PERSON = 325;
export const MAX_DELEGATION_SIZE = 16;
export const MAX_PLAYER_COUNT = 8;
export const DEPOSIT_PERCENTAGE = 30;
export const FIXED_DEPOSIT_AMOUNT = 1560;
export const DELEGATION_DEADLINE = "2027-02-15";
export const DEPOSIT_DEADLINE = "2027-02-01";
export const FINAL_PAYMENT_DEADLINE = "2027-03-01";
export const GROUP_ANNOUNCEMENT_DATE = "2027-03-31";
export const ASSISTANT_DETAILS_DEADLINE = "2027-04-01";
export const TOURNAMENT_TIME_ZONE = "Europe/Brussels";

export function roundMoney(value: number) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function brusselsDateKey(value: Date | string | number = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("Invalid date");
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TOURNAMENT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value || "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** Date-only deadlines remain open through 23:59:59 in Europe/Brussels. */
export function isOnOrBeforeDeadline(
  value: Date | string | number,
  deadline: string,
) {
  return brusselsDateKey(value) <= deadline;
}

export function calculateParticipationAmounts(
  delegationSize: number,
  confirmedDepositPayment = 0,
) {
  const size = Math.max(0, Math.trunc(Number(delegationSize) || 0));
  const depositPaid = roundMoney(Math.max(0, Number(confirmedDepositPayment) || 0));
  const totalParticipationFee = roundMoney(size * PARTICIPATION_FEE_PER_PERSON);
  const remainingBalance = roundMoney(Math.max(0, totalParticipationFee - depositPaid));
  const overpayment = roundMoney(Math.max(0, depositPaid - totalParticipationFee));
  return {
    delegationSize: size,
    unitPrice: PARTICIPATION_FEE_PER_PERSON,
    totalParticipationFee,
    fixedDepositAmount: FIXED_DEPOSIT_AMOUNT,
    depositPaid,
    remainingBalance,
    overpayment,
    totalOutstanding: remainingBalance,
  };
}

export function countDelegationMembers<T extends {
  role?: string | null;
  member_type?: string | null;
  assistant_unassigned?: boolean | number | null;
}>(members: T[]) {
  const active = members.filter((member) =>
    String(member.role || member.member_type || "").toUpperCase() !== "REFEREE" &&
    String(member.member_type || member.role || "").toUpperCase() !== "REFEREE",
  );
  const players = active.filter((member) =>
    String(member.member_type || member.role || "").toUpperCase() === "PLAYER",
  ).length;
  const assistants = active.filter((member) =>
    String(member.member_type || member.role || "").toUpperCase() === "ASSISTANT",
  );
  const unassignedAssistants = assistants.filter((member) =>
    Number(member.assistant_unassigned || 0) === 1,
  ).length;
  const assignedAssistants = assistants.length - unassignedAssistants;
  const others = active.length - players - assistants.length;
  return {
    total: active.length,
    players,
    assignedAssistants,
    unassignedAssistants,
    otherMembers: others,
    availablePositions: Math.max(0, MAX_DELEGATION_SIZE - active.length),
  };
}
