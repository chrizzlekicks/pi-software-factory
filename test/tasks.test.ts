import { strict as assert } from "node:assert";
import { test } from "node:test";

import { planningTask } from "../src/tasks.ts";

test("planning prompt supports direct inspection without nested delegation", () => {
  const prompt = planningTask("change app");
  assert.match(
    prompt,
    /Inspect the repository directly when delegation is unavailable or not useful/,
  );
  assert.match(prompt, /When available and useful, you may delegate/);
  assert.match(prompt, /web research to researcher/);
  assert.match(prompt, /Plan this request: change app/);
});
