import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import catalogJson from "../../../artifacts/canvas-api/canvas-api-catalog.json";
import { parseCanvasApiCatalog } from "../src/index.js";
import {
  MODULE_ITEMS_MOVED_REASON,
  derivePlacementIntent,
  moduleOrder,
  resolvePlacement,
  verifyPlacement,
} from "../src/module-order.js";
import { evaluateBrowserReadback, planBrowserReadback, readbackPreImage } from "../src/readback-plan.js";

const catalog = parseCanvasApiCatalog(catalogJson);

function write(toolName: string) {
  const operation = catalog.operations.find((entry) => entry.toolName === toolName);
  expect(operation, toolName).toBeDefined();
  return operation!;
}

const GAPPED = [
  { id: "101", position: 1 },
  { id: "102", position: 2 },
  { id: "103", position: 5 },
  { id: "104", position: 7 },
];

describe("resolvePlacement", () => {
  it("resolves after, before, start and end over an order with gaps after a delete", () => {
    expect(resolvePlacement(GAPPED, { after_item_id: "102" })).toBe(3);
    expect(resolvePlacement(GAPPED, { before_item_id: "103" })).toBe(5);
    expect(resolvePlacement(GAPPED, { at: "start" })).toBe(1);
    expect(resolvePlacement(GAPPED, { at: "end" })).toBe(8);
  });

  it("treats an empty module as position one for both ends", () => {
    expect(resolvePlacement([], { at: "start" })).toBe(1);
    expect(resolvePlacement([], { at: "end" })).toBe(1);
  });

  it("gives no position when the named neighbour is not in the module", () => {
    expect(resolvePlacement(GAPPED, { after_item_id: "999" })).toBeNull();
    expect(resolvePlacement([], { before_item_id: "999" })).toBeNull();
    expect(resolvePlacement(GAPPED, { after_item_id: "102" }, "102")).toBeNull();
    expect(resolvePlacement(GAPPED, { at: "end" }, "999")).toBeNull();
  });

  it("simulates Canvas acts_as_list moves across gapless and gapped orders in both directions", () => {
    function simulateCanvasMove(
      order: readonly { readonly id: string; readonly position: number }[],
      itemId: string,
      targetPosition: number,
    ) {
      const current = order.find((entry) => entry.id === itemId)!.position;
      return order
        .map((entry) => {
          if (entry.id === itemId) return { id: entry.id, position: targetPosition };
          if (targetPosition < current && entry.position >= targetPosition && entry.position < current) {
            return { id: entry.id, position: entry.position + 1 };
          }
          if (targetPosition > current && entry.position > current && entry.position <= targetPosition) {
            return { id: entry.id, position: entry.position - 1 };
          }
          return { ...entry };
        })
        .sort((left, right) => left.position - right.position);
    }

    const gapless = [
      { id: "1", position: 1 },
      { id: "2", position: 2 },
      { id: "3", position: 3 },
      { id: "4", position: 4 },
      { id: "5", position: 5 },
    ];

    const downCases: Array<{
      order: typeof gapless;
      itemId: string;
      intent: Parameters<typeof resolvePlacement>[1];
      expectedPosition: number;
      expectedIds: string[];
    }> = [
      { order: gapless, itemId: "2", intent: { after_item_id: "4" }, expectedPosition: 4, expectedIds: ["1", "3", "4", "2", "5"] },
      { order: gapless, itemId: "2", intent: { before_item_id: "4" }, expectedPosition: 3, expectedIds: ["1", "3", "2", "4", "5"] },
      { order: gapless, itemId: "2", intent: { at: "end" }, expectedPosition: 5, expectedIds: ["1", "3", "4", "5", "2"] },
      { order: gapless, itemId: "4", intent: { before_item_id: "2" }, expectedPosition: 2, expectedIds: ["1", "4", "2", "3", "5"] },
      { order: gapless, itemId: "4", intent: { after_item_id: "2" }, expectedPosition: 3, expectedIds: ["1", "2", "4", "3", "5"] },
      { order: gapless, itemId: "4", intent: { at: "start" }, expectedPosition: 1, expectedIds: ["4", "1", "2", "3", "5"] },
      { order: GAPPED, itemId: "102", intent: { after_item_id: "103" }, expectedPosition: 6, expectedIds: ["101", "103", "102", "104"] },
      { order: GAPPED, itemId: "102", intent: { before_item_id: "103" }, expectedPosition: 4, expectedIds: ["101", "102", "103", "104"] },
      { order: GAPPED, itemId: "102", intent: { at: "end" }, expectedPosition: 7, expectedIds: ["101", "103", "104", "102"] },
      { order: GAPPED, itemId: "104", intent: { before_item_id: "102" }, expectedPosition: 2, expectedIds: ["101", "104", "102", "103"] },
      { order: GAPPED, itemId: "104", intent: { after_item_id: "102" }, expectedPosition: 5, expectedIds: ["101", "102", "104", "103"] },
      { order: GAPPED, itemId: "104", intent: { at: "start" }, expectedPosition: 1, expectedIds: ["104", "101", "102", "103"] },
    ];

    for (const c of downCases) {
      const resolved = resolvePlacement(c.order, c.intent, c.itemId);
      expect(resolved).toBe(c.expectedPosition);
      const after = simulateCanvasMove(c.order, c.itemId, resolved!);
      expect(after.map((entry) => entry.id)).toEqual(c.expectedIds);
      expect(verifyPlacement(c.order, after, c.itemId, c.intent)).toEqual({ ok: true });

      const derived = derivePlacementIntent(c.order, c.itemId, resolved!);
      expect(derived).not.toBeNull();
      expect(verifyPlacement(c.order, after, c.itemId, derived!)).toEqual({ ok: true });
      const plan = planBrowserReadback(catalog.operations, write("canvas_update_module_item"), {
        course_id: "42", module_id: "7", id: c.itemId, module_item_position: resolved!,
      }, undefined)!;
      const preImage = readbackPreImage(plan, { ok: true, data: c.order });
      expect(evaluateBrowserReadback(plan, { ok: true, data: after }, preImage)).toMatchObject({
        status: "verified", evidence: "fresh_module_order_matches_placement",
      });
    }
  });
});

describe("verifyPlacement", () => {
  const BEFORE = [
    { id: "101", position: 1 },
    { id: "102", position: 2 },
    { id: "103", position: 3 },
    { id: "104", position: 4 },
  ];

  it("accepts a move that holds its neighbour and keeps every other item in order", () => {
    const after = [
      { id: "101", position: 1 },
      { id: "104", position: 2 },
      { id: "102", position: 3 },
      { id: "103", position: 4 },
    ];
    expect(verifyPlacement(BEFORE, after, "104", { after_item_id: "101" })).toEqual({ ok: true });
  });

  it("accepts a move to the start and a move to the end", () => {
    const toStart = [
      { id: "104", position: 1 },
      { id: "101", position: 2 },
      { id: "102", position: 3 },
      { id: "103", position: 4 },
    ];
    expect(verifyPlacement(BEFORE, toStart, "104", { at: "start" })).toEqual({ ok: true });
    const toEnd = [
      { id: "101", position: 1 },
      { id: "102", position: 2 },
      { id: "103", position: 3 },
      { id: "104", position: 4 },
    ];
    expect(verifyPlacement(BEFORE, toEnd, "104", { at: "end" })).toEqual({ ok: true });
  });

  it("fails a neighbour shift with the exact sentence the audit names", () => {
    // Item 104 lands right after 101 as intended, but 103 and 102 swapped, so
    // the move displaced a bystander.
    const after = [
      { id: "101", position: 1 },
      { id: "104", position: 2 },
      { id: "103", position: 3 },
      { id: "102", position: 4 },
    ];
    const result = verifyPlacement(BEFORE, after, "104", { after_item_id: "101" });
    expect(result).toEqual({ ok: false, reason: "Other items in this module moved." });
    expect(MODULE_ITEMS_MOVED_REASON).toBe("Other items in this module moved.");
  });

  it("fails membership when an item left or arrived", () => {
    const after = [
      { id: "101", position: 1 },
      { id: "104", position: 2 },
      { id: "102", position: 3 },
    ];
    const result = verifyPlacement(BEFORE, after, "104", { after_item_id: "101" });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).not.toBe(MODULE_ITEMS_MOVED_REASON);
  });

  it("fails the neighbour check when the item landed somewhere else and others kept order", () => {
    const after = [
      { id: "101", position: 1 },
      { id: "102", position: 2 },
      { id: "104", position: 3 },
      { id: "103", position: 4 },
    ];
    const result = verifyPlacement(BEFORE, after, "104", { after_item_id: "101" });
    expect(result).toEqual({ ok: false, reason: "The moved item did not land next to its intended neighbour." });
  });
});

describe("derivePlacementIntent", () => {
  it("reads an absolute position back onto the saved order with gaps", () => {
    expect(derivePlacementIntent(GAPPED, "104", 3)).toEqual({ after_item_id: "102" });
    expect(derivePlacementIntent(GAPPED, "101", 1)).toEqual({ at: "start" });
    expect(derivePlacementIntent(GAPPED, "101", 8)).toEqual({ at: "end" });
    expect(derivePlacementIntent(GAPPED, "101", 7)).toEqual({ at: "end" });
    expect(derivePlacementIntent(GAPPED, "102", 2)).toEqual({ after_item_id: "101" });
    const gapless = [
      { id: "1", position: 1 },
      { id: "2", position: 2 },
      { id: "3", position: 3 },
      { id: "4", position: 4 },
      { id: "5", position: 5 },
    ];
    expect(derivePlacementIntent(gapless, "2", 4)).toEqual({ after_item_id: "4" });
    expect(derivePlacementIntent(gapless, "2", 3)).toEqual({ after_item_id: "3" });
  });
});

describe("module placement readback", () => {
  it("reads the full module item list and verifies the whole saved order", () => {
    const plan = planBrowserReadback(catalog.operations, write("canvas_update_module_item"), {
      course_id: "42", module_id: "7", id: "104", module_item_position: 3,
    }, undefined);
    expect(plan).not.toBeNull();
    expect(plan!.strategy).toBe("collection-order-neighbour");
    expect(plan!.readOperation.toolName).toBe("canvas_list_module_items");
    expect(plan!.placement).toEqual({ itemId: "104", position: 3 });
    const before = readbackPreImage(plan, { ok: true, data: GAPPED });
    expect(before).toBeDefined();
    const after = [
      { id: "101", position: 1 },
      { id: "102", position: 2 },
      { id: "104", position: 3 },
      { id: "103", position: 6 },
    ];
    expect(evaluateBrowserReadback(plan, { ok: true, data: after }, before)).toMatchObject({
      status: "verified", evidence: "fresh_module_order_matches_placement",
    });
  });

  it("reports a displaced bystander as a mismatch with the named reason", () => {
    const plan = planBrowserReadback(catalog.operations, write("canvas_update_module_item"), {
      course_id: "42", module_id: "7", id: "104", module_item_position: 3,
    }, undefined)!;
    const before = readbackPreImage(plan, { ok: true, data: GAPPED });
    const after = [
      { id: "101", position: 1 },
      { id: "104", position: 2 },
      { id: "103", position: 3 },
      { id: "102", position: 4 },
    ];
    expect(evaluateBrowserReadback(plan, { ok: true, data: after }, before)).toMatchObject({
      status: "mismatch", evidence: "Other items in this module moved.",
    });
  });

  it("stays unconfirmed without the order read before the write", () => {
    const plan = planBrowserReadback(catalog.operations, write("canvas_update_module_item"), {
      course_id: "42", module_id: "7", id: "104", module_item_position: 3,
    }, undefined)!;
    expect(evaluateBrowserReadback(plan, { ok: true, data: GAPPED })).toMatchObject({
      status: "unconfirmed", evidence: "module_order_preimage_unavailable",
    });
  });

  it("reads the full module list for a module move", () => {
    const plan = planBrowserReadback(catalog.operations, write("canvas_update_module"), {
      course_id: "42", id: "88", module_position: 2,
    }, undefined);
    expect(plan).not.toBeNull();
    expect(plan!.strategy).toBe("collection-order-neighbour");
    expect(plan!.readOperation.toolName).toBe("canvas_list_modules");
    expect(plan!.placement).toEqual({ itemId: "88", position: 2 });
  });

  it("leaves a rename with no position on the generic single-record read", () => {
    const plan = planBrowserReadback(catalog.operations, write("canvas_update_module_item"), {
      course_id: "42", module_id: "7", id: "104", module_item_title: "Renamed item",
    }, undefined);
    expect(plan).not.toBeNull();
    expect(plan!.strategy).toBe("updated-resource");
    expect(plan!.readOperation.toolName).toBe("canvas_show_module_item");
  });
});
