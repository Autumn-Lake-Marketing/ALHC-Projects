// Batch 47 review (screenshots): a fork with three paths gets a wider preview card (it used to be cut off).
import assert from "node:assert/strict";
import { test } from "node:test";
import { previewWidth, widestFork, type ForkItem } from "../src/form-fork";

const forkOf = (columns: number) => ({ kind: "fork", columns: Array.from({ length: columns }, (_, i) => ({ key: `c${i}` })) }) as unknown as ForkItem;
const question = { kind: "question" } as unknown as ForkItem;

test("the widest top-level fork decides the preview's width", () => {
  assert.equal(widestFork([]), 0);
  assert.equal(widestFork([question, forkOf(2), forkOf(4)]), 4);
  assert.equal(previewWidth([question]), "form");
  assert.equal(previewWidth([question, forkOf(2)]), "fork");
  assert.equal(previewWidth([forkOf(3)]), "wide-fork");
});
