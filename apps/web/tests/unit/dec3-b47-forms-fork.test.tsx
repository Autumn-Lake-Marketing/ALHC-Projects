import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ConfirmProvider } from "@/components/confirm";
import { FlowFork, forkTracks } from "@/components/forms/flow-fork";
import { FormEditor } from "@/components/forms/form-editor";
import { ToastProvider } from "@/components/toast";
import { FORK_COLUMN_MIN_REM, FORK_STACK_BELOW_REM } from "@alhc/core/form-fork";
import type { FormDef, FormQuestion } from "@alhc/core/forms";

// Batch 47 (Dec 3, note 13): branches split side by side like a flowchart fork.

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

// Avi's screenshot: plain branches.
const plain: FormQuestion[] = [
  { id: "requester_name", type: "short_text", role: "name", label: "Your name", required: true },
  need,
  { id: "yay", type: "short_text", label: "Yay", show_if: { question_id: "need", option_ids: ["banana"] } },
  { id: "wow", type: "short_text", label: "Wow", show_if: { question_id: "need", option_ids: ["shlamana"] } },
  { id: "end", type: "date", label: "When?" },
];

const withPaths: FormQuestion[] = [
  { id: "requester_name", type: "short_text", role: "name", label: "Your name", required: true },
  {
    ...need,
    paths: [
      { id: "p-b", option_ids: ["banana"] },
      { id: "p-s", name: "Shlam", option_ids: ["shlamana"] },
      { id: "p-o", otherwise: true },
    ],
  },
  { id: "a", type: "short_text", label: "A question", show_if: { question_id: "need", option_ids: ["banana"], path_id: "p-b" } },
  { id: "s", type: "short_text", label: "S question", show_if: { question_id: "need", option_ids: ["shlamana"], path_id: "p-s" } },
  { id: "end", type: "date", label: "When?" },
];

function form(questions: FormQuestion[]): FormDef {
  return {
    id: "f1",
    projectId: "p1",
    title: "Requests",
    description: null,
    questions,
    destinationSectionId: null,
    acceptingResponses: true,
    sendConfirmation: false,
    confirmationMessage: null,
    updatedAt: "2026-12-03T10:00:00+00:00",
  };
}

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

const render = (def: FormDef, canEdit = true) =>
  renderToStaticMarkup(
    <AppRouterContext.Provider value={router as never}>
      <ConfirmProvider>
        <ToastProvider>
          <FormEditor form={def} sections={[]} fields={[]} origin="https://app.example" batch4 real1 canEdit={canEdit} closeHref="/projects/p1/forms" />
        </ToastProvider>
      </ConfirmProvider>
    </AppRouterContext.Provider>,
  );

// The preview is the first section of the editor's markup; the Questions tab follows it.
const previewOf = (html: string) => html.slice(html.indexOf('aria-label="Preview"'), html.indexOf('aria-label="Edit the form"') >= 0 ? html.indexOf('aria-label="Edit the form"') : undefined);

test("the preview splits plain branches into a fork: node, one column per answer, then where they meet", () => {
  const preview = previewOf(render(form(plain)));
  const at = (s: string) => {
    const i = preview.indexOf(s);
    assert.ok(i >= 0, `missing ${s}`);
    return i;
  };
  assert.ok(at('data-preview-question="need"') < at('data-fork-node=""'), "the fork hangs under its question");
  assert.match(preview, /data-fork-node=""[\s\S]*?Splits on “What do you need\?”/);
  const columns = [...preview.matchAll(/data-fork-column="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(columns, ["need:banana", "need:shlamana"]);
  assert.ok(at('data-fork-column="need:banana"') < at('data-preview-question="yay"'));
  assert.ok(at('data-preview-question="yay"') < at('data-fork-column="need:shlamana"'), "Yay in banana's column");
  assert.ok(at('data-fork-column="need:shlamana"') < at('data-preview-question="wow"'), "Wow in Shlamana's column");
  assert.match(preview, />banana<\/h4><span[^>]*>answer is banana</, "each column starts with its condition");
  assert.match(preview, />Shlamana<\/h4><span[^>]*>answer is Shlamana</);
  assert.ok(at('data-preview-question="wow"') < at("data-paths-meet"), "the columns meet after the last one");
  assert.ok(at("data-paths-meet") < at('data-preview-question="end"'), "…before the next main question");
  assert.match(preview, /Paths meet here/);
  assert.match(preview, /“Kamana” shows none of these\./);
  // The column states the condition, so the cards don't repeat "Shown if".
  assert.ok(!/Shown if/.test(preview));
  // Side by side above the stack width (a container query), stacked on a branch line below it.
  assert.match(preview, /@container\/fork/);
  assert.match(preview, /role="group" aria-label="Branches of “What do you need\?”"/);
  assert.match(preview, /@min-\[36rem\]\/fork:grid-cols-\[var\(--fork-tracks\)\]/);
  assert.match(preview, /--fork-tracks:minmax\(15rem,1fr\) minmax\(15rem,1fr\) auto/);
  assert.match(preview, /border-l-2 border-zinc-300/, "the stacked fallback keeps the branch line");
  // A form with a fork gets a wider preview.
  assert.match(preview, /mx-auto w-full max-w-3xl/);
});

test("path questions sit in their path's column; the Questions tab draws its path blocks as fork columns", () => {
  const html = render(form(withPaths));
  const preview = previewOf(html);
  assert.deepEqual(
    [...preview.matchAll(/data-preview-path="([^"]+)"/g)].map((m) => m[1]),
    ["p-b", "p-s", "p-o"],
  );
  assert.match(preview, /data-preview-path="p-s"[\s\S]*?>Shlam<\/h4>[\s\S]*?data-preview-question="s"/);
  assert.match(preview, /data-preview-path="p-o"[\s\S]*?No questions on this path\./);
  assert.match(preview, /role="group" aria-label="Paths of “What do you need\?”"[^>]*tabindex="0"/, "3 columns may scroll: the strip takes focus");
  // Questions tab: same blocks, menus, add rows and drop rows as before, now inside fork columns.
  const editing = html.slice(html.indexOf('aria-label="Edit the form"'));
  assert.deepEqual(
    [...editing.matchAll(/data-fork-column="([^"]+)"[^>]*>[\s\S]*?data-path="([^"]+)"/g)].map((m) => [m[1], m[2]]),
    [
      ["p-b", "p-b"],
      ["p-s", "p-s"],
      ["p-o", "p-o"],
    ],
  );
  assert.equal((editing.match(/aria-label="Path options: [^"]+"/g) ?? []).length, 3);
  assert.equal((editing.match(/aria-label="Add (the first )?question to this path"/g) ?? []).length, 3);
  assert.match(editing, /data-fork-after=""[\s\S]*?Add path/);
  assert.ok(editing.indexOf("Paths meet here") < editing.indexOf('data-question-card="end"'));
});

test("the read-only editor shows the fork in the preview with nothing to edit", () => {
  const html = render(form(withPaths), false);
  assert.match(html, /data-fork-node=""/);
  assert.match(html, /data-preview-question="a"/);
  assert.ok(!/Add question to this path/.test(html));
  assert.ok(!/Path options/.test(html));
  assert.ok(!/>Edit<\/button>/.test(html));
});

test("FlowFork: rails join first to last column; a wide column gets more room; 2 columns never take focus", () => {
  const html = renderToStaticMarkup(
    <FlowFork
      forkId="q"
      forkLabel="Splits on “Q”"
      stripLabel="Paths of “Q”"
      columns={[
        { key: "one", content: <section>One</section> },
        { key: "two", content: <section>Two</section>, wide: true },
      ]}
    />,
  );
  assert.ok(!/tabindex/.test(html));
  assert.match(html, /data-fork-column="one"[\s\S]*?left-1\/2 -right-1\.5/, "first column's rail starts at its center");
  assert.match(html, /data-fork-column="two" data-fork-wide=""[\s\S]*?-left-1\.5 right-1\/2/, "last column's rail ends at its center");
  assert.equal(forkTracks([{}, { wide: true }], false), "minmax(15rem,1fr) minmax(24rem,2fr)");
  assert.equal(forkTracks([{}, {}], true), "minmax(15rem,1fr) minmax(15rem,1fr) auto");
  assert.match(html, /data-paths-meet=""/);
  assert.ok(!/data-fork-after/.test(html));
  // The literal class names match the core's numbers.
  assert.equal(FORK_STACK_BELOW_REM, 36);
  assert.equal(FORK_COLUMN_MIN_REM, 15);
});
