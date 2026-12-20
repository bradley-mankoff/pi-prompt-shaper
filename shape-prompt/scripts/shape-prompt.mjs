#!/usr/bin/env node
/**
 * The plumbing script the shape-prompt skill runs, so an agent shaping a prompt runs commands
 * instead of following file and log steps by hand. It calls no model.
 *
 * Its shape file and use log live outside every repo, under the user's data folder
 * (`XDG_DATA_HOME` when set, else `~/.local/share`), in `pi-prompt-shaper`: the shape files in
 * `shapes/`, and the use log as `use-log.jsonl` beside that folder.
 *
 * start also opens the shape file in the viewer, the herdr-click-open plugin's opener run as a
 * Ctrl-click on the shape file's file:// link would run it, in the agent's own herdr pane. It prints
 * the shape file's path and whether the viewer opened; when it did not, the skill prints the shaped
 * prompt in the chat instead. Writing the shape file and the use log never depends on the viewer.
 */
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const USAGE = `usage:
  shape-prompt.mjs start --rough-file <rough prompt file> --shaped-file <shaped prompt file>
  shape-prompt.mjs finish --shape-file <path> --reply-file <the Boss's reply file>`;

/** An error's message, for a catch that may have caught anything. */
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Whether a decoded JSON value is a string. This is the repo's decode idiom rather than typeof,
 * which the lint rules leave only for an existence probe.
 */
function isStringValue(value) {
	return String(value) === value;
}

/** Whether a decoded JSON value is a JSON object, not a scalar or a list. */
function isObjectValue(value) {
	return !Array.isArray(value) && Object(value) === value;
}

/** The data folder's paths: the shape files' folder and the use log beside it. */
function dataPaths() {
	const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
	const folder = join(dataHome, "pi-prompt-shaper");

	return { shapes: join(folder, "shapes"), log: join(folder, "use-log.jsonl") };
}

/** A file name no two uses share: the time, so names sort in order, and a random id. */
function shapeFileName() {
	const stamp = new Date().toISOString().replaceAll(/[:.]/gu, "-");

	return `shape-${stamp}-${randomUUID()}.md`;
}

/** What one git command in a folder answers, or an empty string when git or the repo cannot. */
function git(cwd, args) {
	try {
		return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
}

/**
 * The repo a run happened in and its branch, each null where there is none. A worktree records the
 * repo it belongs to (from the shared git folder), not the worktree's own folder name, so a repo's
 * uses stay under one name.
 */
function repoFacts(folder) {
	const top = git(folder, ["rev-parse", "--show-toplevel"]);

	if (top === "") {return { repo: null, branch: null };}

	const common = git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const branch = git(folder, ["symbolic-ref", "--short", "HEAD"]);

	return {
		repo: common === "" ? basename(top) : basename(dirname(common)),
		branch: branch === "" ? null : branch,
	};
}

/** The agent running the script, as far as the environment tells: pi, Claude Code, or null. */
function agentName() {
	if (process.env.CLAUDECODE || process.env.CLAUDE_CODE_ENTRYPOINT) {return "claude-code";}

	if (process.env.PI_CODING_AGENT || process.env.AI_AGENT === "pi") {return "pi";}

	return null;
}

/**
 * Append one record to the use log. The log is a study aid, so whatever goes wrong with it is
 * reported and dropped, never raised.
 */
async function appendRecord(log, record) {
	try {
		await mkdir(dirname(log), { recursive: true });
		await appendFile(log, `${JSON.stringify(record)}\n`, "utf8");
	} catch (error) {
		process.stderr.write(`shape-prompt: the use log at ${log} could not be written: ${errorMessage(error)}\n`);
	}
}

/** Write the shaped prompt to a new shape file, print its path, log the use, and open the viewer. */
async function start(rough, shaped) {
	const paths = dataPaths();
	const folder = process.cwd();
	const shapeFile = join(paths.shapes, shapeFileName());

	try {
		await mkdir(paths.shapes, { recursive: true });
		await writeFile(shapeFile, shaped, "utf8");
	} catch (error) {
		// The skill can still show the shaped prompt in the chat, so a data folder that cannot be
		// written is reported and ends the run without failing it.
		process.stderr.write(`shape-prompt: no shape file was written under ${paths.shapes}: ${errorMessage(error)}\n`);

		return;
	}

	// The path is printed before the log is tried, so a use log that cannot be written never
	// hides the shape the skill is about to show.
	process.stdout.write(`${shapeFile}\n`);

	await appendRecord(paths.log, {
		action: "start",
		time: new Date().toISOString(),
		folder,
		...repoFacts(folder),
		agent: agentName(),
		roughPrompt: rough,
		shapedPrompt: shaped,
		shapeFile,
	});

	process.stdout.write(`${openViewer(shapeFile)}\n`);
}

/** herdr's command: the one the environment names, else the one on PATH. */
function herdrCommand() {
	return process.env.HERDR_BIN_PATH || "herdr";
}

/**
 * The plugins herdr lists, as `plugin list --json` decodes them, or null when herdr cannot be run
 * or its answer is not a plugin list.
 */
function herdrPluginList() {
	let answer;

	try {
		answer = execFileSync(herdrCommand(), ["plugin", "list", "--json"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		});
	} catch {
		return null;
	}

	let listed;

	try {
		listed = JSON.parse(answer);
	} catch {
		return null;
	}

	const plugins = isObjectValue(listed) && isObjectValue(listed.result) ? listed.result.plugins : null;

	return Array.isArray(plugins) ? plugins : null;
}

/**
 * The click-open opener as herdr's plugin list describes it: the command of the plugin's open
 * action and the plugin's folder, or the reason there is none. The folder comes from the list, so
 * an installed plugin is found wherever it is installed.
 */
function clickOpenOpener() {
	const plugins = herdrPluginList();

	if (plugins === null) {return { reason: "herdr's plugin list could not be read" };}

	const plugin = plugins.find((entry) => isObjectValue(entry) && entry.plugin_id === "click-open" && entry.enabled === true);

	if (plugin === undefined) {return { reason: "the click-open plugin is not installed" };}

	const actions = Array.isArray(plugin.actions) ? plugin.actions : [];
	const action = actions.find((entry) => isObjectValue(entry) && entry.id === "open");
	const command = action === undefined ? null : action.command;

	if (
		!isStringValue(plugin.plugin_root) ||
		!Array.isArray(command) ||
		command.length === 0 ||
		!command.every(isStringValue)
	) {
		return { reason: "the click-open plugin's open action is missing" };
	}

	return { command, root: plugin.plugin_root };
}

/**
 * Open the shape file in the viewer, as a Ctrl-click on its file:// link would: the click-open
 * opener, handed the link and the agent's own pane. Answers the line start prints after the path,
 * saying whether it opened and why not when it did not. It never throws: the shape file and the
 * use log are already written, and the skill can print the shaped prompt in the chat instead.
 */
function openViewer(shapeFile) {
	const pane = process.env.HERDR_PANE_ID;

	if (!pane) {return "viewer: did not open: this session is not in a herdr pane";}

	const opener = clickOpenOpener();

	if ("reason" in opener) {return `viewer: did not open: ${opener.reason}`;}

	try {
		execFileSync(opener.command[0], opener.command.slice(1), {
			cwd: opener.root,
			env: {
				...process.env,
				HERDR_PANE_ID: pane,
				HERDR_PLUGIN_ID: "click-open",
				HERDR_PLUGIN_ROOT: opener.root,
				HERDR_PLUGIN_CLICKED_URL: pathToFileURL(shapeFile).href,
			},
			stdio: "ignore",
		});
	} catch (error) {
		const message = errorMessage(error).split("\n")[0];

		return `viewer: did not open: the click-open opener failed (${message})`;
	}

	return "viewer: opened";
}

/**
 * The shaped prompt a start record wrote for this shape file, or null when the log has none: it
 * could not be read, or the start's own log write failed. The log is the only place the shaped
 * prompt as start wrote it is kept, since the shape file holds the shaped prompt and nothing else.
 * Each line is parsed on its own, so one damaged line (a half-written append) says nothing about
 * this shape file and the records after it still do.
 */
async function shapedPromptAsStarted(log, shapeFile) {
	let lines;

	try {
		lines = (await readFile(log, "utf8")).split("\n").filter((line) => line.trim() !== "");
	} catch {
		return null;
	}

	let shaped = null;

	for (const line of lines) {
		let record;

		try {
			record = JSON.parse(line);
		} catch {
			continue;
		}

		if (
			isObjectValue(record) &&
			record.action === "start" &&
			record.shapeFile === shapeFile &&
			isStringValue(record.shapedPrompt)
		) {
			shaped = record.shapedPrompt;
		}
	}

	return shaped;
}

/** Log what became of one shape file: whether the Boss edited it, the edited text, and his reply. */
async function finish(shapeFile, reply) {
	const paths = dataPaths();
	const shapeFilePath = resolve(shapeFile);
	const shown = await readFile(shapeFilePath, "utf8");
	const started = await shapedPromptAsStarted(paths.log, shapeFilePath);
	// A shape whose start record is missing cannot be compared; the record says null rather than
	// guess, and the reply is kept either way.
	const edited = started === null ? null : shown !== started;

	const record = { action: "finish", time: new Date().toISOString(), shapeFile: shapeFilePath, edited, reply };

	if (edited === true) {record.editedText = shown;}

	await appendRecord(paths.log, record);
}

/**
 * One value from the command line: the inline text when given, else the file it names, read as it
 * stands. The skill hands the script files, so the shell never expands a prompt; the inline forms
 * stay for direct use and the script's tests.
 */
async function valueFrom(inlineText, filePath) {
	if (inlineText !== undefined) {return inlineText;}

	if (filePath === undefined) {return undefined;}

	return readFile(filePath, "utf8");
}

/** Start the script's action, or say what it was missing. */
async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			rough: { type: "string" },
			"rough-file": { type: "string" },
			shaped: { type: "string" },
			"shaped-file": { type: "string" },
			"shape-file": { type: "string" },
			reply: { type: "string" },
			"reply-file": { type: "string" },
		},
	});

	const [action] = positionals;

	if (action === "start") {
		const rough = await valueFrom(values.rough, values["rough-file"]);
		const shaped = await valueFrom(values.shaped, values["shaped-file"]);

		if (rough !== undefined && shaped !== undefined) {
			await start(rough, shaped);

			return;
		}
	}

	if (action === "finish") {
		const reply = await valueFrom(values.reply, values["reply-file"]);

		if (values["shape-file"] !== undefined && reply !== undefined) {
			await finish(values["shape-file"], reply);

			return;
		}
	}

	process.stderr.write(`${USAGE}\n`);
	process.exitCode = 2;
}

try {
	await main();
} catch (error) {
	process.stderr.write(`shape-prompt: ${errorMessage(error)}\n`);
	process.exitCode = 1;
}
