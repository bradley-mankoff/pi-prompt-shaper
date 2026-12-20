/**
 * The seam the Bead's Spec names: the shape-prompt script's command line. Each test runs the script
 * as the skill's agent does, with arguments and a temporary data folder, and reads what it printed
 * and the files it left; it never imports the script's insides.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = join(import.meta.dirname, "..");
const script = join(root, "shape-prompt", "scripts", "shape-prompt.mjs");

const ROUGH = "fix the login bug";
const SHAPED = "Goal: fix the login bug.\n\nDone when: the login tests pass.";

/** The folders the tests made, removed once every test has run. */
const folders: Array<string> = [];

after(() => {
	for (const folder of folders) {rmSync(folder, { recursive: true, force: true });}
});

/**
 * Every variable the script reads to name the agent or find a herdr pane, each cleared from every
 * run. A run sees only what its own test sets, so the markers of the shell that runs the tests (a pi
 * or a Claude Code session, itself in a herdr pane) never leak into it, and no test can reach the
 * Boss's real panes. A viewer test sets its own fake herdr and pane.
 */
const QUIET_SESSION = {
	AI_AGENT: "",
	CLAUDECODE: "",
	CLAUDE_CODE_ENTRYPOINT: "",
	PI_CODING_AGENT: "",
	HERDR_BIN_PATH: "",
	HERDR_CLIENT_SOCKET_PATH: "",
	HERDR_ENV: "",
	HERDR_PANE_ID: "",
	HERDR_SESSION: "",
	HERDR_SOCKET_PATH: "",
	HERDR_TAB_ID: "",
	HERDR_WORKSPACE_ID: "",
};

type Run = { status: number | null; stdout: string; stderr: string; dataHome: string };

/** One use log record, as the script writes it: the fields the tests read, each absent where not written. */
type LogRecord = {
	action?: string;
	time?: string;
	folder?: string;
	repo?: string | null;
	branch?: string | null;
	agent?: string | null;
	roughPrompt?: string;
	shapedPrompt?: string;
	shapeFile?: string;
	edited?: boolean | null;
	editedText?: string;
	reply?: string;
};

/** A fresh folder under the system's temporary folder, removed at the end of the run. */
function makeFolder(prefix: string): string {
	const folder = mkdtempSync(join(tmpdir(), prefix));
	folders.push(folder);

	return folder;
}

/** A fresh data folder for a test's runs. */
function freshDataHome(): string {
	return makeFolder("shape-prompt-data-");
}

/** A fresh folder outside the repo, for a run that records where it ran. */
function freshFolder(): string {
	return makeFolder("shape-prompt-folder-");
}

/** The Shaper's data folder under a test's data home, holding the shape files and the use log. */
function dataFolder(dataHome: string): string {
	return join(dataHome, "pi-prompt-shaper");
}

/** The use log's path under a test's data home. */
function logPath(dataHome: string): string {
	return join(dataFolder(dataHome), "use-log.jsonl");
}

/** One script run in a fresh data folder, with the environment a skill's agent would give it. */
function run(args: Array<string>, options: { cwd?: string; env?: NodeJS.ProcessEnv; dataHome?: string } = {}): Run {
	const dataHome = options.dataHome ?? freshDataHome();

	const result = spawnSync(process.execPath, [script, ...args], {
		cwd: options.cwd ?? root,
		encoding: "utf8",
		env: { ...process.env, ...QUIET_SESSION, XDG_DATA_HOME: dataHome, ...options.env },
	});

	return { status: result.status, stdout: result.stdout, stderr: result.stderr, dataHome };
}

/** The environment a viewer test gives its run: a pane to open from, and the fake herdr's folder first on PATH. */
function viewerEnv(bin: string): NodeJS.ProcessEnv {
	return { HERDR_PANE_ID: "wTEST:p1", PATH: `${bin}:${process.env.PATH ?? ""}` };
}

/** Whether a parsed JSON value is one of the use log's records: a JSON object, not a scalar or a list. */
function isLogRecord(value: unknown): value is LogRecord {
	if (Array.isArray(value)) {return false;}

	return Object(value) === value;
}

/**
 * The shape file's path: start prints it on its first line, then a line saying whether the viewer
 * opened.
 */
function shapeFileOf(runResult: Run): string {
	return runResult.stdout.split("\n")[0]?.trim() ?? "";
}

/**
 * A quoted word for a shell script, so a path the test made reaches it as itself.
 */
function shellQuote(word: string): string {
	return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** herdr's `plugin list --json` entry for the click-open plugin, as a test lists it. */
type ClickOpenPlugin = {
	plugin_id: string;
	name: string;
	enabled: boolean;
	plugin_root: string;
	actions: Array<{ id: string; title: string; command: Array<string> }>;
	link_handlers: Array<{ id: string; title: string; pattern: string; action: string }>;
};

/** The JSON herdr prints for `plugin list --json`, holding the plugins a test lists. */
function pluginList(plugins: Array<ClickOpenPlugin>): string {
	return JSON.stringify({ id: "cli:plugin", result: { plugins } });
}

/** herdr's entry for the click-open plugin, in `plugin list --json`'s shape, rooted at a folder. */
function clickOpenPlugin(pluginRoot: string): ClickOpenPlugin {
	return {
		plugin_id: "click-open",
		name: "Click Open",
		enabled: true,
		plugin_root: pluginRoot,
		actions: [{ id: "open", title: "Open the clicked link in a split", command: ["bash", "open.sh"] }],
		link_handlers: [{ id: "file", title: "Open in micro, or render Markdown", pattern: "^file://", action: "open" }],
	};
}

/**
 * A stand-in herdr on PATH: it answers `plugin list` with the given listing and fails anything
 * else, so a test can see what the script asks herdr for. Returns the folder to put on PATH.
 */
function fakeHerdr(folder: string, listing: string): string {
	const bin = join(folder, "bin");
	const herdr = join(bin, "herdr");

	mkdirSync(bin, { recursive: true });
	writeFileSync(
		herdr,
		`#!/bin/sh\nif [ "$1" = plugin ] && [ "$2" = list ]; then\n\tcat <<'HERDR_PLUGIN_LIST_END'\n${listing}\nHERDR_PLUGIN_LIST_END\n\texit 0\nfi\nexit 1\n`,
	);
	chmodSync(herdr, 0o755);

	return bin;
}

/**
 * A stand-in for the click-open opener, in a plugin folder: it records the pane and the link herdr
 * would have handed it, then exits with the given status.
 */
function fakeOpener(pluginRoot: string, recordFile: string, status = 0): void {
	mkdirSync(pluginRoot, { recursive: true });
	writeFileSync(
		join(pluginRoot, "open.sh"),
		`#!/bin/sh\nprintf '%s\\n%s\\n' "$HERDR_PANE_ID" "$HERDR_PLUGIN_CLICKED_URL" > ${shellQuote(recordFile)}\nexit ${String(status)}\n`,
	);
}

/** What the stand-in opener was handed: the pane and the clicked link. */
function openerRecord(recordFile: string) {
	const [pane = "", url = ""] = readFileSync(recordFile, "utf8").split("\n");

	return { pane, url };
}

/** The use log's records, in the order the script appended them. */
function records(dataHome: string): Array<LogRecord> {
	const path = logPath(dataHome);

	if (!existsSync(path)) {return [];}

	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const value: unknown = JSON.parse(line);

			assert.ok(isLogRecord(value), `not a use log record: ${line}`);

			return value;
		});
}

/** What a failed viewer must leave: a run that succeeded, the shape file it printed, and one start record. */
function assertShapeAndLogWritten(runResult: Run): void {
	const shapeFile = shapeFileOf(runResult);

	assert.equal(runResult.status, 0, runResult.stderr);
	assert.equal(existsSync(shapeFile), true, `no shape file at ${shapeFile}`);
	assert.equal(records(runResult.dataHome).length, 1);
}

test("start writes the shaped prompt to a new shape file and prints its path", () => {
	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED]);
	const shapeFile = shapeFileOf(runResult);

	assert.equal(runResult.status, 0, runResult.stderr);
	assert.equal(existsSync(shapeFile), true, `no shape file at ${shapeFile}`);
	assert.equal(readFileSync(shapeFile, "utf8"), SHAPED);
	assert.equal(shapeFile.startsWith(dataFolder(runResult.dataHome)), true);
});

test("start appends one start record naming the time, folder, prompts and shape file", () => {
	const folder = freshFolder();
	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { cwd: folder });

	assert.equal(runResult.status, 0, runResult.stderr);
	const logged = records(runResult.dataHome);
	assert.equal(logged.length, 1);
	const record = logged[0] ?? {};
	assert.equal(record.action, "start");
	// The script records the folder the process ran in, which macOS resolves past /var's symlink.
	assert.equal(record.folder, realpathSync(folder));
	assert.equal(record.roughPrompt, ROUGH);
	assert.equal(record.shapedPrompt, SHAPED);
	assert.equal(record.shapeFile, shapeFileOf(runResult));
	assert.equal(record.repo, null);
	assert.equal(record.branch, null);
	const time = Date.parse(String(record.time));
	assert.equal(Number.isNaN(time), false, `not a time: ${String(record.time)}`);
	assert.equal(Math.abs(Date.now() - time) < 60_000, true);
});

test("two starts in a row write two different shape files", () => {
	const dataHome = freshDataHome();
	const first = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
	const second = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
	const firstFile = shapeFileOf(first);
	const secondFile = shapeFileOf(second);

	assert.notEqual(firstFile, secondFile);
	assert.equal(existsSync(firstFile), true);
	assert.equal(existsSync(secondFile), true);
	assert.equal(records(dataHome).length, 2);
});

test("finish on an untouched shape file records edited false and the reply word for word", () => {
	const dataHome = freshDataHome();
	const reply = "yes, go ahead - keep the retry section as it is";

	const started = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
	const shapeFile = shapeFileOf(started);
	const finished = run(["finish", "--shape-file", shapeFile, "--reply", reply], { dataHome });

	assert.equal(finished.status, 0, finished.stderr);
	const record = records(dataHome).at(-1) ?? {};
	assert.equal(record.action, "finish");
	assert.equal(record.shapeFile, shapeFile);
	assert.equal(record.edited, false);
	assert.equal(record.editedText, undefined);
	assert.equal(record.reply, reply);
});

test("finish on an edited shape file records edited true and the edited text", () => {
	const dataHome = freshDataHome();
	const edited = `${SHAPED}\n\nConstraint: keep the retry section.`;

	const started = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
	const shapeFile = shapeFileOf(started);
	writeFileSync(shapeFile, edited);
	const finished = run(["finish", "--shape-file", shapeFile, "--reply", "go"], { dataHome });

	assert.equal(finished.status, 0, finished.stderr);
	const record = records(dataHome).at(-1) ?? {};
	assert.equal(record.action, "finish");
	assert.equal(record.edited, true);
	assert.equal(record.editedText, edited);
	assert.equal(record.reply, "go");
});

test("finish still compares the shape file when an earlier log line is damaged", () => {
	const dataHome = freshDataHome();
	const started = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
	const shapeFile = shapeFileOf(started);
	const log = logPath(dataHome);
	appendFileSync(log, '{"half-written\n');
	const finished = run(["finish", "--shape-file", shapeFile, "--reply", "go"], { dataHome });

	assert.equal(finished.status, 0, finished.stderr);
	const lastLine = readFileSync(log, "utf8").split("\n").filter((line) => line !== "").at(-1) ?? "";
	const value: unknown = JSON.parse(lastLine);

	assert.ok(isLogRecord(value), `not a use log record: ${lastLine}`);
	assert.equal(value.action, "finish");
	assert.equal(value.edited, false);
});

test("start exits 0 and says so when no shape file can be written", () => {
	const dataHome = freshDataHome();
	chmodSync(dataHome, 0o555);

	try {
		const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });

		assert.equal(runResult.status, 0, runResult.stderr);
		assert.equal(runResult.stdout, "");
		assert.match(runResult.stderr, /no shape file was written/u);
	} finally {
		chmodSync(dataHome, 0o755);
	}
});

test("start writes the shape file and exits 0 when the use log's folder cannot be written", () => {
	const dataHome = freshDataHome();
	const folder = dataFolder(dataHome);

	mkdirSync(join(folder, "shapes"), { recursive: true });
	chmodSync(folder, 0o555);

	try {
		const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome });
		const shapeFile = shapeFileOf(runResult);

		assert.equal(runResult.status, 0, runResult.stderr);
		assert.equal(existsSync(shapeFile), true);
		assert.equal(readFileSync(shapeFile, "utf8"), SHAPED);
		assert.match(runResult.stderr, /use log/u);
	} finally {
		chmodSync(folder, 0o755);
	}
});

test("start records the repo's name and branch when it runs in a repo", () => {
	const parent = makeFolder("shape-prompt-repo-");
	const repo = join(parent, "sample-repo");
	const dataHome = freshDataHome();

	mkdirSync(repo);
	spawnSync("git", ["init", "-q", "-b", "main"], { cwd: repo });

	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { cwd: repo, dataHome });

	assert.equal(runResult.status, 0, runResult.stderr);
	const record = records(dataHome)[0] ?? {};
	assert.equal(record.repo, "sample-repo");
	assert.equal(record.branch, "main");
});

test("start names the agent the environment tells it is running", () => {
	const dataHome = freshDataHome();

	run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome, env: { PI_CODING_AGENT: "true" } });
	run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome, env: { CLAUDECODE: "1" } });
	run(["start", "--rough", ROUGH, "--shaped", SHAPED], { dataHome, env: { CLAUDE_CODE_ENTRYPOINT: "cli" } });
	const [piRun, claudeRun, claudeEntrypointRun] = records(dataHome);

	assert.equal(piRun?.agent, "pi");
	assert.equal(claudeRun?.agent, "claude-code");
	assert.equal(claudeEntrypointRun?.agent, "claude-code");
});

test("start runs the click-open opener with the shape file's file:// link in the agent's pane and says the viewer opened", () => {
	const folder = makeFolder("shape-prompt-viewer-");
	const pluginRoot = join(folder, "click-open");
	const recordFile = join(folder, "opener-record");
	const bin = fakeHerdr(folder, pluginList([clickOpenPlugin(pluginRoot)]));
	fakeOpener(pluginRoot, recordFile);

	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { env: viewerEnv(bin) });

	assert.equal(runResult.status, 0, runResult.stderr);
	assert.deepEqual(openerRecord(recordFile), { pane: "wTEST:p1", url: `file://${shapeFileOf(runResult)}` });
	assert.match(runResult.stdout, /^viewer: opened$/mu);
});

test("start runs the opener from the folder herdr's plugin list names", () => {
	// The plugin sits in a folder of the test's own, so only a script that reads herdr's list
	// can find its opener.
	const folder = makeFolder("shape-prompt-listed-");
	const pluginRoot = join(folder, "listed-plugin-root");
	const recordFile = join(folder, "opener-record");
	const bin = fakeHerdr(folder, pluginList([clickOpenPlugin(pluginRoot)]));
	fakeOpener(pluginRoot, recordFile);

	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { env: viewerEnv(bin) });

	assert.equal(runResult.status, 0, runResult.stderr);
	assert.equal(existsSync(recordFile), true, `the opener in ${pluginRoot} did not run`);
});

test("start without a herdr pane writes the shape file and log and says the viewer did not open", () => {
	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED]);

	assertShapeAndLogWritten(runResult);
	assert.match(runResult.stdout, /^viewer: did not open: .*herdr pane$/mu);
});

test("start with no click-open plugin writes the shape file and log and says the viewer did not open", () => {
	const folder = makeFolder("shape-prompt-no-plugin-");
	const bin = fakeHerdr(folder, pluginList([]));

	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { env: viewerEnv(bin) });

	assertShapeAndLogWritten(runResult);
	assert.match(runResult.stdout, /^viewer: did not open: .*click-open/mu);
});

test("start with an opener that fails writes the shape file and log and says the viewer did not open", () => {
	const folder = makeFolder("shape-prompt-opener-fails-");
	const pluginRoot = join(folder, "click-open");
	const bin = fakeHerdr(folder, pluginList([clickOpenPlugin(pluginRoot)]));
	fakeOpener(pluginRoot, join(folder, "opener-record"), 3);

	const runResult = run(["start", "--rough", ROUGH, "--shaped", SHAPED], { env: viewerEnv(bin) });

	assertShapeAndLogWritten(runResult);
	assert.match(runResult.stdout, /^viewer: did not open: .*opener failed/mu);
});
