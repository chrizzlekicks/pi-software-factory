import assert from "node:assert/strict";
import { test } from "node:test";

import { registerFactoryCommands } from "../src/commands.ts";
import type { Factory } from "../src/controller.ts";

test("failed-draft flag applies only to new requests", async () => {
  let handler!: (args: string, ctx: { ui: { notify: () => void } }) => Promise<void>;
  const calls: unknown[][] = [];
  const factory = {
    state: { phase: "completed" },
    report: () => "done",
    request: async (...args: unknown[]) => {
      calls.push(args);
    },
    deliver: async () => {
      calls.push(["deliver"]);
    },
  } as unknown as Factory;
  registerFactoryCommands(
    {
      registerCommand(_name, options) {
        handler = options.handler;
      },
      on() {},
    },
    async () => factory,
    () => {},
  );
  const ctx = { ui: { notify() {} } };
  await handler("--failed-draft implement this", ctx);
  await new Promise((resolve) => setImmediate(resolve));
  await handler("deliver", ctx);
  await new Promise((resolve) => setImmediate(resolve));
  await handler("ordinary request", ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [
    ["implement this", undefined, "draft-after-repairs"],
    ["deliver"],
    ["ordinary request", undefined, "block"],
  ]);
});
