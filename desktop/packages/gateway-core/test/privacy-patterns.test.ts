import { describe, expect, it } from "vitest";
import {
  emailPattern,
  institutionalPhonePatterns,
  privacyPatterns,
  studentIdPatterns,
} from "../src/privacy-patterns.js";
import { maskStructuredIdentifiers } from "../src/privacy.js";

describe("bundled privacy patterns", () => {
  it("loads the shared catalog from the bundled module", () => {
    const catalog = privacyPatterns();
    expect(catalog.schema).toBe("morrow.privacy-patterns.v1");
    expect(catalog.markers.ssn).toBe("[SSN removed]");
    expect(catalog.institutional_phone.window).toBe(160);
    expect(emailPattern().test("jane@example.test")).toBe(true);
    expect(studentIdPatterns()).toHaveLength(2);
    expect(privacyPatterns().teaching_content_routes.routes.has("canvas_show_page_courses")).toBe(true);
    expect(privacyPatterns().teaching_content_routes.routes.has("canvas_read_course_file_text")).toBe(false);
    expect(institutionalPhonePatterns().institutional.test("Help desk")).toBe(true);
  });

  it("masks the structured identifiers without any runtime file or environment read", () => {
    expect(maskStructuredIdentifiers("SSN 123-45-6789")).toBe("SSN [SSN removed]");
    expect(maskStructuredIdentifiers("DOB: 03/14/2011")).toBe("DOB: [birth date removed]");
    expect(maskStructuredIdentifiers("Call my cell 954-555-0142")).toBe("Call my cell [phone removed]");
    expect(maskStructuredIdentifiers("Student ID: 06123456")).toBe("Student ID: [student ID removed]");
  });

  it("leaves a roster-owned platform id for the roster pass", () => {
    expect(maskStructuredIdentifiers("student_id=98765", { preserveStudentIds: new Set(["98765"]) }))
      .toBe("student_id=98765");
  });
});
