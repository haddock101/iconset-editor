import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkSvg, fixAll, summarize } from "../../src/check-svg.js";
import { parsePathData, parsePoints, scanElements } from "../../src/svg-source.js";
import { roundSvg } from "../../src/round-svg.js";

const ICON_DIR = new URL("../../src/icons/", import.meta.url);
const icons = readdirSync(ICON_DIR)
  .filter((f) => f.endsWith(".svg"))
  .map((f) => [f, readFileSync(new URL(f, ICON_DIR), "utf8")]);

const OPEN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">`;
const icon = (...lines) => `${OPEN}\n${lines.map((l) => `  ${l}`).join("\n")}\n</svg>`;
const rules = (text) => checkSvg(text).map((i) => i.rule);
/** Apply the fix of the first issue with this rule. */
const fix = (text, rule) => checkSvg(text).find((i) => i.rule === rule).fix.apply(text);

/**
 * Every point an icon draws through, per element: path end points (but not those of commands
 * that go nowhere, which fixes delete), points, and shape positions.
 */
function drawnPoints(text) {
  return scanElements(text).slice(1).map((el) => {
    const attr = (name) => parseFloat(el.attrs.find((a) => a.name === name)?.value ?? 0);
    const d = el.attrs.find((a) => a.name === "d");
    if (d) return parsePathData(d.value).filter((s) => s.upper === "M" || s.upper === "Z" || s.from.join() !== s.to.join()).map((s) => s.to);
    const points = el.attrs.find((a) => a.name === "points");
    if (points) return parsePoints(points.value).map(({ x, y }) => [x.value, y.value]);
    return [["x", "y"], ["x1", "y1"], ["x2", "y2"], ["cx", "cy"], ["width", "height"]].map(([x, y]) => [attr(x), attr(y)]);
  });
}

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
    assert.equal(issues[0].message, "2 numbers, like 4.12345, have more than 3 decimals.");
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

describe("checker fixes", () => {
  it("snaps a corner, carrying the rest of the path along as a drag does", () => {
    // 5.95 → 6: the vertical line moves across with it, the next relative move doesn't.
    const text = icon('<path d="M5.95,10v4m2.1-4v4"/>');
    assert.equal(fix(text, "grid"), icon('<path d="M6,10v4m2.05-4v4"/>'));
    // A start closed by a zero-length Z moves with the command that ends there.
    assert.equal(fix(icon('<path d="M4.01,4H12V12L4.01,4Z"/>'), "grid"), icon('<path d="M4,4H12V12L4,4Z"/>'));
    // Shapes: points, line ends, a rect's far corner (its size).
    assert.equal(fix(icon('<polyline points="4,12 9,17.01 20,6"/>'), "grid"), icon('<polyline points="4,12 9,17 20,6"/>'));
    assert.equal(fix(icon('<rect x="4" y="4" width="15.98" height="16"/>'), "grid"), icon('<rect x="4" y="4" width="16" height="16"/>'));
  });

  it("offers no snap where an H or V can't move that way", () => {
    // The V's x comes from the arc before it, which isn't a corner.
    const text = icon('<path d="M4,4A2,2,0,0,1,6.03,6V10L10,10"/>');
    const issue = checkSvg(text).find((i) => i.rule === "grid");
    assert.equal(issue.fix, undefined);
  });

  it("deletes commands that go nowhere, duplicates and unreadable tails, keeping everything else", () => {
    assert.equal(fix(icon('<path d="M4,4H12h0V12"/>'), "zero"), icon('<path d="M4,4H12V12"/>'));
    // The S after it would mirror a different handle once h0 is gone: it's written out as a C.
    const smooth = icon('<path d="M4,12C4,8,8,8,8,12h0S12,16,12,12"/>');
    assert.deepEqual(drawnPoints(fix(smooth, "zero")), drawnPoints(smooth));
    assert.equal(fix(icon('<path d="M4,4L20,20"/>', '<path d="M4,4L20,20"/>'), "duplicate"), icon('<path d="M4,4L20,20"/>'));
    assert.equal(fix(icon('<path d="M4,4L20,20L5"/>'), "syntax"), icon('<path d="M4,4L20,20"/>'));
    assert.equal(fix(icon('<circle cx="12" cy="12" r="0"/>', '<path d="M4,4L20,20"/>'), "zero"), icon('<path d="M4,4L20,20"/>'));
  });

  it("rounds over-precise numbers", () => {
    assert.equal(fix(icon('<path d="M4.12345,4L20,20.5555"/>'), "precision"), icon('<path d="M4.123,4L20,20.556"/>'));
  });

  it("leaves Clean up and Fit to the editor, and Fit out of Fix all", () => {
    const issues = checkSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" stroke="red"><path d="M8,8H40"/></svg>`);
    const fixes = issues.filter((i) => i.fix?.action).map((i) => [i.rule, i.fix.action, i.fix.auto]);
    assert.deepEqual(fixes.find(([rule]) => rule === "viewbox"), ["viewbox", "fit", false]);
    assert.ok(fixes.filter(([rule]) => rule === "root").length >= 2);
    assert.ok(fixes.filter(([rule]) => rule === "root").every(([, action, auto]) => action === "cleanUp" && auto));
  });

  it("scales or moves the whole icon to fit the keyline, when it can", () => {
    const text = icon('<path d="M1,12H23"/>', '<circle cx="12" cy="12" r="4"/>');
    const fit = checkSvg(text).find((i) => i.rule === "keyline").fix;
    assert.equal(fit.label, "Scale to 91%");
    assert.equal(fit.apply(text), icon('<path d="M2,12H22"/>', '<circle cx="12" cy="12" r="3.636"/>'));
    const off = icon('<path d="M1,12H11"/>');
    assert.equal(checkSvg(off).find((i) => i.rule === "keyline").fix.label, "Move in");
    assert.equal(fix(off, "keyline"), icon('<path d="M2,12H12"/>'));
    // Past the canvas too; and nothing offered when something in the icon can't be moved.
    assert.equal(fix(icon('<path d="M-2,12H26"/>'), "canvas"), icon('<path d="M2,12H22"/>'));
    assert.equal(checkSvg(icon('<path d="M1,12H23"/>', '<use href="#a"/>')).find((i) => i.rule === "keyline").fix, undefined);
  });

  it("Fix all on every icon: everything inside the keyline, nothing fixable left", () => {
    for (const [file, text] of icons) {
      const left = checkSvg(fixAll(text).text);
      assert.deepEqual(left.filter((i) => i.fix?.auto || i.rule === "keyline" || i.rule === "canvas"), [], file);
    }
  });

  it("Fix all but fitting on every icon: no point moves more than 0.05", () => {
    const noFit = (fix, t) => (fix.label.startsWith("Scale to") || fix.label === "Move in" ? t : fix.apply(t));
    for (const [file, text] of icons) {
      const { text: fixed } = fixAll(text, noFit);
      const [before, after] = [drawnPoints(text), drawnPoints(fixed)];
      assert.equal(after.length, before.length, file);
      before.forEach((points, e) => {
        assert.equal(after[e].length, points.length, `${file}: element ${e}`);
        points.forEach((p, i) => {
          const moved = Math.hypot(after[e][i][0] - p[0], after[e][i][1] - p[1]);
          assert.ok(moved <= 0.0501 * Math.SQRT2, `${file}: element ${e}, point ${i} moved ${moved}`);
        });
      });
    }
  });
});
