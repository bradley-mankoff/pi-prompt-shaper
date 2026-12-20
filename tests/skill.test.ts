/**
 * The seam the Bead names for the package's shape: the pi manifest in package.json, which pi reads
 * to find what the package carries, and the skill's own frontmatter, which pi and Claude Code read
 * to name it. Both are read as their readers read them, from the files, never from the code that
 * writes them.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import pkg from "../package.json" with { type: "json" };

const root = join(import.meta.dirname, "..");

/** The skill's frontmatter, the block between its two `---` lines, or empty when it has none. */
function skillFrontmatter(): string {
	const text = readFileSync(join(root, "shape-prompt", "SKILL.md"), "utf8");

	return /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(text)?.[1] ?? "";
}

test("the pi package declares the shape-prompt skill and no extension", () => {
	assert.deepEqual(pkg.pi.skills, ["./shape-prompt"]);
	assert.equal("extensions" in pkg.pi, false);
});

test("the shape-prompt skill is named shape-prompt", () => {
	const name = /^name:[ \t]*(\S+)[ \t]*$/mu.exec(skillFrontmatter())?.[1];

	assert.equal(name, "shape-prompt");
});
