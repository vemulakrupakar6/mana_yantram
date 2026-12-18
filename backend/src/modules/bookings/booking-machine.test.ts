import { describe, expect, it } from "vitest";
import type { BookingActor, BookingStatus } from "@prisma/client";
import { istInstant } from "../../common/time/ist.js";
import { cancellationMoney } from "./booking-actions.js";
import { allowedActions, assertTransition, canTransition } from "./booking-machine.js";
import { planSchedule } from "./schedule.js";

describe("booking state machine", () => {
  const cases: [BookingStatus, Parameters<typeof canTransition>[1], BookingActor, boolean][] = [
    ["REQUESTED", "accept", "PROVIDER", true],
    ["REQUESTED", "accept", "FARMER", false],
    ["REQUESTED", "reject", "PROVIDER", true],
    ["REQUESTED", "expire", "SYSTEM", true],
    ["REQUESTED", "expire", "PROVIDER", false],
    ["REQUESTED", "cancel", "FARMER", true],
    ["REQUESTED", "cancel", "PROVIDER", false],
    ["AWAITING_ADVANCE", "cancel", "FARMER", true],
    ["AWAITING_ADVANCE", "cancel", "PROVIDER", true],
    ["AWAITING_ADVANCE", "paymentTimeout", "SYSTEM", true],
    ["AWAITING_ADVANCE", "advancePaid", "FARMER", false],
    ["CONFIRMED", "cancel", "FARMER", true],
    ["CONFIRMED", "accept", "PROVIDER", false],
    ["IN_PROGRESS", "cancel", "FARMER", false],
    ["WORK_SUBMITTED", "dispute", "FARMER", true],
    ["DISPUTED", "confirm", "FARMER", false],
    ["COMPLETED", "close", "SYSTEM", true],
    ["CANCELLED", "cancel", "FARMER", false],
    ["EXPIRED", "accept", "PROVIDER", false],
  ];
  it.each(cases)("%s --%s by %s--> allowed: %s", (status, action, actor, allowed) => {
    expect(canTransition(status, action, actor)).toBe(allowed);
  });

  it("sends an accepted request to payment or straight to confirmed by payment mode", () => {
    expect(
      assertTransition("REQUESTED", "accept", "PROVIDER", { paymentMode: "ONLINE_ADVANCE" }),
    ).toBe("AWAITING_ADVANCE");
    expect(
      assertTransition("REQUESTED", "accept", "PROVIDER", { paymentMode: "CASH_ON_COMPLETION" }),
    ).toBe("CONFIRMED");
    expect(() =>
      assertTransition("REJECTED", "accept", "PROVIDER", { paymentMode: "ONLINE_ADVANCE" }),
    ).toThrow(expect.objectContaining({ status: 409, code: "INVALID_STATE" }));
  });

  it("offers only live, user-facing actions", () => {
    expect(allowedActions("REQUESTED", "PROVIDER")).toEqual(["accept", "reject"]);
    expect(allowedActions("REQUESTED", "FARMER")).toEqual(["cancel"]);
    expect(allowedActions("AWAITING_ADVANCE", "FARMER")).toEqual(["payAdvance", "cancel"]);
    expect(allowedActions("CONFIRMED", "PROVIDER")).toEqual(["cancel", "assign"]);
    expect(allowedActions("SCHEDULED", "PROVIDER")).toEqual(["cancel", "reassign", "start"]);
    expect(allowedActions("SCHEDULED", "OPERATOR")).toEqual(["start"]);
    expect(allowedActions("IN_PROGRESS", "OPERATOR")).toEqual(["submitWork"]);
    expect(allowedActions("WORK_SUBMITTED", "FARMER")).toEqual(["confirm", "dispute"]);
    expect(allowedActions("WORK_SUBMITTED", "PROVIDER")).toEqual([]);
    // The cash dispute is offered by the view only while cash is recorded, never by the machine.
    expect(allowedActions("COMPLETED", "FARMER")).toEqual([]);
    expect(allowedActions("REQUESTED", "SYSTEM")).toEqual([]);
    expect(allowedActions("EXPIRED", "FARMER")).toEqual(["findAlternatives"]);
    expect(allowedActions("REJECTED", "PROVIDER")).toEqual([]);
    expect(allowedActions("DISPUTED", "FARMER")).toEqual([]);
  });
});

describe("cancellation money", () => {
  const slotStartsAt = new Date("2026-12-10T00:30:00Z");
  const tiers = [
    { hoursBefore: 24, refundPct: 100 },
    { hoursBefore: 6, refundPct: 50 },
    { hoursBefore: 0, refundPct: 0 },
  ];
  const booking = (status: BookingStatus, weatherWaiver = false) => ({
    status,
    paidOnlinePaise: 75_001,
    slotStartsAt,
    weatherWaiver,
    cancellationSnapshot: { ruleId: "r", scope: "GLOBAL", tiers },
  });
  const hoursBefore = (h: number) => new Date(slotStartsAt.getTime() - h * 3_600_000);

  it("applies the snapshotted tier when a farmer cancels a confirmed booking", () => {
    expect(cancellationMoney(booking("CONFIRMED"), "FARMER", hoursBefore(30))).toMatchObject({
      refundPct: 100,
      refundPaise: 75_001,
      feePaise: 0,
    });
    const half = cancellationMoney(booking("CONFIRMED"), "FARMER", hoursBefore(10));
    expect(half.refundPct).toBe(50);
    expect(half.refundPaise + half.feePaise).toBe(75_001);
    expect(cancellationMoney(booking("SCHEDULED"), "FARMER", hoursBefore(2))).toMatchObject({
      refundPct: 0,
      refundPaise: 0,
      feePaise: 75_001,
    });
  });

  it("refunds in full before confirmation, for provider or system cancels, and with weather", () => {
    const late = hoursBefore(1);
    expect(cancellationMoney(booking("AWAITING_ADVANCE"), "FARMER", late).refundPct).toBe(100);
    expect(cancellationMoney(booking("CONFIRMED"), "PROVIDER", late).refundPct).toBe(100);
    expect(cancellationMoney(booking("CONFIRMED"), "SYSTEM", late).refundPct).toBe(100);
    expect(cancellationMoney(booking("CONFIRMED"), "FARMER", late, true).refundPct).toBe(100);
    expect(cancellationMoney(booking("CONFIRMED", true), "FARMER", late).refundPct).toBe(100);
  });
});

describe("schedule planner", () => {
  // Monday to Saturday, 06:00–18:00 IST; no Sunday work.
  const hours = [1, 2, 3, 4, 5, 6].map((weekday) => ({
    weekday,
    startMinute: 360,
    endMinute: 1080,
  }));
  const friday = "2026-12-11";

  it("puts a job that fits into the chosen slot", () => {
    expect(planSchedule(hours, friday, "MORNING", 150)).toEqual({
      windows: [
        { date: friday, startsAt: istInstant(friday, 360), endsAt: istInstant(friday, 780) },
      ],
    });
    expect(planSchedule(hours, friday, "AFTERNOON", 300)).toEqual({
      windows: [
        { date: friday, startsAt: istInstant(friday, 780), endsAt: istInstant(friday, 1080) },
      ],
    });
  });

  it("reports the problems the farmer can fix", () => {
    expect(planSchedule(hours, "2026-12-13", "MORNING", 60)).toEqual({
      problem: "NOT_WORKING_DAY",
    });
    expect(planSchedule(hours, friday, "MORNING", 500)).toEqual({ problem: "NEEDS_FULL_DAY" });
    const shortMornings = [{ weekday: 5, startMinute: 750, endMinute: 1080 }];
    expect(planSchedule(shortMornings, friday, "MORNING", 30)).toEqual({
      problem: "SLOT_TOO_SHORT",
    });
    expect(planSchedule(hours, friday, "FULL_DAY", 720 * 8)).toEqual({ problem: "TOO_LONG" });
  });

  it("continues a long job on the next working days, skipping days off", () => {
    const plan = planSchedule(hours, friday, "FULL_DAY", 720 * 2 + 60);
    expect("windows" in plan && plan.windows.map((w) => w.date)).toEqual([
      friday,
      "2026-12-12",
      "2026-12-14", // Sunday skipped
    ]);
  });
});
