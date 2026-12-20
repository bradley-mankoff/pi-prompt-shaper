/**
 * The seam: the shell commands SKILL.md tells the agent to run for start and finish. The agent
 * writes each value to a file with its file-writing tool, then pastes the command into bash, so
 * the test does the same: it writes texts holding an apostrophe, an unbalanced ), a backslash, a
 * backtick, $ and a double quote, runs the command under /bin/bash, and reads the shape file and
 * the use log back. Each value must come out byte for byte, or the shape the Boss reads and edits
 * is not his prompt.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "..");
const skillFolder = join(root, "shape-prompt");
const skill = join(skillFolder, "SKILL.md");

/** A rough prompt holding every character the shell would have expanded. */
const ROUGH = "the Boss's ) prompt at C:\\tmp\\x: run `id` for $HOME and say \"hi\"";

/** A shaped prompt holding every character the shell would have expanded. */
const SHAPED =
	"## Goal\n\nFix `src/login.ts` (the Boss's ) file) at C:\\tmp\\x for $HOME, then say \"done\".\n\n## Done when\n\nIt's fixed.";

/** The Boss's reply, holding every character the shell would have expanded. */
const REPLY = "yes, but don't ) touch C:\\tmp\\x; keep `$HOME` as \"it is\"";

/** The folders the tests made, removed once every test has run. */
const folders: Array<string> = [];

after(() => {
	for (const folder of folders) {rmSync(folder, { recursive: true, force: true });}
});

/**
 * Every herdr variable cleared from a run. The tests themselves may run inside a herdr pane, and
 * the command must never reach the Boss's real panes.
 */
const NO_HERDR = {
	HERDR_BIN_PATH: "",
	HERDR_CLIENT_SOCKET_PATH: "",
	HERDR_ENV: "",
	HERDR_PANE_ID: "",
	HERDR_SESSION: "",
	HERDR_SOCKET_PATH: "",
	HERDR_TAB_ID: "",
	HERDR_WORKSPACE_ID: "",
};

/** One use log record, as the script writes it: the fields the tests read. */
type LogRecord = {
	action?: string;
	roughPrompt?: string;
	shapedPrompt?: string;
	shapeFile?: string;
	edited?: boolean | null;
	editedText?: string;
	reply?: string;
};

/** A fresh folder under the system's temporary folder, removed at the end of the run. */
function makeFolder(): string {
	const folder = mkdtempSync(join(tmpdir(), "shape-prompt-command-"));
	folders.push(folder);

	return folder;
}

/** A file holding one value, written as the agent's file-writing tool writes it. */
function valueFile(folder: string, name: string, value: string): string {
	const path = join(folder, name);

	writeFileSync(path, value);

	return path;
}

/** The fenced bash blocks SKILL.md shows, in the order it shows them. */
function commandBlocks(): Array<string> {
	const text = readFileSync(skill, "utf8");

	return [...text.matchAll(/```bash\n([\s\S]*?)```/gu)].map((match) => match[1] ?? "");
}

/** The bash block SKILL.md shows for an action, found by the action word it runs. */
function commandFor(action: string): string {
	const block = commandBlocks().find((candidate) => candidate.includes(` ${action} \\`));

	assert.ok(block, `SKILL.md shows no ${action} command`);

	return block;
}

/** SKILL.md's start command, with the placeholders filled in for files the test wrote. */
function startCommand(roughFile: string, shapedFile: string): string {
	return commandFor("start")
		.replace("<the folder holding this SKILL.md>", skillFolder)
		.replace("<the file holding the rough prompt>", roughFile)
		.replace("<the file holding the shaped prompt>", shapedFile);
}

/** One command from SKILL.md, run under the Mac's bash as the agent runs it. */
function runCommand(command: string, dataHome: string) {
	return spawnSync("/bin/bash", ["-c", command], {
		encoding: "utf8",
		env: { ...process.env, ...NO_HERDR, XDG_DATA_HOME: dataHome },
	});
}

/** Whether a parsed JSON value is one of the use log's records: a JSON object, not a scalar or a list. */
function isLogRecord(value: unknown): value is LogRecord {
	if (Array.isArray(value)) {return false;}

	return Object(value) === value;
}

/** The use log's records, in the order the script appended them. */
function records(dataHome: string): Array<LogRecord> {
	return readFileSync(join(dataHome, "pi-prompt-shaper", "use-log.jsonl"), "utf8")
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const value: unknown = JSON.parse(line);

			assert.ok(isLogRecord(value), `not a use log record: ${line}`);

			return value;
		});
}

/** The shape file start printed on its first line. */
function shapeFileOf(stdout: string): string {
	return stdout.split("\n")[0]?.trim() ?? "";
}

test("the start command SKILL.md shows hands rough and shaped prompts with shell-expanding characters to the script byte for byte", () => {
	const folder = makeFolder();
	const roughFile = valueFile(folder, "rough.txt", ROUGH);
	const shapedFile = valueFile(folder, "shaped.txt", SHAPED);

	const result = runCommand(startCommand(roughFile, shapedFile), folder);
	const shapeFile = shapeFileOf(result.stdout);

	assert.equal(result.status, 0, result.stderr);
	assert.equal(readFileSync(shapeFile, "utf8"), SHAPED);
	const started = records(folder).find((record) => record.action === "start");
	assert.equal(started?.roughPrompt, ROUGH);
	assert.equal(started?.shapedPrompt, SHAPED);
});

test("the finish command SKILL.md shows hands a reply with shell-expanding characters to the use log byte for byte", () => {
	const folder = makeFolder();
	const roughFile = valueFile(folder, "rough.txt", ROUGH);
	const shapedFile = valueFile(folder, "shaped.txt", SHAPED);

	const started = runCommand(startCommand(roughFile, shapedFile), folder);
	const shapeFile = shapeFileOf(started.stdout);

	assert.equal(started.status, 0, started.stderr);
	assert.notEqual(shapeFile, "");

	const edited = `${SHAPED}\n\n## Constraint\n\nKeep the retry.`;
	const replyFile = valueFile(folder, "reply.txt", REPLY);

	writeFileSync(shapeFile, edited);

	const finishCommand = commandFor("finish")
		.replace("<the folder holding this SKILL.md>", skillFolder)
		.replace("<the shape file's path>", shapeFile)
		.replace("<the file holding the Boss's reply>", replyFile);

	const finished = runCommand(finishCommand, folder);

	assert.equal(finished.status, 0, finished.stderr);
	const record = records(folder).find((entry) => entry.action === "finish");
	assert.equal(record?.reply, REPLY);
	assert.equal(record?.editedText, edited);
});
