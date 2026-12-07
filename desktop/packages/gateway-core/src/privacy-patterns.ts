import { PRIVACY_PATTERNS_JSON_BASE64 } from "./privacy-patterns.generated.js";

/**
 * The shared privacy catalog, bundled into this package. The patterns, word
 * lists, markers, plain-scrub fields and teaching-content routes live in one
 * file at the repository root and in one generated module here, so the desktop
 * boundary and the Muse boundary read the same values. A packaged gateway-core
 * carries the module in dist and never reads a file from disk, so a planted
 * file beside the install cannot weaken masking.
 */
export interface PrivacyPatternSource {
  readonly source: string;
  readonly flags?: string;
}

export interface TeachingContentRouteEntry {
  readonly provider: "canvas" | "moodle";
  readonly tool: string;
  readonly route: string;
}

export interface PrivacyPatterns {
  readonly schema: "morrow.privacy-patterns.v1";
  readonly version: number;
  readonly patterns: {
    readonly email: PrivacyPatternSource;
    readonly ssn: PrivacyPatternSource;
    readonly date_of_birth: PrivacyPatternSource;
    readonly phone: PrivacyPatternSource;
  };
  readonly student_id: {
    readonly label: string;
    readonly sid_label: string;
    readonly gap: string;
    readonly sid_gap: string;
    readonly value: string;
    readonly label_exclusions: readonly string[];
  };
  readonly institutional_phone: {
    readonly window: number;
    readonly sentences: number;
    readonly institutional: string;
    readonly personal: string;
  };
  readonly toll_free_area_codes: readonly string[];
  readonly teaching_content_routes: {
    readonly routes: ReadonlyMap<string, TeachingContentRouteEntry>;
    readonly deny: {
      readonly route_patterns: readonly RegExp[];
      readonly include_values: ReadonlySet<string>;
      readonly query_parameters: ReadonlySet<string>;
    };
  };
  readonly markers: {
    readonly email: string;
    readonly ssn: string;
    readonly date_of_birth: string;
    readonly phone: string;
    readonly student_id: string;
    readonly removed: string;
  };
  readonly plain_scrub: {
    readonly student_fields: readonly string[];
    readonly person_containers: readonly string[];
    readonly person_fields: readonly string[];
  };
}

let cached: PrivacyPatterns | undefined;

function strings(value: unknown, name: string): readonly string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.length === 0)) {
    throw new TypeError(`privacy pattern ${name} is invalid`);
  }
  return Object.freeze([...value]);
}

function pattern(value: unknown, name: string): PrivacyPatternSource {
  if (typeof value !== "object" || value === null) throw new TypeError(`privacy pattern ${name} is invalid`);
  const source = (value as { readonly source?: unknown }).source;
  const flags = (value as { readonly flags?: unknown }).flags;
  if (typeof source !== "string" || source.length === 0) throw new TypeError(`privacy pattern ${name} is invalid`);
  if (flags !== undefined && (typeof flags !== "string" || !/^[gimsuy]*$/u.test(flags))) {
    throw new TypeError(`privacy pattern ${name} flags are invalid`);
  }
  new RegExp(source, flags ?? "");
  return Object.freeze({ source, ...(flags === undefined ? {} : { flags }) });
}

function count(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 10_000) {
    throw new TypeError(`privacy pattern ${name} is invalid`);
  }
  return value;
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`privacy pattern ${name} is invalid`);
  return value;
}

function teachingContentRoutes(value: unknown): PrivacyPatterns["teaching_content_routes"] {
  if (typeof value !== "object" || value === null) throw new TypeError("privacy teaching content routes are invalid");
  const section = value as Record<string, unknown>;
  if (!Array.isArray(section.routes)) throw new TypeError("privacy teaching content routes are invalid");
  const routes = new Map<string, TeachingContentRouteEntry>();
  for (const candidate of section.routes) {
    if (typeof candidate !== "object" || candidate === null) throw new TypeError("privacy teaching content route is invalid");
    const entry = candidate as Record<string, unknown>;
    const provider = entry.provider;
    const tool = entry.tool;
    const route = entry.route;
    if (!["canvas", "moodle"].includes(String(provider)) || typeof tool !== "string" || !tool
      || typeof route !== "string" || !route) {
      throw new TypeError("privacy teaching content route is invalid");
    }
    if (routes.has(tool)) throw new TypeError("privacy teaching content route is duplicated");
    routes.set(tool, Object.freeze({ provider: String(provider) as "canvas" | "moodle", tool, route }));
  }
  const deny = section.deny;
  if (typeof deny !== "object" || deny === null) throw new TypeError("privacy teaching content deny list is invalid");
  const denyFields = deny as Record<string, unknown>;
  if (!Array.isArray(denyFields.route_patterns) || !Array.isArray(denyFields.include_values)
    || !Array.isArray(denyFields.query_parameters)) {
    throw new TypeError("privacy teaching content deny list is invalid");
  }
  const routePatterns = denyFields.route_patterns.map((source) => {
    if (typeof source !== "string" || !source) throw new TypeError("privacy teaching content deny pattern is invalid");
    return new RegExp(source, "iu");
  });
  return Object.freeze({
    routes,
    deny: Object.freeze({
      route_patterns: Object.freeze(routePatterns),
      include_values: new Set(strings(denyFields.include_values, "teaching_content_routes.deny.include_values").map((entry) => entry.toLowerCase())),
      query_parameters: new Set(strings(denyFields.query_parameters, "teaching_content_routes.deny.query_parameters").map((entry) => entry.toLowerCase())),
    }),
  });
}

/** Validate the whole catalog before any text is scrubbed with it. */
export function parsePrivacyPatterns(value: unknown): PrivacyPatterns {
  if (typeof value !== "object" || value === null) throw new TypeError("privacy patterns are invalid");
  const root = value as Record<string, unknown>;
  if (root.schema !== "morrow.privacy-patterns.v1") throw new TypeError("privacy pattern schema is invalid");
  const patterns = root.patterns;
  const studentId = root.student_id;
  const institutional = root.institutional_phone;
  const markers = root.markers;
  const plain = root.plain_scrub;
  if (typeof patterns !== "object" || patterns === null) throw new TypeError("privacy patterns are invalid");
  if (typeof studentId !== "object" || studentId === null) throw new TypeError("privacy student id pattern is invalid");
  if (typeof institutional !== "object" || institutional === null) throw new TypeError("privacy institutional phone pattern is invalid");
  if (typeof markers !== "object" || markers === null) throw new TypeError("privacy markers are invalid");
  if (typeof plain !== "object" || plain === null) throw new TypeError("privacy plain scrub fields are invalid");
  const source = patterns as Record<string, unknown>;
  const student = studentId as Record<string, unknown>;
  const phone = institutional as Record<string, unknown>;
  const marker = markers as Record<string, unknown>;
  const scrub = plain as Record<string, unknown>;
  const compiled: PrivacyPatterns = {
    schema: "morrow.privacy-patterns.v1",
    version: typeof root.version === "number" && Number.isSafeInteger(root.version) && root.version >= 1 ? root.version : 1,
    patterns: Object.freeze({
      email: pattern(source.email, "email"),
      ssn: pattern(source.ssn, "ssn"),
      date_of_birth: pattern(source.date_of_birth, "date_of_birth"),
      phone: pattern(source.phone, "phone"),
    }),
    student_id: Object.freeze({
      label: text(student.label, "student_id.label"),
      sid_label: text(student.sid_label, "student_id.sid_label"),
      gap: text(student.gap, "student_id.gap"),
      sid_gap: text(student.sid_gap, "student_id.sid_gap"),
      value: text(student.value, "student_id.value"),
      label_exclusions: strings(student.label_exclusions, "student_id.label_exclusions"),
    }),
    institutional_phone: Object.freeze({
      window: count(phone.window, "institutional_phone.window"),
      sentences: count(phone.sentences, "institutional_phone.sentences"),
      institutional: text(phone.institutional, "institutional_phone.institutional"),
      personal: text(phone.personal, "institutional_phone.personal"),
    }),
    toll_free_area_codes: strings(root.toll_free_area_codes, "toll_free_area_codes"),
    teaching_content_routes: teachingContentRoutes(root.teaching_content_routes),
    markers: Object.freeze({
      email: text(marker.email, "markers.email"),
      ssn: text(marker.ssn, "markers.ssn"),
      date_of_birth: text(marker.date_of_birth, "markers.date_of_birth"),
      phone: text(marker.phone, "markers.phone"),
      student_id: text(marker.student_id, "markers.student_id"),
      removed: text(marker.removed, "markers.removed"),
    }),
    plain_scrub: Object.freeze({
      student_fields: strings(scrub.student_fields, "plain_scrub.student_fields"),
      person_containers: strings(scrub.person_containers, "plain_scrub.person_containers"),
      person_fields: strings(scrub.person_fields, "plain_scrub.person_fields"),
    }),
  };
  // Compile the derived expressions once so a broken catalog fails here.
  new RegExp(`${compiled.student_id.label}${compiled.student_id.gap}${compiled.student_id.value}`, "giu");
  new RegExp(`${compiled.student_id.sid_label}${compiled.student_id.sid_gap}${compiled.student_id.value}`, "gu");
  new RegExp(compiled.institutional_phone.institutional, "iu");
  new RegExp(compiled.institutional_phone.personal, "iu");
  return Object.freeze(compiled);
}

/** Decode and cache the bundled catalog. */
export function privacyPatterns(): PrivacyPatterns {
  if (cached) return cached;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(PRIVACY_PATTERNS_JSON_BASE64, "base64").toString("utf8"));
  } catch {
    throw new Error("privacy_patterns_unavailable");
  }
  cached = parsePrivacyPatterns(parsed);
  return cached;
}

/** One fresh compiled pattern, so a global flag never leaks its index between calls. */
export function privacyRegExp(name: keyof PrivacyPatterns["patterns"]): RegExp {
  const source = privacyPatterns().patterns[name];
  const flags = `${source.flags ?? ""}${(source.flags ?? "").includes("g") ? "" : "g"}${(source.flags ?? "").includes("u") ? "" : "u"}`;
  return new RegExp(source.source, flags);
}

/** The match-all expression for the unrostered address rule. */
export function emailPattern(): RegExp {
  return new RegExp(privacyPatterns().patterns.email.source, "giu");
}

/** The two student-id expressions, label plus gap plus value. */
export function studentIdPatterns(): readonly RegExp[] {
  const student = privacyPatterns().student_id;
  return [
    new RegExp(`${student.label}${student.gap}${student.value}`, "giu"),
    new RegExp(`${student.sid_label}${student.sid_gap}${student.value}`, "gu"),
  ];
}

/** The institutional and personal phone word lists, compiled case-insensitively. */
export function institutionalPhonePatterns(): {
  readonly institutional: RegExp;
  readonly personal: RegExp;
} {
  const phone = privacyPatterns().institutional_phone;
  return {
    institutional: new RegExp(phone.institutional, "iu"),
    personal: new RegExp(phone.personal, "iu"),
  };
}
