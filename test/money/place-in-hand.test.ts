import { describe, expect, it } from "vitest";
import { ignoredGapMinor, inHandFromPlaces, type PlaceTotal } from "../../src/money";

// Salary day step 3 "actually have in hand", started from the places (spec 6, ticket SAB-52).

const total = (differenceMinor: number | null): PlaceTotal => ({
  currency: "LKR",
  totalMinor: 0,
  appMinor: 0,
  differenceMinor,
  setAside: { billsMinor: 0, potsMinor: 0, cardsMinor: 0, savingsMinor: 0 },
  afterMinor: null,
});

describe("in hand from the places (spec 6)", () => {
  it("is the leftover moved by what the places hold more or less than the app counts", () => {
    // Places hold Rs 1,200 less than the app counts: spends never entered.
    expect(inHandFromPlaces(1_000_000, total(-120_000))).toBe(880_000);
    // Places hold more: money came in that was never entered.
    expect(inHandFromPlaces(1_000_000, total(50_000))).toBe(1_050_000);
  });

  it("goes below zero when the places miss more than the leftover: really an overspend (SAB-169)", () => {
    expect(inHandFromPlaces(1_000_000, total(-1_500_000))).toBe(-500_000);
    expect(inHandFromPlaces(0, total(-1))).toBe(-1);
    // Exactly the leftover missing: nothing left, nothing overspent.
    expect(inHandFromPlaces(1_000_000, total(-1_000_000))).toBe(0);
    // Ignored, the new cycle counts that much more than the places hold.
    expect(ignoredGapMinor(1_000_000, total(-1_500_000))).toBe(500_000);
  });

  it("is nothing when the places match the app: the leftover stands", () => {
    expect(inHandFromPlaces(1_000_000, total(0))).toBeNull();
  });

  it("is nothing with no place in that currency, or a place with no balance yet", () => {
    expect(inHandFromPlaces(1_000_000, undefined)).toBeNull();
    expect(inHandFromPlaces(1_000_000, total(null))).toBeNull();
  });

  it("an overspend moves too: more overspent, less, exactly nothing, or money left after all (SAB-167)", () => {
    expect(inHandFromPlaces(-1_000_000, total(-200_000))).toBe(-1_200_000);
    expect(inHandFromPlaces(-1_000_000, total(400_000))).toBe(-600_000);
    expect(inHandFromPlaces(-1_000_000, total(1_000_000))).toBe(0);
    expect(inHandFromPlaces(-100_000, total(500_000))).toBe(400_000);
  });

  it("an overspend stands when the places match, or can't tell", () => {
    expect(inHandFromPlaces(-5_000, total(0))).toBeNull();
    expect(inHandFromPlaces(-5_000, total(null))).toBeNull();
    expect(inHandFromPlaces(-5_000, undefined)).toBeNull();
  });
});

describe("what ignoring an overspend does to the count (SAB-167)", () => {
  it("the new cycle counts the whole real overspend more than the places hold", () => {
    expect(ignoredGapMinor(-1_000_000, total(-200_000))).toBe(1_200_000);
    expect(ignoredGapMinor(-1_000_000, total(0))).toBe(1_000_000);
  });

  it("less, when the places hold money after all; exactly nothing is 0", () => {
    expect(ignoredGapMinor(-100_000, total(500_000))).toBe(-400_000);
    expect(ignoredGapMinor(-100_000, total(100_000))).toBe(0);
  });

  it("claims no amount when the places can't tell", () => {
    expect(ignoredGapMinor(-1_000_000, undefined)).toBeNull();
    expect(ignoredGapMinor(-1_000_000, total(null))).toBeNull();
  });
});
