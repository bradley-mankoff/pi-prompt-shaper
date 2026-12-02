import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
	extends: [cloudflare],
	env: cloudflare.env,
	ignorePatterns: [
		...cloudflare.ignorePatterns,
		".agents/**",
		".beads/**",
		".claude/**",
		".codex/**",
		".cursor/**",
		".gitnexus/**",
		"tools/oxlint/anti-slop/**",
	],
	jsPlugins: [{ name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" }],
	rules: {
		"anti-slop/no-module-mocking": "error",
		"anti-slop/no-runtime-typeof": "error",
		// Shaping is this project's domain word, not a structure word (GLOSSARY.md defines the Shaper and Shaping).
		"anti-slop/no-shape-in-symbol-names": "off",
		"anti-slop/no-unknown-parameters": "error",
		"anti-slop/require-readable-spacing": "error",
		"anti-slop/require-safety-comment-for-type-assertion": "error",
	},
	overrides: [
		{
			files: ["tests/**/*.test.ts"],
			rules: {
				// node:test's top-level test(...) returns a promise the runner itself tracks, so the documented pattern leaves it unawaited.
				"typescript/no-floating-promises": "off",
			},
		},
		{
			files: ["evals/**", "tests/fixtures/scout-pi.mjs"],
			rules: {
				// evals/lift.ts is a command-line report whose output is the console, and scout-pi.mjs stands in for the pi executable.
				"no-console": "off",
			},
		},
	],
});
