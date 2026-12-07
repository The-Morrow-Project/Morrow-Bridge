import { describe, expect, it } from "vitest";
import { bodyIntegrityRefusals, embedCensus, integrityRefusalMessage, WHOLE_BODY_UPDATE_FIELDS, wholeBodyEditRefusal } from "../src/canvas-write-integrity.js";

const IFRAME = '<iframe src="https://school.instructure.com/courses/42/external_tools/9"></iframe>';
const prose = (count: number) => `<p>${"Cell transport moves oxygen across a membrane. ".repeat(Math.ceil(count / 47))}</p>`;

describe("whole-body Canvas write integrity", () => {
  it("refuses a body that loses an iframe", () => {
    const refusals = bodyIntegrityRefusals(`<p>Read this.</p>${IFRAME}`, "<p>Read this.</p>");
    expect(refusals.map((entry) => entry.reason)).toEqual(["lost_embeds"]);
    expect(refusals[0]?.lost).toEqual(["iframe"]);
    expect(integrityRefusalMessage(refusals)).toMatch(/^This change would lose part of the content:/);
  });

  it("refuses scrub placeholders, escaped markup, most text loss, and duplication", () => {
    const body = prose(600);
    expect(bodyIntegrityRefusals(body, body.replace("membrane.", "[phone removed].")).some((entry) => entry.reason === "scrub_placeholder")).toBe(true);
    expect(bodyIntegrityRefusals("<p>Real.</p>", "<p>Real.</p>&lt;p&gt;Escaped&lt;/p&gt;").some((entry) => entry.reason === "escaped_markup")).toBe(true);
    expect(bodyIntegrityRefusals(body, "<p>Short.</p>").some((entry) => entry.reason === "large_removal")).toBe(true);
    expect(bodyIntegrityRefusals(body, `${body}${body}`).some((entry) => entry.reason === "duplicated_content")).toBe(true);
  });

  it("counts every embed kind and LTI launch link", () => {
    expect(embedCensus(`${IFRAME}<video></video><audio></audio><object></object><embed><a href="/courses/42/lti_launch?x=1">Lab</a>`))
      .toEqual({ iframe: 1, video: 1, audio: 1, object: 1, embed: 1, lti: 1 });
  });

  it("refuses a raw whole-body update in Edit before send", () => {
    const key = "PUT /v1/courses/{course_id}/pages/{url_or_id}#update_create_page_courses";
    expect(Object.hasOwn(WHOLE_BODY_UPDATE_FIELDS, key)).toBe(true);
    expect(wholeBodyEditRefusal(key, { course_id: "42", url_or_id: "lesson", wiki_page_body: IFRAME })).toMatch(/^Morrow sent nothing\./);
    expect(wholeBodyEditRefusal("POST /v1/courses/{course_id}/pages#create_page_courses", { wiki_page_body: IFRAME })).toBeNull();
  });
});


describe("sentence conservation", () => {
  it("refuses an undeclared sentence removal and passes a declared one", () => {
    const body = "<p>Cells have membranes that control what enters. Oxygen moves across the membrane by diffusion. Water follows its concentration gradient.</p>";
    const after = "<p>Cells have membranes that control what enters. Water follows its concentration gradient.</p>";
    expect(bodyIntegrityRefusals(body, after).some((entry) => entry.reason === "sentence_removed")).toBe(true);
    expect(bodyIntegrityRefusals(body, after, ["Oxygen moves across the membrane by diffusion."]).some((entry) => entry.reason === "sentence_removed")).toBe(false);
  });

  it("refuses an appended duplicate sentence", () => {
    const sentence = "Oxygen moves across the membrane by diffusion.";
    expect(bodyIntegrityRefusals(`<p>${sentence}</p>`, `<p>${sentence} ${sentence}</p>`).some((entry) => entry.reason === "sentence_duplicated")).toBe(true);
  });
});
