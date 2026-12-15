// Dec 9 rule: browser tab titles are "App – Page", with just the app name on the home page.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const layout = fs.readFileSync("src/app/layout.tsx", "utf8");

test("the root layout's title template is 'ALHC Projects – <page>' with the bare app name as default", () => {
  assert.match(layout, /default: "ALHC Projects"/);
  assert.match(layout, /template: "ALHC Projects – %s"/);
});

test("the home page shows just the app name (an absolute title, no template)", () => {
  const home = fs.readFileSync("src/app/(app)/page.tsx", "utf8");
  assert.match(home, /title: \{ absolute: "ALHC Projects" \}/);
});

test("no page title repeats the app name or uses the old '· ALHC Projects' suffix", () => {
  const walk = (d: string): string[] =>
    fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  for (const f of walk("src/app").filter((f) => /\.(tsx?)$/.test(f))) {
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /· ALHC Projects/, f);
  }
});
