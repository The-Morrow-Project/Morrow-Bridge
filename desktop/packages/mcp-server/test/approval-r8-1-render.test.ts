import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { JsonObject } from "@morrow/contracts";
import { chromium, type Browser, type Page } from "playwright";
import { LoopbackApprovalServer, REVIEW_OPEN_NONCE, reviewApprovalProof } from "../src/approval-server.js";

const operationId = "op:r8-1-render-1234";

function operationSnapshot(extraArgs: JsonObject = {}): JsonObject {
  return {
    schema: "morrow.operation.v1",
    operationId,
    state: "awaiting_approval",
    verificationStatus: "unconfirmed",
    dispatchAttempt: 0,
    approvalExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    plan: {
      tool: "moodle_update_page",
      arguments: { course_id: 2, module_id: 6, name: "Week 2 overview", ...extraArgs },
    },
  };
}

function editAccessView(unchecked: boolean): JsonObject {
  return {
    schema: "morrow.edit-access.v1",
    state: "awaiting_approval",
    expiresAt: Date.now() + 900_000,
    selections: [{
      sourceBindingId: "moodle-chem",
      provider: "moodle",
      site: "https://moodle.example.edu",
      actions: [
        { id: "moodle_page_content", label: "Page content", unchecked: false },
        ...(unchecked ? [{ id: "action:moodle:moodle_update_book_chapter", label: "Update a Book chapter", unchecked: true }] : []),
      ],
    }],
  };
}

interface Started {
  server: LoopbackApprovalServer;
  baseUrl: string;
}

async function startReviewServer(options: {
  editAccess?: JsonObject;
  rememberOffer?: { categoryId: string; label: string };
  extraArgs?: JsonObject;
} = {}): Promise<Started> {
  const snapshot = operationSnapshot(options.extraArgs);
  const server = new LoopbackApprovalServer({
    operationGet: () => snapshot,
    operationList: () => ({ schema: "morrow.operations.list.v1", returned: 1, operations: [snapshot] }),
    operationReviewContext: async () => ({ targets: [
      { field: "course_id", label: "Course", name: "Biology 101" },
      { field: "module_id", label: "Page", name: "Week 2 overview" },
    ] }),
    approveOperation: () => snapshot,
    runApprovedOperation: async () => undefined,
    cancelOperation: () => snapshot,
    setApprovalBaseUrl: () => undefined,
    rememberOffer: async () => options.rememberOffer ?? { categoryId: "canvas_pages_text", label: "Edit page text and titles" },
    rememberKind: async () => "saved",
    connectionName: () => "Chemistry",
    ...(options.editAccess ? { editAccessGet: () => options.editAccess! } : {}),
  });
  const baseUrl = await server.start();
  return { server, baseUrl };
}

async function openPath(browser: Browser, server: LoopbackApprovalServer, path: string, width: number): Promise<{ page: Page; close: () => Promise<void> }> {
  const presence = server.approvalPresence;
  if (!presence) throw new Error("the approval server did not start");
  const proof = reviewApprovalProof(presence.key, path, REVIEW_OPEN_NONCE);
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    extraHTTPHeaders: { accept: "text/html", "x-morrow-review-presence": proof },
  });
  const page = await context.newPage();
  await page.goto(`${presence.origin}${path}`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  return { page, close: () => context.close() };
}

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

describe("A5-02 approval title", () => {
  it("renders the h1 at the 32px display pair on the card content edge", async () => {
    const { server, baseUrl } = await startReviewServer();
    try {
      const { page, close } = await openPath(browser, server, `/operations/${encodeURIComponent(operationId)}`, 1440);
      try {
        const measured = await page.evaluate(() => {
          const h1 = document.querySelector(".hero h1") as HTMLElement;
          const section = document.querySelector(".change-content, .section") as HTMLElement;
          const cardContentLeft = section.getBoundingClientRect().left + parseFloat(getComputedStyle(section).paddingLeft);
          return {
            fontSize: getComputedStyle(h1).fontSize,
            letterSpacing: parseFloat(getComputedStyle(h1).letterSpacing),
            h1Left: h1.getBoundingClientRect().left,
            cardContentLeft,
          };
        });
        expect(measured.fontSize).toBe("32px");
        expect(measured.letterSpacing).toBeCloseTo(0.416, 2);
        expect(measured.h1Left).toBeCloseTo(measured.cardContentLeft, 0);
      } finally {
        await close();
      }
    } finally {
      await server.close();
    }
    expect(baseUrl).toContain("http://127.0.0.1");
  });
});

describe("A5-24 unchecked actions apart", () => {
  it("splits the groups, boxes the unchecked ones, and gates Turn on Edit on the checkbox", async () => {
    const { server } = await startReviewServer({ editAccess: editAccessView(true) });
    try {
      const { page, close } = await openPath(browser, server, "/edit-access/r8-1-review", 1440);
      try {
        const state = await page.evaluate(() => {
          const box = document.querySelector(".unchecked-group") as HTMLElement;
          const gate = document.querySelector("input[data-approve-gate]") as HTMLInputElement;
          const approve = document.querySelector(".decision .actions .approve") as HTMLButtonElement;
          return {
            checkedGroup: [...document.querySelectorAll(".preview-label")].some((p) => p.textContent === "Changes Morrow can check"),
            uncheckedGroup: [...document.querySelectorAll(".preview-label")].some((p) => p.textContent === "Changes Morrow cannot check"),
            boxed: box ? getComputedStyle(box).borderTopWidth !== "0px" : false,
            warningInside: box ? box.textContent?.includes("Morrow cannot check the saved result") ?? false : false,
            gateLabel: gate?.closest("label")?.textContent ?? "",
            disabledAtRest: approve?.disabled,
          };
        });
        expect(state.checkedGroup).toBe(true);
        expect(state.uncheckedGroup).toBe(true);
        expect(state.boxed).toBe(true);
        expect(state.warningInside).toBe(true);
        expect(state.gateLabel).toContain("I understand Morrow cannot check these after it saves them.");
        expect(state.disabledAtRest).toBe(true);

        await page.check("input[data-approve-gate]");
        expect(await page.$eval(".decision .actions .approve", (el) => (el as HTMLButtonElement).disabled)).toBe(false);
        await page.uncheck("input[data-approve-gate]");
        expect(await page.$eval(".decision .actions .approve", (el) => (el as HTMLButtonElement).disabled)).toBe(true);
      } finally {
        await close();
      }
    } finally {
      await server.close();
    }
  });

  it("shows no unchecked group and leaves Turn on Edit enabled when every action can be checked", async () => {
    const { server } = await startReviewServer({ editAccess: editAccessView(false) });
    try {
      const { page, close } = await openPath(browser, server, "/edit-access/r8-1-empty", 1440);
      try {
        const state = await page.evaluate(() => ({
          cannot: document.body.textContent?.includes("Changes Morrow cannot check") ?? false,
          gate: document.querySelectorAll("input[data-approve-gate]").length,
          disabled: (document.querySelector(".decision .actions .approve") as HTMLButtonElement).disabled,
        }));
        expect(state.cannot).toBe(false);
        expect(state.gate).toBe(0);
        expect(state.disabled).toBe(false);
      } finally {
        await close();
      }
    } finally {
      await server.close();
    }
  });
});

describe("A5-26 primary outranks the broad grant", () => {
  it("keeps the primary at least as wide as the secondary at every breakpoint", async () => {
    const { server } = await startReviewServer();
    try {
      const { page, close } = await openPath(browser, server, `/operations/${encodeURIComponent(operationId)}`, 1440);
      try {
        for (const width of [320, 390, 700, 1440, 1920]) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(40);
            const widths = await page.evaluate(() => {
            const primary = document.querySelector(".decision .actions .approve:not(.secondary)") as HTMLElement;
            const secondary = document.querySelector(".decision .actions .approve.secondary") as HTMLElement;
            const actions = document.querySelector(".decision .actions") as HTMLElement;
            return {
              primary: primary.getBoundingClientRect().width,
              secondary: secondary.getBoundingClientRect().width,
              gap: secondary.getBoundingClientRect().top - primary.getBoundingClientRect().bottom,
              actions: actions.getBoundingClientRect().width - parseFloat(getComputedStyle(actions).paddingLeft) - parseFloat(getComputedStyle(actions).paddingRight),
            };
          });
          expect(widths.primary, `primary vs secondary at ${width}px`).toBeGreaterThanOrEqual(widths.secondary - 0.5);
          expect(widths.gap, `stacked button gap at ${width}px`).toBeGreaterThanOrEqual(6);
          if (width <= 390) {
            expect(widths.primary, `primary full width at ${width}px`).toBeCloseTo(widths.actions, 0);
            expect(widths.secondary, `secondary full width at ${width}px`).toBeCloseTo(widths.actions, 0);
          }
        }
      } finally {
        await close();
      }
    } finally {
      await server.close();
    }
  });

  it("renders category-specific remember copy for canvas_dates and canvas_modules_structure", async () => {
    for (const [offer, expected] of [
      [{ categoryId: "canvas_dates", label: "Change due dates and availability dates" }, "Apply and stop asking for date changes here"],
      [{ categoryId: "canvas_modules_structure", label: "Rename and reorder modules and items" }, "Apply and stop asking for module order here"],
    ] as const) {
      const { server } = await startReviewServer({ rememberOffer: offer });
      try {
        const { page, close } = await openPath(browser, server, `/operations/${encodeURIComponent(operationId)}`, 1440);
        try {
          const secondaryText = await page.$eval(".decision .actions .approve.secondary", (el) => el.textContent?.trim() ?? "");
          expect(secondaryText).toBe(expected);
        } finally {
          await close();
        }
      } finally {
        await server.close();
      }
    }
  });
});

describe("A5-27 one label column", () => {
  it("starts destination values and request values at the same x without mid-word label breaks", async () => {
    const { server } = await startReviewServer({
      extraArgs: {
        instructions: "Read chapters 1 and 2.",
        available_from: "2026-12-07T08:00:00Z",
        target_section_id: "section-2",
      },
    });
    try {
      const { page, close } = await openPath(browser, server, `/operations/${encodeURIComponent(operationId)}`, 1440);
      try {
        for (const width of [320, 390, 700, 1440, 1920]) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(40);
          const measured = await page.evaluate(() => {
            const destination = document.querySelector(".destination dd") as HTMLElement;
            const dts = [...document.querySelectorAll(".request > div:not(.rich-text) dt")] as HTMLElement[];
            const dds = [...document.querySelectorAll(".request > div:not(.rich-text) dd")] as HTMLElement[];
            const firstWordRectCounts = dts.map((dt) => {
              const textNode = dt.firstChild;
              const text = dt.textContent ?? "";
              const firstWordLen = (text.split(/\s+/)[0] ?? "").length;
              if (!textNode || textNode.nodeType !== Node.TEXT_NODE || firstWordLen === 0) return { label: text, lines: 0 };
              const range = document.createRange();
              range.setStart(textNode, 0);
              range.setEnd(textNode, firstWordLen);
              return { label: text, lines: range.getClientRects().length, overflow: dt.scrollWidth > dt.clientWidth };
            });
            return {
              destination: destination.getBoundingClientRect().left,
              ddLefts: dds.map((dd) => dd.getBoundingClientRect().left),
              firstWordRectCounts,
              pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
            };
          });
          expect(measured.pageOverflow, `no horizontal overflow at ${width}px`).toBe(false);
          for (const ddLeft of measured.ddLefts) {
            expect(ddLeft, `shared label column at ${width}px`).toBeCloseTo(measured.destination, 0);
          }
          for (const item of measured.firstWordRectCounts) {
            expect(item.overflow, `no label overflow for ${item.label} at ${width}px`).toBe(false);
            expect(item.lines, `no mid-word wrap in "${item.label}" at ${width}px`).toBe(1);
          }
        }
      } finally {
        await close();
      }
    } finally {
      await server.close();
    }
  });
});
