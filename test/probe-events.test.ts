import { strict as assert } from "node:assert";
import { test } from "node:test";

import { stripFrontmatter } from "@earendil-works/pi-coding-agent";

import { decodeProbeEvent, firstParagraph } from "../docker/probe-events.mjs";

test("probe decoding accepts only tagged RPC notifications", () => {
  const message = "pi-factory-live:" + JSON.stringify({ probe: "preflight", ok: true });
  assert.deepEqual(decodeProbeEvent({ type: "extension_ui_request", method: "notify", message }), {
    probe: "preflight",
    ok: true,
  });
  assert.equal(decodeProbeEvent({ probe: "preflight", ok: true }), undefined);
  assert.equal(
    decodeProbeEvent({
      type: "extension_ui_request",
      method: "notify",
      message: '{"probe":"preflight"}',
    }),
    undefined,
  );
  assert.equal(
    decodeProbeEvent({
      type: "extension_ui_request",
      method: "notify",
      message: "pi-factory-live:{",
    }),
    undefined,
  );
  assert.equal(
    decodeProbeEvent({ type: "extension_ui_request", method: "setStatus", message }),
    undefined,
  );
});

test("probe decoding accepts skill notifications", () => {
  const skill = { probe: "skill", role: "ponytail", ok: true };
  assert.deepEqual(
    decodeProbeEvent({
      type: "extension_ui_request",
      method: "notify",
      message: "pi-factory-live:" + JSON.stringify(skill),
    }),
    skill,
  );
});

test("first paragraph excludes later paragraphs and handles CRLF", () => {
  assert.equal(
    firstParagraph("  first line\r\ncontinued\r\n  \r\nsecond paragraph\r\n"),
    "first line\r\ncontinued",
  );
  assert.equal(firstParagraph("\n single paragraph \n"), "single paragraph");
  assert.equal(
    firstParagraph(
      stripFrontmatter("---\nname: example\n---\nFirst paragraph.\n\nSecond paragraph."),
    ),
    "First paragraph.",
  );
});
