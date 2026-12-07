import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test, { after } from "node:test";
import { clearExtensionGlobals, loadExtensionPage } from "./lib/extension-dom.mjs";
import { PROBLEM_CODES, problemText } from "../../connector/extension/src/bridge-problem-copy.js";
import {
  canvasProtectedRoster,
  protectLocalRequest,
  sourceProtectedRoster,
} from "../../connector/extension/src/protected-request.js";

const root = new URL("../../", import.meta.url);
const NOW = 2_000_000;
const MICHAELA = {
  id: 7,
  name: "Michaela Brook",
  sortable_name: "Brook, Michaela",
  short_name: "Michaela",
  email: "michaela.brook@example.edu",
  login_id: "mbrook",
  sis_user_id: "A1001",
  integration_id: "person-7",
};
const MORGAN = {
  id: 42,
  name: "Morgan Brook",
  sortable_name: "Brook, Morgan",
  short_name: "Morgan",
  email: "morgan.brook@example.edu",
  login_id: "mbrook2",
  sis_user_id: "A1002",
};

function roster(values = [MORGAN, MICHAELA]) {
  return sourceProtectedRoster(values);
}

function protect(text, assertedIdentifiers, fields = {}) {
  return protectLocalRequest({
    sourceBindingId: "canvas:course-1001",
    courseId: "1001",
    text,
    assertedIdentifiers,
    roster: roster(),
    rosterComplete: true,
    rosterFreshAt: NOW,
    now: NOW,
    ...fields,
  }).protectedText;
}

after(clearExtensionGlobals);

test("local protection replaces names and Canvas identifiers with stable course-local labels", () => {
  const protectedText = protect(
    "Review Michaela Brook at michaela.brook@example.edu, login mbrook, SIS A1001, and student #7.",
    ["Michaela Brook", "michaela.brook@example.edu", "mbrook", "A1001", "7"],
  );
  assert.equal(
    protectedText,
    "Review Student A1 at Student A1, login Student A1, SIS Student A1, and student #Student A1.",
  );
  assert.doesNotMatch(protectedText, /Michaela|Brook|example\.edu|mbrook|A1001|\b7\b/iu);

  const reordered = protectLocalRequest({
    sourceBindingId: "canvas:course-1001",
    courseId: "1001",
    text: "Compare Michaela Brook with Morgan Brook.",
    assertedIdentifiers: ["Michaela Brook", "Morgan Brook"],
    roster: roster([MICHAELA, MORGAN]),
    rosterComplete: true,
    rosterFreshAt: NOW,
    now: NOW,
  }).protectedText;
  assert.equal(reordered, "Compare Student A1 with Student A2.");
});

test("local protection keeps label bindings stable when the course roster changes", () => {
  const unused = { id: 99, name: "Taylor North", email: "taylor@example.edu" };
  const first = protectLocalRequest({
    sourceBindingId: "canvas:course-1001", courseId: "1001",
    text: "Review Morgan Brook.", assertedIdentifiers: ["Morgan Brook"],
    roster: roster([MORGAN, unused]), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  });
  const addedEarlierId = { id: 1, name: "Alex Lane", email: "alex@example.edu" };
  const second = protectLocalRequest({
    sourceBindingId: "canvas:course-1001", courseId: "1001",
    text: "Compare Morgan Brook with Alex Lane.", assertedIdentifiers: ["Morgan Brook", "Alex Lane"],
    roster: sourceProtectedRoster([addedEarlierId, MORGAN, unused]), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
    labelsById: first.labelsById,
  });
  assert.equal(first.protectedText, "Review Student A1.");
  assert.deepEqual(first.labelsById, { 42: "Student A1" });
  assert.equal(second.protectedText, "Compare Student A1 with Student A2.");
  assert.deepEqual(second.labelsById, { 1: "Student A2", 42: "Student A1" });
  const followUp = protectLocalRequest({
    sourceBindingId: "canvas:course-1001", courseId: "1001",
    text: "Explain Student A1's result.", assertedIdentifiers: ["Student A1"],
    roster: sourceProtectedRoster([addedEarlierId, MORGAN, unused]), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
    labelsById: second.labelsById,
  });
  assert.equal(followUp.protectedText, "Explain Student A1's result.");
});

test("local protection covers structured identity fields and more than one learner", () => {
  const input = JSON.stringify({
    student_id: 7,
    student_email: "michaela.brook@example.edu",
    note: "Compare Michaela Brook and Morgan Brook (A1002).",
  });
  const protectedText = protect(input, ["7", "michaela.brook@example.edu", "Michaela Brook", "Morgan Brook", "A1002"]);
  assert.deepEqual(JSON.parse(protectedText), {
    student_id: "Student A1",
    student_email: "Student A1",
    note: "Compare Student A1 and Student A2 (Student A2).",
  });
});

test("local protection preserves an ordinary score that equals a learner ID", () => {
  const protectedText = protect(
    "Michaela Brook scored 42 out of 50; student #7 needs review.",
    ["Michaela Brook"],
  );
  assert.equal(protectedText, "Student A1 scored 42 out of 50; student #Student A1 needs review.");

  const explicitId = protect("Compare student #42 with Michaela Brook.", ["42", "Michaela Brook"]);
  assert.equal(explicitId, "Compare student #Student A2 with Student A1.");
});

test("Canvas roster protection keeps a matching deleted learner and rejects mismatched history", () => {
  const deleted = [{
    course_id: 1001,
    type: "StudentEnrollment",
    enrollment_state: "deleted",
    user_id: 42,
    sis_user_id: "A1002",
    user: MORGAN,
  }];
  const combined = canvasProtectedRoster([MICHAELA], deleted, "1001");
  assert.deepEqual(combined.map((identity) => identity.id), ["7", "42"]);
  assert.throws(
    () => canvasProtectedRoster([MICHAELA], [{ ...deleted[0], course_id: 1 }], "1001"),
    /protected_request_roster_history_mismatch/,
  );
});

test("local protection fails closed for ambiguity, unknown data, stale or incomplete rosters, and existing labels", () => {
  assert.throws(() => protect("Review Brook.", ["Brook"]), /protected_request_identifier_ambiguous/);
  assert.throws(
    () => protect("Review Michaela Brook at stranger@example.edu.", ["Michaela Brook"]),
    /protected_request_identifier_unknown/,
  );
  assert.throws(
    () => protect("Review Michaela Brook.", ["Michaela Brook"], { rosterFreshAt: NOW - 60_001 }),
    /protected_request_roster_stale/,
  );
  assert.throws(
    () => protect("Review Michaela Brook.", ["Michaela Brook"], { rosterComplete: false }),
    /protected_request_roster_incomplete/,
  );
  assert.throws(
    () => protect("Compare Michaela Brook with student  A1.", ["Michaela Brook"]),
    /protected_request_existing_label_refused/,
  );
  assert.throws(
    () => protect("Review Michaela Brook.", ["michaela.brook@example.edu"]),
    /protected_request_assertion_missing/,
  );
});

const COURSE = [
  { id: 98765, name: "Jane Doe", sortable_name: "Doe, Jane", short_name: "Janie D", login_id: "jdoe", email: "jane.doe@school.edu", sis_user_id: "20231234" },
  { id: 55123, name: "José García", sortable_name: "García, José", login_id: "jgarcia", email: "jgarcia@school.edu" },
  { id: 44001, name: "Will Grant", sortable_name: "Grant, Will", login_id: "wgrant" },
  { id: 44002, name: "Mia Chen", sortable_name: "Chen, Mia" },
];

function protectCourse(text, assertedIdentifiers, fields = {}) {
  return protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text, assertedIdentifiers,
    roster: canvasProtectedRoster(COURSE, [], "1"), rosterComplete: true, rosterFreshAt: NOW, now: NOW, ...fields,
  });
}

test("local protection matches a rostered name written without its accents, on both sides", () => {
  const unasserted = protectCourse("Jane Doe and Jose Garcia are failing", ["Jane Doe"]).protectedText;
  assert.doesNotMatch(unasserted, /Jos|Garc/iu);
  assert.match(unasserted, /^Student A\d+ and Student A\d+ are failing$/u);
  const asserted = protectCourse("Please review Jose Garcia.", ["Jose Garcia"]).protectedText;
  assert.match(asserted, /^Please review Student A\d+\.$/u);
  const accented = protectCourse("Please review José García.", ["Jose Garcia"]).protectedText;
  assert.equal(accented, asserted);
});

// A leading title or a family-name particle is prose, not a reference to one student: "Dr."
// in the educator's words names the course's teacher, so neither word may be replaced with a
// student's label and come back as that student's name on the write path.
test("a leading title or a family-name particle never stands for a rostered student", () => {
  const honorifics = [
    { id: 771, name: "Dr. Jane Doe", sortable_name: "Doe, Jane" },
    { id: 772, name: "Ms. Ada Frizzle" },
    { id: 773, name: "Ana van der Berg" },
    { id: 774, name: "Van Nguyen" },
  ];
  const protectTitles = (text, assertedIdentifiers = []) => protectLocalRequest({
    sourceBindingId: "canvas:course-1001", courseId: "1001", text, assertedIdentifiers,
    roster: sourceProtectedRoster(honorifics), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  });
  const teacher = "Dr. Smith will collect the homework. Ms. Brown graded it.";
  assert.equal(protectTitles(teacher).protectedText, teacher);
  assert.equal(protectTitles("Van and Der asked a question.").protectedText, "Van and Der asked a question.");
  // A capitalized word that matched nobody inside a sentence still asks, as "Der" here;
  // the title itself is not a name question.
  assert.deepEqual(protectTitles("Van and Der asked a question.").unmatchedNames, ["Der"]);
  assert.doesNotMatch(protectTitles("Ask Dr. Smith to send it.").protectedText, /Student A/u);
  // The students' own names still replace, with or without the title or particle.
  assert.doesNotMatch(protectTitles("Ask Dr. Jane Doe to submit.").protectedText, /Jane|Doe/u);
  assert.doesNotMatch(protectTitles("Ask Ms. Ada Frizzle to submit.").protectedText, /Frizzle/u);
  assert.doesNotMatch(protectTitles("Ask Ana van der Berg and Berg to submit.").protectedText, /Berg/u);
  assert.doesNotMatch(protectTitles("Ask Nguyen and Van Nguyen to submit.").protectedText, /Nguyen/u);
});

// Both learner boundaries read one roster the same way: the Bridge for what the educator types,
// the gateway for what a tool result carries.
const SCRIPT_ROSTER = [
  { id: 721, name: "王小明" },
  { id: 722, name: "佐藤 花子" },
  { id: 723, name: "김민준" },
  { id: 724, name: "محمد علي" },
  { id: 725, name: "דוד כהן" },
  { id: 726, name: "สมชาย ใจดี" },
  { id: 727, name: "Ada Lovelace" },
  { id: 731, name: "Sean O'Brien" },
  { id: 732, name: "Maria D'Angelo" },
  { id: 733, name: "Ana Smith-Jones" },
  { id: 734, name: "İlkay Yıldız" },
  { id: 735, name: "José García" },
  { id: 736, name: "Liam O’Neil" },
  { id: 741, name: "Łukasz Wałęsa" },
  { id: 742, name: "Søren Kierkegaard" },
  { id: 743, name: "Đorđe Jovanović" },
  { id: 745, name: "Đặng Thu Hà" },
  { id: 746, name: "Guðrún Þórsdóttir" },
  { id: 747, name: "Lætitia Cœur" },
  { id: 748, name: "Jürgen Weiß" },
  { id: 753, name: "欧阳小红" },
  { id: 754, name: "남궁민수" },
  { id: 755, name: "田中太郎" },
];
const SCRIPT_CASES = [
  ["我同意王小明的看法", "我同意<721>的看法"],
  ["请看王小明的作业。", "请看<721>的作业。"],
  ["佐藤花子さんの課題を見てください。", "<722>さんの課題を見てください。"],
  ["花子さんの課題を確認して。", "<722>さんの課題を確認して。"],
  ["김민준의 과제를 확인해 주세요.", "<723>의 과제를 확인해 주세요."],
  ["김 민준 학생", "<723> 학생"],
  ["أرسل ملاحظة لمحمد علي اليوم.", "أرسل ملاحظة ل<724> اليوم."],
  ["שלח הודעה לדוד כהן היום.", "שלח הודעה ל<725> היום."],
  ["ช่วยตรวจงานของสมชายหน่อย", "ช่วยตรวจงานของ<726>หน่อย"],
  ["请看Ada Lovelace的作业。", "请看<727>的作业。"],
  ["Please review Ada Lovelace's essay.", "Please review <727>'s essay."],
  ["ADALOVELACE and ADAS stay as written.", "ADALOVELACE and ADAS stay as written."],
  ["Sean O’Brien submitted the lab.", "<731> submitted the lab."],
  ["Please check O’Brien’s draft.", "Please check <731>’s draft."],
  ["Maria DʼAngelo and D＇Angelo and D`Angelo and D´Angelo asked.", "<732> and <732> and <732> and <732> asked."],
  ["Ana Smith‑Jones wrote this. Smith–Jones replied.", "<733> wrote this. <733> replied."],
  ["İlkay Yıldız submitted late. İlkay asked.", "<734> submitted late. <734> asked."],
  ["Jose Garcia submitted late. Garcia asked.", "<735> submitted late. <735> asked."],
  ["Liam O'Neil asked.", "<736> asked."],
  ["Łukasz Wałęsa submitted late.", "<741> submitted late."],
  ["Lukasz Walesa submitted late. Walesa asked.", "<741> submitted late. <741> asked."],
  ["Soren Kierkegaard asked. Soren replied.", "<742> asked. <742> replied."],
  ["Dorde Jovanovic asked. Dorde replied.", "<743> asked. <743> replied."],
  ["Ilkay Yildiz submitted late. Please ask Yildiz.", "<734> submitted late. Please ask <734>."],
  ["Dang Thu Ha asked.", "<745> asked."],
  ["Gudrun Thorsdottir asked.", "<746> asked."],
  ["Laetitia Coeur asked.", "<747> asked."],
  ["Jurgen Weiss asked. Weiss replied.", "<748> asked. <748> replied."],
  ["请提醒小明交作业。", "请提醒<721>交作业。"],
  ["민준에게 과제를 알려 주세요.", "<723>에게 과제를 알려 주세요."],
  ["小红交了作业，欧阳也交了。", "<753>交了作业，<753>也交了。"],
  ["민수 학생", "<754> 학생"],
  ["太郎さんと田中さん", "<755>さんと<755>さん"],
  ["王老师和김 선생님", "王老师和김 선생님"],
];

function protectScripts(text, assertedIdentifiers = []) {
  return protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text, assertedIdentifiers,
    roster: sourceProtectedRoster(SCRIPT_ROSTER), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  });
}

function byStudent(text, labels) {
  const ids = new Map(Object.entries(labels).map(([id, label]) => [label, id]));
  // Private Chat sends NFKC text, so the gateway result is compared in that form too.
  return text.normalize("NFKC").replace(/Student A[1-9][0-9]*/gu, (label) => `<${ids.get(label) ?? "?"}>`);
}

test("local protection replaces a name in every script and spelling a person writes it in", () => {
  for (const [text, expected] of SCRIPT_CASES) {
    const result = protectScripts(text);
    assert.equal(byStudent(result.protectedText, result.labelsById), expected.normalize("NFKC"), text);
    assert.deepEqual(result.unmatchedNames, [], text);
  }
  // The educator lists the students the message names, in the script the roster writes them.
  assert.equal(byStudent(protectScripts("请看王小明的作业。", ["王小明"]).protectedText, protectScripts("请看王小明的作业。", ["王小明"]).labelsById), "请看<721>的作业。");
  const korean = protectScripts("김민준의 과제를 확인해 주세요.", ["김민준"]);
  assert.equal(byStudent(korean.protectedText, korean.labelsById), "<723>의 과제를 확인해 주세요.");
  const curly = protectScripts("Please check O’Brien’s draft.", ["O'Brien"]);
  assert.equal(byStudent(curly.protectedText, curly.labelsById), "Please check <731>’s draft.");
});

test("the gateway and Morrow Bridge replace the same names in the same places", async () => {
  const { LearnerRoster, LearnerVault, redactKnownLearnerText } = await import("../../packages/gateway-core/dist/privacy.js");
  const scope = { canvasOrigin: "https://canvas.example.test", account: "1", course: "1", principal: "instructor:7", profile: "private-full" };
  const learnerRoster = new LearnerRoster();
  learnerRoster.register(scope, SCRIPT_ROSTER.map(({ id, name }) => ({ id: String(id), name })));
  const context = { learnerRoster, learnerVault: new LearnerVault(":memory:"), learnerScope: scope };
  const labels = Object.fromEntries(SCRIPT_ROSTER.map(({ id, name }) => [String(id), redactKnownLearnerText(name, context)]));
  for (const [text, expected] of SCRIPT_CASES) {
    assert.equal(byStudent(redactKnownLearnerText(text, context), labels), expected.normalize("NFKC"), text);
  }
});

// Both boundaries match a rostered name only as a whole word. Russian, Polish, German, and other
// languages write a name with an ending that changes the word, so that form reaches the assistant
// as written. The learner privacy limits must say so, and must say where Private Chat asks.
const ENDING_ROSTER = [
  { id: 741, name: "Мария Иванова" },
  { id: 742, name: "Łukasz Nowak" },
  { id: 743, name: "Anna Schmidt" },
];
const ENDING_FORMS = ["Напишите Марии Ивановой.", "Sprawdź pracę Łukasza Nowaka.", "Bitte lies Annas Aufsatz."];

function protectEndings(text) {
  return protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text, assertedIdentifiers: [],
    roster: sourceProtectedRoster(ENDING_ROSTER), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  });
}

test("a name written with a grammatical ending passes through as written, as the learner privacy limits say", async () => {
  const { LearnerRoster, LearnerVault, redactKnownLearnerText } = await import("../../packages/gateway-core/dist/privacy.js");
  const scope = { canvasOrigin: "https://canvas.example.test", account: "1", course: "1", principal: "instructor:7", profile: "private-full" };
  const learnerRoster = new LearnerRoster();
  learnerRoster.register(scope, ENDING_ROSTER.map(({ id, name }) => ({ id: String(id), name })));
  const context = { learnerRoster, learnerVault: new LearnerVault(":memory:"), learnerScope: scope };
  for (const { name } of ENDING_ROSTER) assert.match(redactKnownLearnerText(`Bitte lies ${name}.`, context), /^Bitte lies Student A\d+\.$/u, name);
  for (const text of ENDING_FORMS) {
    assert.equal(redactKnownLearnerText(text, context), text, text);
    const bridge = protectEndings(text);
    assert.equal(bridge.protectedText, text.normalize("NFKC"), text);
    assert.notDeepEqual(bridge.unmatchedNames, [], `Private Chat asks about a capitalized unknown name inside a sentence: ${text}`);
  }
  // One capitalized word that starts a sentence is sent as written, whether it is an ending form or a nickname.
  for (const text of ["Марии нужно помочь.", "Łukasza nie było.", "Bobby did well."]) {
    const bridge = protectEndings(text);
    assert.equal(bridge.protectedText, text.normalize("NFKC"), text);
    assert.deepEqual(bridge.unmatchedNames, [], text);
  }

  const limitations = readFileSync(new URL("LIMITATIONS.md", root), "utf8");
  const start = limitations.indexOf("\n## Learner privacy");
  const privacy = limitations.slice(start, limitations.indexOf("\n## ", start + 1)).replace(/\s+/g, " ");
  assert.match(privacy, /A name written with a grammatical ending[^.]*passes through as written/u);
  for (const form of ["Марии", "Łukasza", "Annas"]) assert.ok(privacy.includes(form), `LIMITATIONS.md must give ${form} as an example`);
  assert.match(privacy, /matches no student stops the message until the educator sends it again, unless it is one word that starts a sentence/u);
});

// A follow-up such as "Make it shorter" names no student, so it needs no list. The roster still
// protects every student detail the text holds, listed or not.
test("a message that lists no student is protected by the class list alone", () => {
  assert.equal(protectCourse("Make it shorter and friendlier.", []).protectedText, "Make it shorter and friendlier.");
  assert.match(protectCourse("Now write one for Jane Doe too.", []).protectedText, /^Now write one for Student A\d+ too\.$/u);
  assert.match(protectCourse("Copy jane.doe@school.edu on it.", []).protectedText, /^Copy Student A\d+ on it\.$/u);
  assert.throws(() => protectCourse("Copy someone@else.edu on it.", []), /protected_request_identifier_unknown/u);
  assert.deepEqual(protectCourse("Ask Bobby Smith to review it.", []).unmatchedNames, ["Bobby Smith"]);
  // A list that is given is still checked entry by entry.
  assert.throws(() => protectCourse("Make it shorter.", ["Jane Doe"]), /protected_request_assertion_missing/u);
});

test("local protection replaces a rostered platform id written after a person word or bare", () => {
  const result = protectCourse("Jane Doe is user 98765 and 55123", ["Jane Doe"]);
  assert.doesNotMatch(result.protectedText, /98765|55123/u);
  assert.match(result.protectedText, /^(Student A\d+) is user \1 and Student A\d+$/u);
  assert.equal(protectCourse("Jane Doe scored 44 in module 44001", ["Jane Doe"]).protectedText.endsWith("in module 44001"), true);
});

// A student number or a numeric login names one student as surely as the platform id does.
const NUMBERED_COURSE = [
  { id: 98765, name: "Jane Doe", sortable_name: "Doe, Jane", login_id: "jdoe", email: "jane.doe@school.edu", sis_user_id: "20231234" },
  { id: 55123, name: "José García", sortable_name: "García, José", login_id: "70011222", email: "jgarcia@school.edu", sis_user_id: "20239876" },
  { id: 44001, name: "Will Grant", sortable_name: "Grant, Will", login_id: "wgrant", integration_id: "30004444" },
];

function protectNumbered(text, assertedIdentifiers) {
  return protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text, assertedIdentifiers,
    roster: canvasProtectedRoster(NUMBERED_COURSE, [], "1"), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  });
}

test("local protection replaces a rostered student number or numeric login the educator did not list", () => {
  const cases = [
    ["Jane Doe and 98765 both missed the lab.", /^(Student A\d+) and \1 both missed the lab\.$/u],
    ["Jane Doe and 20239876 both missed the lab.", /^Student A\d+ and Student A\d+ both missed the lab\.$/u],
    ["Jane Doe and 70011222 both missed the lab.", /^Student A\d+ and Student A\d+ both missed the lab\.$/u],
    ["Jane Doe's student number is 20231234.", /^(Student A\d+)'s student number is \1\.$/u],
    ["Jane Doe and student 30004444 need more time.", /^Student A\d+ and student Student A\d+ need more time\.$/u],
  ];
  for (const [text, expected] of cases) {
    const result = protectNumbered(text, ["Jane Doe"]);
    assert.match(result.protectedText, expected, text);
    assert.doesNotMatch(result.protectedText, /98765|20239876|70011222|20231234|30004444/u, text);
  }
  const garcia = protectNumbered("Jane Doe and 20239876 both missed the lab.", ["Jane Doe"]);
  const login = protectNumbered("Jane Doe and 70011222 both missed the lab.", ["Jane Doe"]);
  assert.equal(garcia.protectedText, login.protectedText, "a student number and a login of one student get one label");
  // A number written after a course word stays a course number.
  assert.equal(protectNumbered("Jane Doe is in section 20239876.", ["Jane Doe"]).protectedText.endsWith("in section 20239876."), true);
});

test("local protection refuses a number that is an identifier of two different students", () => {
  const shared = [
    { id: 98765, name: "Jane Doe", sortable_name: "Doe, Jane", sis_user_id: "55123" },
    { id: 55123, name: "José García", sortable_name: "García, José" },
  ];
  assert.throws(() => protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text: "Jane Doe and 55123 both missed the lab.", assertedIdentifiers: ["Jane Doe"],
    roster: canvasProtectedRoster(shared, [], "1"), rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  }), /protected_request_identifier_ambiguous/);
});

test("local protection does not turn common words that match a lone name part into labels", () => {
  const ordinary = protectCourse("Jane Doe will get a grant for this", ["Jane Doe"]);
  assert.match(ordinary.protectedText, /^Student A\d+ will get a grant for this$/u);
  assert.deepEqual(ordinary.unmatchedNames, []);
  const fullName = protectCourse("Will Grant needs help, and so does Jane Doe.", ["Will Grant", "Jane Doe"]).protectedText;
  assert.doesNotMatch(fullName, /Will|Grant/u);
  const surname = protectCourse("Ask Grant about Jane Doe.", ["Jane Doe"]).protectedText;
  assert.doesNotMatch(surname, /Grant/u);
});

test("local protection takes the family name before a suffix such as Jr. and leaves the suffix as written", () => {
  const suffixed = sourceProtectedRoster([{ id: 7, name: "Marisol Okonkwo Jr." }, { id: 8, name: "Henry Ford II" }]);
  const protectSuffixed = (text, assertedIdentifiers) => protectLocalRequest({
    sourceBindingId: "canvas:course-1", courseId: "1", text, assertedIdentifiers,
    roster: suffixed, rosterComplete: true, rosterFreshAt: NOW, now: NOW,
  }).protectedText;
  assert.match(protectSuffixed("Okonkwo and Ford presented.", ["Okonkwo", "Ford"]), /^Student A\d+ and Student A\d+ presented\.$/u);
  assert.match(protectSuffixed("Henry Ford II presented on World War II.", ["Henry Ford II"]), /^Student A\d+ presented on World War II\.$/u);
});

test("local protection reports name-like words it could not match instead of passing them silently", () => {
  const nickname = protectCourse("Jane Doe (goes by Janey) and Bobby Smith are failing", ["Jane Doe"]);
  assert.deepEqual(nickname.unmatchedNames, ["Janey", "Bobby Smith"]);
  const typo = protectCourse("Jane Doe and Mia Chenn", ["Jane Doe"]);
  assert.deepEqual(typo.unmatchedNames, ["Chenn"]);
  // The educator confirms the whole name, not the part after its apostrophe or hyphen.
  assert.deepEqual(protectCourse("Jane Doe, Liam O’Neil, and Ana Smith‑Lopez", ["Jane Doe"]).unmatchedNames, ["Liam O’Neil", "Ana Smith\u2010Lopez"]);
  const sentenceStart = protectCourse("Will you check Jane Doe? Grant needs one too.", ["Jane Doe"]);
  assert.deepEqual(sentenceStart.unmatchedNames, ["Will", "Grant"]);
  assert.deepEqual(protectCourse("\"Will you check Jane Doe?\"\nGrant asked.", ["Jane Doe"]).unmatchedNames, ["Will", "Grant"]);
  const plain = protectCourse("On Monday, check Jane Doe in Canvas. The Module 2 quiz is late.", ["Jane Doe"]);
  assert.deepEqual(plain.unmatchedNames, []);
});

test("the drawer opens itself for an active session, sends through an active relay, and closing it clears local raw fields", async () => {
  let listening = true;
  const status = {
    catalogDigest: "c".repeat(64),
    bindingLimit: 500,
    siteAnchors: [],
    bindings: [{
      sourceBindingId: "canvas:course-1001",
      provider: "canvas",
      origin: "https://canvas.example.edu",
      siteUrl: "https://canvas.example.edu",
      principalId: "teacher@example.edu",
      courseId: "1001",
      courseName: "Biology",
      runtimeVerified: true,
      editPolicyRevision: 0,
    }],
    privateChat: {
      schema: "morrow.private-chat.status.v1",
      sessionId: "session-12345678",
      get transportAvailable() { return listening; },
      clients: [{ id: "assistant-1", name: "Desktop assistant" }],
      messages: [],
    },
  };
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => status,
      morrow_private_chat_preview: () => ({ matched: [], unmatched: [], protectedText: "" }),
      morrow_private_chat_send: () => { listening = false; return { status: "sent", protectedText: "Review Student A1." }; },
      morrow_private_chat_close: () => ({ status: "closed" }),
    },
  });
  // Courses & access offers its own way in, and a live session also opens the drawer on its own.
  assert.notEqual(page.document.querySelector("#private-chat-open"), null);
  assert.equal(page.hidden("#private-chat-drawer"), false);
  const background = page.query("main");
  assert.equal(background.hasAttribute("inert"), true);
  assert.equal(page.document.activeElement, page.query("#private-chat-close"));
  assert.equal(page.hidden("#private-chat-send"), false);
  assert.equal(page.query("#private-chat-send").disabled, true);
  assert.equal(page.hidden("#private-chat-copy"), true);
  assert.equal(page.document.querySelector("#private-chat-extra").hasAttribute("open"), false);
  assert.equal(page.text("#private-chat-status"), "Ready. Desktop assistant is waiting for your question.");
  await page.type("#private-chat-hide-names", "Michaela Brook");
  await page.type("#private-chat-message", "Review Michaela Brook.");
  assert.equal(page.query("#private-chat-send").disabled, false);
  const backwards = {
    type: "keydown", key: "Tab", shiftKey: true, prevented: false,
    preventDefault() { this.prevented = true; }, stopPropagation() {},
  };
  page.document.dispatchEvent(backwards);
  assert.equal(backwards.prevented, true);
  assert.equal(page.document.activeElement, page.query("#private-chat-send"));
  const forwards = {
    type: "keydown", key: "Tab", shiftKey: false, prevented: false,
    preventDefault() { this.prevented = true; }, stopPropagation() {},
  };
  page.document.dispatchEvent(forwards);
  assert.equal(forwards.prevented, true);
  assert.equal(page.document.activeElement, page.query("#private-chat-close"));
  await page.click("#private-chat-send");
  assert.equal(page.messages("morrow_private_chat_send").length, 1);
  assert.deepEqual(page.messages("morrow_private_chat_send")[0], {
    type: "morrow_private_chat_send",
    sourceBindingId: "canvas:course-1001",
    text: "Review Michaela Brook.",
    assertedIdentifiers: ["Michaela Brook"],
  });
  assert.equal(page.query("#private-chat-message").value, "");
  assert.match(page.text("#private-chat-status"), /^Sent to Desktop assistant\./u);
  assert.match(page.text("#private-chat-history"), /Review Student A1\./u);
  await page.click("#private-chat-close");
  assert.equal(page.hidden("#private-chat-drawer"), true);
  assert.equal(background.hasAttribute("inert"), false);
  assert.equal(page.query("#private-chat-hide-names").value, "");
  assert.equal(page.query("#private-chat-message").value, "");
  assert.equal(page.text("#private-chat-history"), "No question yet.");
  assert.equal(page.messages("morrow_private_chat_close").length, 1);
});

test("the service worker exposes only the authenticated Private chat relay and protects before Bridge result", () => {
  const worker = readFileSync(new URL("connector/extension/src/service-worker.js", root), "utf8");
  assert.match(worker, /message\.kind === "private_chat_exchange"\) await handlePrivateChatExchange\(message\)/u);
  assert.match(worker, /const protectedRequest = protectLocalRequest\([\s\S]*const protectedText = protectedRequest\.protectedText[\s\S]*sendResult\(command, true, \{[\s\S]*protectedText/u);
  assert.match(worker, /message\?\.type === "morrow_private_chat_send" \? \(\) => submitPrivateChatMessage/u);
  assert.match(worker, /privateChatClosed[\s\S]*status: "closed"/u);
  assert.doesNotMatch(worker, /chrome\.storage\.local\.(?:set|remove)\([^\n]*privateChat/u);
});

test("the service worker clears only the exact cancelled Private Chat request", () => {
  const worker = readFileSync(new URL("connector/extension/src/service-worker.js", root), "utf8");
  const start = worker.indexOf("function handleBridgeCancellation(message)");
  const end = worker.indexOf("\nasync function privateChatRoster", start);
  assert.ok(start >= 0 && end > start);
  const pending = {
    requestId: "bridge:request-1234",
    operationId: "private-chat:operation-1234",
    generation: 7,
  };
  const context = {
    state: { generation: 7, privateChat: { pending }, bridgeCommands: new Map() },
    PROTOCOL_VERSION: 1,
    cleared: 0,
    results: [],
    problem(code, message, recoverable) { return { code, message, recoverable }; },
    sendResult(command, ok, result, failure) { context.results.push({ command, ok, result, failure }); },
    clearPrivateChat() {
      context.cleared += 1;
      context.state.privateChat = null;
    },
  };
  vm.runInNewContext(`${worker.slice(start, end)}\nglobalThis.cancel = handleBridgeCancellation;`, context);
  const exact = {
    schema: "morrow.bridge.cancel.v1",
    protocolVersion: 1,
    requestId: pending.requestId,
    operationId: pending.operationId,
    generation: 7,
    cancelledAt: Date.now(),
  };
  context.cancel({ ...exact, requestId: "bridge:different-1234" });
  assert.equal(context.cleared, 0);
  assert.ok(context.state.privateChat);
  context.cancel(exact);
  assert.equal(context.cleared, 1);
  assert.equal(context.state.privateChat, null);
  assert.equal(context.results.at(-1).failure.code, "bridge_request_cancelled");

  const queuedWrite = { ...pending, operationId: "operation:queued-write-1234", kind: "invoke_write" };
  const queued = { command: queuedWrite, cancelled: false, effectPossible: false, resultSent: false };
  context.state.bridgeCommands.set(queuedWrite.requestId, queued);
  context.cancel({ ...exact, operationId: queuedWrite.operationId });
  assert.equal(queued.cancelled, true);
  assert.equal(context.results.at(-1).failure.code, "request_cancelled_before_dispatch");

  const startedWrite = { ...pending, requestId: "bridge:started-1234", operationId: "operation:started-write-1234", kind: "invoke_write" };
  const started = { command: startedWrite, cancelled: false, effectPossible: true, resultSent: false };
  context.state.bridgeCommands.set(startedWrite.requestId, started);
  context.cancel({ ...exact, requestId: startedWrite.requestId, operationId: startedWrite.operationId });
  assert.equal(started.cancelled, true);
  assert.equal(context.results.at(-1).failure.code, "write_outcome_unknown");
});

function privateChatWorker() {
  const worker = readFileSync(new URL("connector/extension/src/service-worker.js", root), "utf8");
  const start = worker.indexOf("function privateChatStatus()");
  const end = worker.indexOf("\nfunction editPermissionSummary", start);
  const disconnectStart = worker.indexOf("async function disconnectCourse(");
  const disconnectEnd = worker.indexOf("\nfunction bridgePolicySet(", disconnectStart);
  assert.ok(start >= 0 && end > start);
  assert.ok(disconnectStart >= 0 && disconnectEnd > disconnectStart);
  const sent = [];
  const sessionStore = {};
  const stored = {
    bindings: [
      { sourceBindingId: "canvas:course-1", provider: "canvas", origin: "https://canvas.example.edu", courseId: "1" },
      { sourceBindingId: "canvas:course-2", provider: "canvas", origin: "https://canvas.example.edu", courseId: "2" },
    ],
    editPolicies: {},
    editPolicyRevisions: {},
    selectedCourseKeys: ["canvas:course-1", "canvas:course-2"],
  };
  const context = {
    state: { generation: 3, privateChat: null, privateChatClosed: null, privateChatLabels: {}, privateChatPreviewRoster: null, courseDataAuthorityGeneration: 1, operations: new Map([
      ["canvas_list_users_in_course_users", { name: "canvas_list_users_in_course_users" }],
      ["canvas_list_enrollments_courses", { name: "canvas_list_enrollments_courses" }],
    ]) },
    sent,
    chrome: {
      runtime: { sendMessage: async () => undefined, openOptionsPage: async () => undefined },
      storage: {
        local: {},
        session: {
          async get(key) { return typeof key === "string" ? { [key]: sessionStore[key] } : { ...sessionStore }; },
          async set(values) { Object.assign(sessionStore, values); },
        },
      },
    },
    setTimeout, clearTimeout, Date, Promise, Error, Object, Array, Number, String, Set, Map, JSON, RegExp, Math,
    protectLocalRequest, canvasProtectedRoster, sourceProtectedRoster,
    problem(code, message, recoverable) { return { code, message, recoverable }; },
    sendResult(command, ok, result, failure) { sent.push({ command, ok, result, failure }); },
    async queueStorageMutation(fn) { return await fn(); },
    async requireCourseDataAuthority() {},
    async storage() { return stored; },
    storedPolicies(value) { return value || {}; },
    storedPolicyRevisions(value) { return value || {}; },
    selectedCourseKeys(value) { return new Set(value.selectedCourseKeys || []); },
    courseAccessKey(binding) { return binding.sourceBindingId; },
    async setCourseDataBoundFields(_area, next) { Object.assign(stored, next); },
    async publishBindings() {},
    async courseDataAuthorityCurrent() { return true; },
    async catalog() {},
    async bindingFor(id) {
      return { sourceBindingId: id, provider: "canvas", courseId: id.endsWith("-2") ? "2" : "1", runtimeVerified: true };
    },
    async executeOperation(_binding, operation) {
      return operation.name === "canvas_list_users_in_course_users"
        ? { ok: true, truncated: false, data: COURSE }
        : { ok: true, truncated: false, data: [] };
    },
  };
  vm.runInNewContext(`${worker.slice(start, end)}
${worker.slice(disconnectStart, disconnectEnd)}
globalThis.api = { handlePrivateChatExchange, submitPrivateChatMessage, previewPrivateChatMessage, rememberPrivateChatLabels, disconnectCourse, privateChatStatus, clearPrivateChat };`, context);
  let request = 0;
  const command = (args) => ({
    requestId: `bridge:request-${++request}`, operationId: `private-chat:operation-${request}`, generation: 3,
    expiresAt: Date.now() + 60_000,
    arguments: { schema: "morrow.private-chat.exchange.v1", sessionId: "session-12345678", assistantName: "Desktop assistant", ...args },
  });
  return { api: context.api, sent, command, sessionStore };
}

test("Private Chat takes each student's label from the gateway and shows the educator real names", async () => {
  const { api, sent, command } = privateChatWorker();
  await api.handlePrivateChatExchange(command({ action: "listen" }));
  const submitted = api.submitPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date. Will Grant too.", ["Jane Doe", "Will Grant"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const request = sent.at(-1);
  assert.equal(request.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(request.result)), {
    schema: "morrow.private-chat.exchange.v1", status: "labels_required", sessionId: "session-12345678",
    sourceBindingId: "canvas:course-1", courseId: "1", learnerIds: ["44001", "98765"],
  });
  await api.handlePrivateChatExchange(command({
    action: "labels", sourceBindingId: "canvas:course-1", courseId: "1",
    labelsById: { 98765: "Student A1", 44001: "Student A3" },
  }));
  assert.deepEqual(JSON.parse(JSON.stringify(await submitted)), { status: "sent", protectedText: "Extend Student A1's due date. Student A3 too." });
  const message = sent.at(-1).result;
  assert.equal(message.status, "message");
  assert.equal(message.protectedText, "Extend Student A1's due date. Student A3 too.");
  // Only ids reach the gateway, to ask for labels; no name leaves the Bridge.
  assert.doesNotMatch(JSON.stringify(sent), /Jane|Doe|Will|Grant|jdoe|school\.edu/u);

  const status = JSON.parse(JSON.stringify(api.privateChatStatus()));
  assert.deepEqual(status.messages.map((entry) => entry.text), ["Extend Student A1's due date. Student A3 too."]);
  assert.deepEqual(status.messages[0].parts, [
    { text: "Extend " }, { name: "Jane Doe", label: "Student A1" }, { text: "'s due date. " },
    { name: "Will Grant", label: "Student A3" }, { text: " too." },
  ]);
  // The Copy question fallback masks the same draft to the same text.
  const preview = await api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date. Will Grant too.", ["Jane Doe", "Will Grant"]);
  assert.equal(preview.protectedText, "Extend Student A1's due date. Student A3 too.");
  api.clearPrivateChat({ answerPending: true });
  assert.equal(api.privateChatStatus().messages.length, 0);
  // The vault labels Morrow published stay known, so a later cold Copy still names Student A1.
  const cold = await api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date.", ["Jane Doe"], true);
  assert.equal(cold.protectedText, "Extend Student A1's due date.");
});

test("copy uses the vault label Morrow published, not a local label", async () => {
  const { api } = privateChatWorker();
  api.rememberPrivateChatLabels("canvas:course-1", { 98765: "Student A3" });
  const preview = await api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date.", ["Jane Doe"], true);
  assert.equal(preview.protectedText, "Extend Student A3's due date.");
  assert.deepEqual(JSON.parse(JSON.stringify(preview.matched)), [{ name: "Jane Doe", label: "Student A3" }]);
});

test("copy refuses a named student until Morrow has published that course label", async () => {
  const { api } = privateChatWorker();
  await assert.rejects(
    api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date.", ["Jane Doe"], true),
    /private_chat_labels_unavailable/u,
  );
  const plain = await api.previewPrivateChatMessage("canvas:course-1", "Make it shorter and friendlier.", [], true);
  assert.equal(plain.protectedText, "Make it shorter and friendlier.");
});

test("disconnecting a course forgets its Private Chat labels", async () => {
  const { api, sessionStore } = privateChatWorker();
  api.rememberPrivateChatLabels("canvas:course-1", { 98765: "Student A3" });
  api.rememberPrivateChatLabels("canvas:course-2", { 98765: "Student A7" });
  const before = await api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date.", ["Jane Doe"], true);
  assert.equal(before.protectedText, "Extend Student A3's due date.");
  await api.disconnectCourse("canvas:course-1");
  await assert.rejects(
    api.previewPrivateChatMessage("canvas:course-1", "Extend Jane Doe's due date.", ["Jane Doe"], true),
    /private_chat_labels_unavailable/u,
  );
  assert.equal(sessionStore.privateChatLabels["canvas:course-1"], undefined);
  const otherCourse = await api.previewPrivateChatMessage("canvas:course-2", "Extend Jane Doe's due date.", ["Jane Doe"], true);
  assert.equal(otherCourse.protectedText, "Extend Student A7's due date.");
});

test("Private Chat sends a follow-up that names no student with no list", async () => {
  const { api, sent, command } = privateChatWorker();
  await api.handlePrivateChatExchange(command({ action: "listen" }));
  assert.deepEqual(JSON.parse(JSON.stringify(await api.submitPrivateChatMessage("canvas:course-1", "Make it shorter and friendlier.", []))), { status: "sent", protectedText: "Make it shorter and friendlier." });
  const message = sent.at(-1);
  assert.equal(message.ok, true);
  assert.equal(message.result.status, "message");
  assert.equal(message.result.protectedText, "Make it shorter and friendlier.");
});

test("Private Chat asks the educator to confirm name-like words it could not match before sending", async () => {
  const { api, sent, command } = privateChatWorker();
  await api.handlePrivateChatExchange(command({ action: "listen" }));
  const before = sent.length;
  const review = await api.submitPrivateChatMessage("canvas:course-1", "Compare Mia Chen with Bobby Smith.", ["Mia Chen"]);
  assert.deepEqual(JSON.parse(JSON.stringify(review)), { status: "review", names: ["Bobby Smith"] });
  assert.equal(sent.length, before);
  const submitted = api.submitPrivateChatMessage("canvas:course-1", "Compare Mia Chen with Bobby Smith.", ["Mia Chen"], ["Bobby Smith"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([...sent.at(-1).result.learnerIds], ["44002"]);
  await assert.rejects(api.handlePrivateChatExchange(command({
    action: "labels", sourceBindingId: "canvas:course-1", courseId: "1", labelsById: { 44001: "Student A3" },
  })).then(() => submitted), /private_chat_labels_invalid/u);
});

test("the drawer shows the educator real names, previews a match, and asks before sending an unmatched name", async () => {
  const status = {
    catalogDigest: "c".repeat(64), bindingLimit: 500, siteAnchors: [],
    bindings: [{
      sourceBindingId: "canvas:course-1", provider: "canvas", origin: "https://canvas.example.edu",
      siteUrl: "https://canvas.example.edu", principalId: "teacher@example.edu", courseId: "1",
      courseName: "Biology", runtimeVerified: true, editPolicyRevision: 0,
    }],
    privateChat: {
      schema: "morrow.private-chat.status.v1", sessionId: "session-12345678", transportAvailable: true,
      clients: [{ id: "assistant-1", name: "Desktop assistant" }],
      sourceBindingId: "canvas:course-1", courseId: "1",
      messages: [
        { role: "user", text: "Extend Student A1's due date.", parts: [{ text: "Extend " }, { name: "Jane <Doe>", label: "Student A1" }, { text: "'s due date." }] },
      ],
    },
  };
  let sends = 0;
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => status,
      morrow_private_chat_preview: () => ({ matched: [{ name: "Mia Chen", label: "Student A2" }], unmatched: ["Bobby Smith"], protectedText: "" }),
      morrow_private_chat_send: () => {
        if (++sends === 1) return { status: "review", names: ["Bobby Smith"] };
        status.privateChat.transportAvailable = false;
        return { status: "sent", protectedText: "Compare Student A1 with Student A2." };
      },
      morrow_private_chat_close: () => ({ status: "closed" }),
    },
  });
  assert.notEqual(page.document.querySelector("#private-chat-open"), null);
  assert.equal(page.hidden("#private-chat-drawer"), false);
  const history = page.query("#private-chat-history").innerHTML;
  assert.match(history, /Jane &lt;Doe&gt;/u);
  assert.match(history, /title="The assistant sees Student A1"/u);
  assert.doesNotMatch(page.text("#private-chat-history"), /Student A1/u);
  await page.type("#private-chat-message", "Compare Mia Chen with Bobby Smith.");
  await new Promise((resolve) => { setTimeout(resolve, 450); });
  const chips = page.text("#private-chat-matches");
  assert.match(chips, /Mia Chen/u);
  assert.match(chips, /Student A2/u);
  assert.match(chips, /Bobby Smith/u);
  assert.match(chips, /Not a student/u);
  await page.click("#private-chat-send");
  assert.equal(page.text("#private-chat-status"), "Not sent yet. Choose Not a student or Is a student for each highlighted word.");
  assert.equal(page.query("#private-chat-message").value, "Compare Mia Chen with Bobby Smith.");
  assert.equal(page.messages("morrow_private_chat_send")[0].confirmedNames, undefined);
  await page.click("[data-say-not-student]");
  await page.click("#private-chat-send");
  assert.deepEqual(page.messages("morrow_private_chat_send")[1].confirmedNames, ["Bobby Smith"]);
  assert.equal(page.query("#private-chat-message").value, "");
  assert.equal(page.text("#private-chat-status"), "Sent to Desktop assistant. Answer the question in your assistant chat.");
});

test("the drawer offers Copy question when no assistant is waiting, and shows the masked question", async () => {
  const binding = { sourceBindingId: "canvas:course-1001", provider: "canvas", origin: "https://canvas.example.edu", courseId: "1001", courseName: "Biology", runtimeVerified: true, editPolicyRevision: 0 };
  const privateChat = { schema: "morrow.private-chat.status.v1", transportAvailable: false, waitingForMessage: false, clients: [], messages: [], code: "private_chat_start_required" };
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [binding], catalogDigest: "c".repeat(64), siteAnchors: [], bindingLimit: 500, privateChat }),
      morrow_private_chat_preview: () => ({ matched: [], unmatched: [], protectedText: "Review Student A1's missing work." }),
    },
  });
  assert.equal(page.hidden("#private-chat-drawer"), true);
  await page.click("#private-chat-open");
  assert.equal(page.hidden("#private-chat-drawer"), false);
  assert.equal(page.hidden("#private-chat-send"), true);
  assert.equal(page.hidden("#private-chat-copy"), false);
  await page.type("#private-chat-message", "Review Michaela Brook's missing work.");
  await page.click("#private-chat-copy");
  assert.deepEqual(page.messages("morrow_private_chat_preview").at(-1), {
    type: "morrow_private_chat_preview",
    sourceBindingId: "canvas:course-1001",
    text: "Review Michaela Brook's missing work.",
    assertedIdentifiers: [],
    labelsRequired: true,
  });
  assert.equal(page.messages("morrow_private_chat_send").length, 0);
  // The test browser has no clipboard, so the drawer points at the question it shows.
  assert.equal(page.text("#private-chat-status"), "Select and copy the question below.");
  assert.match(page.text("#private-chat-history"), /Review Student A1's missing work\./u);
});

test("the drawer refuses a cold Copy that names a student until Morrow published the course labels", async () => {
  const binding = { sourceBindingId: "canvas:course-1001", provider: "canvas", origin: "https://canvas.example.edu", courseId: "1001", courseName: "Biology", runtimeVerified: true, editPolicyRevision: 0 };
  const privateChat = { schema: "morrow.private-chat.status.v1", transportAvailable: false, waitingForMessage: false, clients: [], messages: [], code: "private_chat_start_required" };
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [binding], catalogDigest: "c".repeat(64), siteAnchors: [], bindingLimit: 500, privateChat }),
      morrow_private_chat_preview: () => ({ ok: false, code: "private_chat_labels_unavailable", error: "private_chat_labels_unavailable" }),
    },
  });
  await page.click("#private-chat-open");
  await page.type("#private-chat-message", "Review Michaela Brook's missing work.");
  await page.click("#private-chat-copy");
  assert.equal(page.text("#private-chat-status"), "This question names a student. Ask your assistant to start a Private Chat, then send it from here.");
  assert.equal(page.query("#private-chat-message").value, "Review Michaela Brook's missing work.");
});

// A send that fails names what happened and the one step that helps, and keeps the message and the
// list, so the educator can send again once that step is done.
test("the drawer names why a message was not sent, and keeps it for the next try", async () => {
  const binding = { sourceBindingId: "canvas:course-1", provider: "canvas", origin: "https://canvas.example.edu", courseId: "1", courseName: "Biology", runtimeVerified: true, editPolicyRevision: 0 };
  const privateChat = {
    schema: "morrow.private-chat.status.v1", sessionId: "session-12345678", transportAvailable: true,
    clients: [{ id: "assistant-1", name: "Desktop assistant" }],
  };
  let answer = null;
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [binding], catalogDigest: "c".repeat(64), siteAnchors: [], bindingLimit: 500, privateChat }),
      morrow_private_chat_send: () => answer(),
      morrow_private_chat_close: () => ({ status: "closed" }),
    },
  });
  assert.equal(page.hidden("#private-chat-drawer"), false);
  await page.type("#private-chat-hide-names", "Maria");
  await page.type("#private-chat-message", "How is Maria doing?");
  for (const code of ["private_chat_course_unavailable", "private_chat_roster_incomplete", "protected_request_identifier_unknown",
    "protected_request_identifier_ambiguous", "protected_request_assertion_missing", "protected_request_existing_label_refused",
    "private_chat_exchange_changed", "private_chat_scope_change_refused", "private_chat_message_invalid", "private_chat_send_failed"]) {
    assert.ok(PROBLEM_CODES.includes(code), `${code} has no copy of its own`);
    answer = () => ({ ok: false, code, error: code });
    await page.click("#private-chat-send");
    assert.equal(page.text("#private-chat-status"), problemText(code), code);
    assert.equal(page.text("#announcement"), problemText(code), code);
    assert.equal(page.query("#private-chat-message").value, "How is Maria doing?", code);
    assert.equal(page.query("#private-chat-hide-names").value, "Maria", code);
  }
  answer = () => { throw new Error("Extension context invalidated."); };
  await page.click("#private-chat-send");
  assert.equal(page.text("#private-chat-status"), problemText("bridge_extension_reloaded"));
  // The copy names a real next step for each state, and no two states share one.
  assert.match(problemText("private_chat_course_unavailable"), /open the course/i);
  assert.match(problemText("private_chat_exchange_changed"), /start Private Chat again/);
});

// The student list is for the students a message names. A message that names none sends with an
// empty list; the drawer asks only for a course and a message.
test("the drawer sends a message that lists no student, and still asks for a course and a message", async () => {
  const binding = { sourceBindingId: "canvas:course-1", provider: "canvas", origin: "https://canvas.example.edu", courseId: "1", courseName: "Biology", runtimeVerified: true, editPolicyRevision: 0 };
  const privateChat = {
    schema: "morrow.private-chat.status.v1", sessionId: "session-12345678", transportAvailable: true,
    clients: [{ id: "assistant-1", name: "Desktop assistant" }],
  };
  const page = await loadExtensionPage("settings/settings.html", {
    handlers: {
      morrow_edit_policy_status: () => ({ bindings: [binding], catalogDigest: "c".repeat(64), siteAnchors: [], bindingLimit: 500, privateChat }),
      morrow_private_chat_send: () => ({ status: "sent" }),
      morrow_private_chat_close: () => ({ status: "closed" }),
    },
  });
  assert.equal(page.hidden("#private-chat-drawer"), false);
  // Send stays disabled until the question has course and text, so an empty click sends nothing.
  assert.equal(page.query("#private-chat-send").disabled, true);
  await page.click("#private-chat-send");
  assert.equal(page.messages("morrow_private_chat_send").length, 0);
  await page.type("#private-chat-message", "Make it shorter and friendlier.");
  assert.equal(page.query("#private-chat-send").disabled, false);
  await page.click("#private-chat-send");
  assert.deepEqual(page.messages("morrow_private_chat_send"), [{
    type: "morrow_private_chat_send", sourceBindingId: "canvas:course-1", text: "Make it shorter and friendlier.", assertedIdentifiers: [],
  }]);
  assert.match(page.text('label[for="private-chat-hide-names"] small'), /leave this empty/u);
});

// Rich-text editors and word processors write a name as character references or
// with invisible format characters, and a student with two family names is
// addressed by either surname. Morrow Bridge replaces the same names the
// gateway replaces, so both boundaries read alike.
test("local protection replaces a name written with references, invisible characters, or as a compound family name", () => {
  const ada = { id: 3, name: "Ada Lovelace" };
  const jose = { id: 9, name: "José García López", sortable_name: "García López, José" };
  const combined = roster([jose, ada]);

  // Invisible format characters a word processor leaves in pasted text. The
  // gateway decodes character references; the drawer text is typed, not HTML.
  assert.equal(protect("Ada Love\u00adlace presented.", [], { roster: combined }), "Student A1 presented.");
  assert.equal(protect("Ada Love\u200blace presented.", [], { roster: combined }), "Student A1 presented.");

  // Either surname alone, and both surnames without the given name, name the student.
  assert.equal(protect("García submitted late.", [], { roster: combined }), "Student A2 submitted late.");
  assert.equal(protect("López submitted late.", [], { roster: combined }), "Student A2 submitted late.");
  assert.equal(protect("García López submitted late.", [], { roster: combined }), "Student A2 submitted late.");
  // A name joined by an underscore or a hyphen, as a page address or a file name is.
  assert.equal(protect("ada-lovelace-reflection", [], { roster: combined }), "Student A1-reflection");
  assert.equal(protect("Lovelace_Ada_feedback.docx", [], { roster: combined }), "Student A1_feedback.docx");
  // The educator can list a bare surname.
  assert.equal(protect("Please remind García to submit.", ["García"], { roster: combined }), "Please remind Student A2 to submit.");
});
