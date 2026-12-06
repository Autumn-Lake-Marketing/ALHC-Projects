// Batch 47 (Dec 3, Avi's note 13): the form editor draws a question's branches side by side, like a
// flowchart fork: a fork under the question, one column per branch (its condition on top), and the columns
// meeting again at "Paths meet here" before the next question.
//
// Pure layout only: it reads the flow @alhc/core/form-paths builds (buildFlow) and never changes it, so what
// the form shows, what's saved, and what submit_form walks stay exactly as they are. Two kinds of fork:
// - a question that splits into paths (its FlowBlocks): one column per path, in path order;
// - a choice or checkbox question followed right away by questions shown by plain branches ("Show if …")
//   that ask for different answers: one column per answer set, in answer order. A single plain branch keeps
//   its "Shown if …" caption instead (one column isn't a fork).

import { branchOptions, type FormAnswers, type FormPath, type FormQuestion } from "./forms";
import { leftoverOptionIds, orList, otherwisePath, pathAnswersText, pathLabel, type FlowNode } from "./form-paths";

// Below this container width the fork stacks its columns (the branch line and its labels stay). Two
// columns of FORK_COLUMN_MIN_REM plus the gap and some room fit above it. The web app's class names use
// these numbers literally (Tailwind needs literal classes): keep them in step.
export const FORK_COLUMN_MIN_REM = 15;
export const FORK_STACK_BELOW_REM = 36;

export const PATHS_MEET_LABEL = "Paths meet here";

export type ForkItem = ForkQuestion | ForkSplit;

export type ForkQuestion = {
  kind: "question";
  node: FlowNode;
  // Show its own "Shown if …" line: it has a branch rule no column around it already states.
  caption: boolean;
};

export type ForkSplit = {
  kind: "fork";
  source: FormQuestion;
  // The source's path depth (path colors are shifted by it).
  depth: number;
  // paths: the question splits into paths; branches: plain "Show if" branches.
  mode: "paths" | "branches";
  caption: string;
  columns: ForkColumn[];
  // Answers that lead to no column ("Kamana shows none of these"); empty when every answer goes somewhere.
  unclaimed: string[];
};

export type ForkColumn = {
  key: string;
  // The path (paths mode) or null (plain branches).
  path: FormPath | null;
  // Its place among the fork's columns (paths: the path's position, which picks its color).
  position: number;
  // "Websites", "Print or Web", "Otherwise"; then "answer is Print", "any other answer: Video".
  label: string;
  answers: string;
  otherwise: boolean;
  optionIds: string[];
  // The source has an answer that leads here.
  taken: boolean;
  items: ForkItem[];
};

// The answer ids a question's current answer picked (visibleQuestionIds' rule).
export function chosenOptionIds(value: FormAnswers[string] | undefined): string[] {
  if (value === true) return ["true"];
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  return typeof value === "string" ? [value] : [];
}

export function isAnswered(value: FormAnswers[string] | undefined): boolean {
  return chosenOptionIds(value).length > 0;
}

export function forkCaption(source: FormQuestion): string {
  return `Splits on “${source.label.trim() || "the question above"}”`;
}

function canBranchFrom(question: FormQuestion): boolean {
  return question.type === "single_select" || question.type === "multi_select" || question.type === "checkbox";
}

function optionLabels(source: FormQuestion, ids: readonly string[]): string[] {
  const labels = new Map(branchOptions(source).map((o) => [o.id, o.label.trim() || "Untitled answer"] as const));
  return ids.flatMap((id) => (labels.has(id) ? [labels.get(id)!] : []));
}

// A set of answer ids in the source's answer order (unknown ids last, as given).
function inOptionOrder(source: FormQuestion, ids: readonly string[]): string[] {
  const order = new Map(branchOptions(source).map((o, i) => [o.id, i] as const));
  return [...new Set(ids)].sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER));
}

function pathColumns(node: FlowNode, answers: FormAnswers): ForkColumn[] {
  const source = node.question;
  const chosen = new Set(chosenOptionIds(answers[source.id]));
  return (node.blocks ?? []).map((block) => ({
    key: block.path.id,
    path: block.path,
    position: block.position,
    label: pathLabel(source, block.path),
    answers: pathAnswersText(source, block.path),
    otherwise: Boolean(block.path.otherwise),
    optionIds: block.optionIds,
    taken: block.optionIds.some((id) => chosen.has(id)),
    items: layoutList(block.nodes, answers, source.id),
  }));
}

// The plain branches right after `nodes[at]`: the run of following questions that depend on it (directly,
// or through another question of the run). Returns the run's columns (by answer set) and its length.
function branchRun(nodes: FlowNode[], at: number): { groups: { optionIds: string[]; nodes: FlowNode[] }[]; length: number } {
  const source = nodes[at].question;
  const groupOf = new Map<string, number>();
  const groups: { optionIds: string[]; nodes: FlowNode[] }[] = [];
  const byKey = new Map<string, number>();
  let j = at + 1;
  for (; j < nodes.length; j++) {
    const node = nodes[j];
    const rule = node.question.show_if;
    if (!rule || node.misplaced) break;
    let group: number | undefined;
    if (rule.question_id === source.id) {
      const optionIds = inOptionOrder(source, rule.option_ids);
      const key = optionIds.join("\u0000");
      group = byKey.get(key);
      if (group === undefined) {
        group = groups.length;
        byKey.set(key, group);
        groups.push({ optionIds, nodes: [] });
      }
    } else {
      group = groupOf.get(rule.question_id);
    }
    if (group === undefined) break;
    groupOf.set(node.question.id, group);
    groups[group].nodes.push(node);
  }
  return { groups, length: j - at - 1 };
}

function branchColumns(source: FormQuestion, groups: { optionIds: string[]; nodes: FlowNode[] }[], answers: FormAnswers): ForkColumn[] {
  const chosen = new Set(chosenOptionIds(answers[source.id]));
  const order = new Map(branchOptions(source).map((o, i) => [o.id, i] as const));
  const first = (ids: string[]) => Math.min(...ids.map((id) => order.get(id) ?? Number.MAX_SAFE_INTEGER));
  return groups
    .map((group, i) => ({ group, i }))
    .sort((a, b) => first(a.group.optionIds) - first(b.group.optionIds) || a.i - b.i)
    .map(({ group }, position) => {
      const labels = optionLabels(source, group.optionIds);
      const label = orList(labels) || "No answer";
      return {
        key: `${source.id}:${group.optionIds.join("+") || position}`,
        path: null,
        position,
        label,
        answers: source.type === "checkbox" ? "box is checked" : labels.length ? `answer is ${label}` : "no answers left",
        otherwise: false,
        optionIds: group.optionIds,
        taken: group.optionIds.some((id) => chosen.has(id)),
        items: layoutList(group.nodes, answers, source.id),
      };
    });
}

function unclaimedLabels(source: FormQuestion, columns: ForkColumn[], mode: ForkSplit["mode"]): string[] {
  if (mode === "paths") return otherwisePath(source) ? [] : optionLabels(source, leftoverOptionIds(source));
  const claimed = new Set(columns.flatMap((c) => c.optionIds));
  return optionLabels(
    source,
    branchOptions(source)
      .map((o) => o.id)
      .filter((id) => !claimed.has(id)),
  );
}

// One list of the flow (the main flow, or one column) as questions and forks. `coveredBy` = the question
// whose fork the list is a column of (its questions' rules on it are the column's condition: no caption).
function layoutList(nodes: FlowNode[], answers: FormAnswers, coveredBy: string | null): ForkItem[] {
  const items: ForkItem[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const rule = node.question.show_if;
    items.push({ kind: "question", node, caption: Boolean(rule) && (rule!.question_id !== coveredBy || Boolean(node.misplaced)) });
    if (node.blocks?.length) {
      const columns = pathColumns(node, answers);
      items.push({
        kind: "fork",
        source: node.question,
        depth: node.depth,
        mode: "paths",
        caption: forkCaption(node.question),
        columns,
        unclaimed: unclaimedLabels(node.question, columns, "paths"),
      });
      continue;
    }
    if (!canBranchFrom(node.question)) continue;
    const run = branchRun(nodes, i);
    if (run.groups.length < 2) continue;
    const columns = branchColumns(node.question, run.groups, answers);
    items.push({
      kind: "fork",
      source: node.question,
      depth: node.depth,
      mode: "branches",
      caption: forkCaption(node.question),
      columns,
      unclaimed: unclaimedLabels(node.question, columns, "branches"),
    });
    i += run.length;
  }
  return items;
}

// The whole flow (buildFlow(questions).nodes) as the fork layout, with which columns the answers so far take.
export function forkLayout(nodes: FlowNode[], answers: FormAnswers = {}): ForkItem[] {
  return layoutList(nodes, answers, null);
}

// Whether the layout has any fork (the preview widens for them).
export function hasFork(items: ForkItem[]): boolean {
  return items.some((item) => item.kind === "fork");
}

// Review fix (batch 47 screenshots): the most columns a top-level fork has, so the preview can widen enough
// for three side by side (more scroll sideways). 0 without a fork.
export function widestFork(items: ForkItem[]): number {
  return items.reduce((most, item) => (item.kind === "fork" ? Math.max(most, item.columns.length) : most), 0);
}

// How wide the preview card may be: a form column without forks, wider with a fork, wider still when a fork
// has three or more columns (3 × FORK_COLUMN_MIN_REM + two gaps + the card's padding ≈ 49.5rem: max-w-5xl).
export function previewWidth(items: ForkItem[]): "form" | "fork" | "wide-fork" {
  const widest = widestFork(items);
  return widest >= 3 ? "wide-fork" : widest > 0 ? "fork" : "form";
}
