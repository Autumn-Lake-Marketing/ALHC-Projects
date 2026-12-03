import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFlow } from "@alhc/core/form-paths";
import { chosenOptionIds, forkCaption, forkLayout, hasFork, type ForkItem, type ForkSplit } from "@alhc/core/form-fork";
import type { FormQuestion } from "@alhc/core/forms";

// Batch 47 (note 13): the form editor's fork layout, read from the unchanged flow.

const need: FormQuestion = {
  id: "need",
  type: "single_select",
  label: "What do you need?",
  required: true,
  options: [
    { id: "banana", label: "banana" },
    { id: "shlamana", label: "Shlamana" },
    { id: "kamana", label: "Kamana" },
  ],
};

// The screenshot's form: plain branches (no paths) on banana and Shlamana, then a main question.
const plain: FormQuestion[] = [
  { id: "requester_name", type: "short_text", role: "name", label: "Your name", required: true },
  need,
  { id: "yay", type: "short_text", label: "Yay", show_if: { question_id: "need", option_ids: ["banana"] } },
  { id: "wow", type: "short_text", label: "Wow", show_if: { question_id: "need", option_ids: ["shlamana"] } },
  { id: "wow2", type: "short_text", label: "Wow again", show_if: { question_id: "wow", option_ids: [] } },
  { id: "end", type: "date", label: "When?" },
];

const paths: FormQuestion[] = [
  {
    ...need,
    paths: [
      { id: "p-b", option_ids: ["banana"] },
      { id: "p-s", name: "Shlam", option_ids: ["shlamana"] },
      { id: "p-o", otherwise: true },
    ],
  },
  { id: "a", type: "short_text", label: "A", show_if: { question_id: "need", option_ids: ["banana"], path_id: "p-b" } },
  {
    id: "inner",
    type: "multi_select",
    label: "Inner",
    options: [
      { id: "x", label: "X" },
      { id: "y", label: "Y" },
    ],
    show_if: { question_id: "need", option_ids: ["shlamana"], path_id: "p-s" },
    paths: [
      { id: "q-x", option_ids: ["x"] },
      { id: "q-y", option_ids: ["y"] },
    ],
  },
  { id: "ix", type: "short_text", label: "IX", show_if: { question_id: "inner", option_ids: ["x"], path_id: "q-x" } },
  { id: "after", type: "short_text", label: "After" },
];

const ids = (items: ForkItem[]) => items.map((i) => (i.kind === "question" ? i.node.question.id : `fork:${i.source.id}`));
const fork = (items: ForkItem[], sourceId: string) => items.find((i): i is ForkSplit => i.kind === "fork" && i.source.id === sourceId)!;

describe("forkLayout: plain branches", () => {
  it("splits consecutive branches on different answers into side-by-side columns, then the main flow", () => {
    const items = forkLayout(buildFlow(plain).nodes);
    assert.deepEqual(ids(items), ["requester_name", "need", "fork:need", "end"]);
    const f = fork(items, "need");
    assert.equal(f.mode, "branches");
    assert.equal(f.caption, "Splits on “What do you need?”");
    assert.deepEqual(
      f.columns.map((c) => [c.label, c.answers, ids(c.items)]),
      [
        ["banana", "answer is banana", ["yay"]],
        ["Shlamana", "answer is Shlamana", ["wow", "wow2"]],
      ],
    );
    assert.deepEqual(f.unclaimed, ["Kamana"]);
    // Column members don't repeat the column's condition; a deeper rule keeps its caption.
    const wowColumn = f.columns[1].items;
    assert.deepEqual(
      wowColumn.map((i) => i.kind === "question" && i.caption),
      [false, true],
    );
    assert.ok(hasFork(items));
  });

  it("marks the column the answer takes (single and multiple choice)", () => {
    let f = fork(forkLayout(buildFlow(plain).nodes, { need: "shlamana" }), "need");
    assert.deepEqual(f.columns.map((c) => c.taken), [false, true]);
    f = fork(forkLayout(buildFlow(plain).nodes, { need: ["banana", "shlamana"] }), "need");
    assert.deepEqual(f.columns.map((c) => c.taken), [true, true]);
    assert.deepEqual(chosenOptionIds(true), ["true"]);
    assert.deepEqual(chosenOptionIds(null), []);
  });

  it("a single branch is no fork: it keeps its caption", () => {
    const one = plain.filter((q) => q.id !== "wow" && q.id !== "wow2");
    const items = forkLayout(buildFlow(one).nodes);
    assert.deepEqual(ids(items), ["requester_name", "need", "yay", "end"]);
    assert.equal(items[2].kind === "question" && items[2].caption, true);
    assert.equal(hasFork(items), false);
  });

  it("orders columns by answer order and groups branches on the same answers", () => {
    const qs: FormQuestion[] = [
      need,
      { id: "k", type: "short_text", label: "K", show_if: { question_id: "need", option_ids: ["kamana"] } },
      { id: "b1", type: "short_text", label: "B1", show_if: { question_id: "need", option_ids: ["banana"] } },
      { id: "b2", type: "short_text", label: "B2", show_if: { question_id: "need", option_ids: ["banana"] } },
    ];
    const f = fork(forkLayout(buildFlow(qs).nodes), "need");
    assert.deepEqual(f.columns.map((c) => [c.label, ids(c.items)]), [
      ["banana", ["b1", "b2"]],
      ["Kamana", ["k"]],
    ]);
  });
});

describe("forkLayout: paths", () => {
  it("one column per path in path order, nested splits nest their fork", () => {
    const items = forkLayout(buildFlow(paths).nodes, { need: "banana" });
    assert.deepEqual(ids(items), ["need", "fork:need", "after"]);
    const f = fork(items, "need");
    assert.equal(f.mode, "paths");
    assert.deepEqual(
      f.columns.map((c) => [c.key, c.label, c.answers, c.otherwise, c.taken]),
      [
        ["p-b", "banana", "answer is banana", false, true],
        ["p-s", "Shlam", "answer is Shlamana", false, false],
        ["p-o", "Otherwise", "any other answer: Kamana", true, false],
      ],
    );
    assert.deepEqual(f.unclaimed, [], "Otherwise holds the leftovers");
    assert.equal(f.columns[0].items[0].kind === "question" && f.columns[0].items[0].caption, false);
    const nested = f.columns[1].items;
    assert.deepEqual(ids(nested), ["inner", "fork:inner"]);
    assert.deepEqual(fork(nested, "inner").columns.map((c) => [c.key, ids(c.items)]), [
      ["q-x", ["ix"]],
      ["q-y", []],
    ]);
    assert.equal(fork(nested, "inner").depth, 1);
  });

  it("caption falls back for an unlabeled question", () => {
    assert.equal(forkCaption({ ...need, label: "  " }), "Splits on “the question above”");
  });
});
