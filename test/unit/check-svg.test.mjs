import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkSvg, summarize } from "../../src/check-svg.js";
import { roundSvg } from "../../src/round-svg.js";

const ICON_DIR = new URL("../../src/icons/", import.meta.url);
const icons = readdirSync(ICON_DIR)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => [f, readFileSync(new URL(f, ICON_DIR), "utf8")]);

const OPEN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`;
const icon = (...lines) => `${OPEN}\n${lines.map((l) => `  ${l}`).join("\n")}\n</svg>`;
const rules = (text) => checkSvg(text).map((i) => i.rule);
/** The markup an issue points at. */
const at = (text, issue) => text.slice(issue.start, issue.end);

describe("checkSvg", () => {
  it("finds nothing in a clean icon", () => {
    assert.deepEqual(checkSvg(icon('<circle cx="12" cy="12" r="8"/>', '<path d="M8,12h8M12,8v8"/>')), []);
  });

  it("has no errors anywhere in the set", () => {
    for (const [file, text] of icons) assert.equal(summarize(checkSvg(text)).error, 0, file);
  });

  it("finds a shape drawn twice (the old mod-fa)", () => {
    const text = icon('<path d="M4,4L20,20"/>', '<path  d="M4,4L20,20" />');
    const [issue] = checkSvg(text);
    assert.equal(issue.rule, "duplicate");
    assert.equal(issue.level, "error");
    assert.match(issue.message, /line 2/);
    assert.equal(at(text, issue), '<path  d="M4,4L20,20" />');
  });

  it("finds the root's viewBox, paint and missing attributes", () => {
    const text = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none" stroke="red" stroke-width="2" stroke-linecap="round"><circle cx="256" cy="256" r="200"/></svg>`;
    const issues = checkSvg(text);
    const viewBox = issues.find((i) => i.rule === "viewbox");
    assert.equal(viewBox.level, "error");
    assert.equal(at(text, viewBox), "0 0 512 512");
    assert.deepEqual(
      issues.filter((i) => i.rule === "root").map((i) => i.message).sort(),
      [
        '<svg> has no stroke-linejoin="round". Clean up fixes it.',
        'stroke-width="2" on <svg>; the set uses "1". Clean up fixes it.',
        'stroke="red" on <svg>; the set uses "currentColor". Clean up fixes it.',
      ],
    );
  });

  it("finds paint on shapes and parts that aren't drawn", () => {
    const text = icon("<title>x</title>", '<path d="M4,12H20" stroke="#000" style="opacity:.5"/>');
    const issues = checkSvg(text);
    assert.deepEqual(issues.map((i) => i.rule), ["extra", "paint", "paint"]);
    assert.deepEqual(issues.slice(1).map((i) => at(text, i)), ['stroke="#000"', 'style="opacity:.5"']);
  });

  it("keeps ids that something refers to", () => {
    assert.deepEqual(rules(icon('<defs><path id="a" d="M4,12H20"/></defs>', '<use href="#a"/>')), []);
  });

  it("finds drawing outside the canvas (error) and the keyline (warning), at the command that reaches out", () => {
    const text = icon('<path d="M12,4L12,12L23,12M12,12l0,13"/>');
    const issues = checkSvg(text);
    assert.deepEqual(
      issues.map((i) => [i.level, i.rule, at(text, i)]),
      [
        ["warning", "keyline", "L23,12"],
        ["error", "canvas", "l0,13"],
      ],
    );
    assert.match(issues[0].message, /x = 23, right of the keyline/);
    assert.match(issues[1].message, /y = 25, below the canvas/);
  });

  it("measures curves and arcs by their drawing, not their control points", () => {
    // Control points at y = 1, outside the keyline, but the curve itself only reaches y = 2.5.
    assert.deepEqual(rules(icon('<path d="M4,7C4,1 20,1 20,7"/>')), []);
    // A half circle from 4,12 to 20,12 bulges to y = 4 (inside) or y = 20 with the other sweep.
    assert.deepEqual(rules(icon('<path d="M4,12A8,8,0,0,1,20,12"/>')), []);
    assert.deepEqual(rules(icon('<path d="M4,12a8,8,0,0,0,16,0"/>')), []);
    // ... and a circle radius 9.5 around the center crosses it.
    assert.deepEqual(rules(icon('<circle cx="12" cy="12" r="10.5"/>')), ["keyline", "keyline", "keyline", "keyline"]);
  });

  it("finds straight corners just off the grid, not points placed freely or dots", () => {
    const text = icon('<polyline points="4,12 9,17.01 20,6"/>');
    const [issue, ...rest] = checkSvg(text);
    assert.equal(rest.length, 0);
    assert.equal(issue.rule, "grid");
    assert.equal(issue.message, "The corner 9, 17.01 is just off the grid; 9, 17?");
    assert.equal(at(text, issue), "9,17.01");
    assert.deepEqual(rules(icon('<path d="M4,12L9.37,17.21L20,6"/>')), [], "well off the grid: on purpose");
    assert.deepEqual(rules(icon('<path d="M4,12C6,15,8,17.01,9,17.01S20,6,20,6"/>')), [], "curve points");
    assert.deepEqual(rules(icon('<path d="M11.985,17h.03"/>')), [], "a dot");
  });

  it("finds commands that go nowhere, but not dots", () => {
    const text = icon('<path d="M4,4H12h0V12M16,16l0,0"/>');
    const issues = checkSvg(text);
    assert.deepEqual(issues.map((i) => [i.rule, at(text, i)]), [["zero", "h0"]]);
  });

  it("finds unreadable path data and empty shapes", () => {
    const text = icon('<path d="M4,4L20,20L5"/>', '<path d="M4,20H20"/>');
    const [issue] = checkSvg(text);
    assert.equal(issue.rule, "syntax");
    assert.equal(at(text, issue), "L5");
    assert.deepEqual(rules(icon('<path d=""/>')), ["empty"]);
    assert.deepEqual(rules(icon('<circle cx="12" cy="12" r="0"/>')), ["zero"]);
  });

  it("finds over-precise numbers once per shape, which Round then fixes", () => {
    const text = icon('<path d="M4.12345,4L20,20.5555"/>');
    const issues = checkSvg(text);
    assert.deepEqual(issues.map((i) => i.rule), ["precision"]);
    assert.equal(issues[0].message, "2 numbers, like 4.12345, have more than 3 decimals. Round fixes it.");
    assert.deepEqual(rules(roundSvg(text, 3).text), []);
  });

  it("skips the points of transformed shapes, and says so", () => {
    const text = icon('<g transform="rotate(45 12 12)">', '  <path d="M0,0H30"/>', "</g>");
    assert.deepEqual(rules(text), ["transform"]);
  });

  it("finds an icon that draws nothing", () => {
    assert.deepEqual(rules(icon("<title>x</title>")), ["empty", "extra"]);
    assert.deepEqual(rules("<div/>"), ["root"]);
  });
});
