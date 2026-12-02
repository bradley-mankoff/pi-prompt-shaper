/**
 * pi-shaper: the Shaper lifts thin typed prompts toward a consistent high-quality shape.
 *
 * This slice is the cascade's last resort, the question round. With shaping on, the Shaper asks the
 * session's own model which of the four standing elements a typed prompt carries: goal, context,
 * constraints and done-when (see GLOSSARY.md). A short prompt that leaves an element missing has
 * the absent ones filled from what the session already knows (the repo, the branch, what the
 * project's Beads remember, the conversation so far and the project's own notes), and each gap the
 * session can place but not fill is sent to the scout agent, which looks it up with the read tools
 * its own definition names and never a tool that writes. What the scout finds fills the element
 * with the scout's own words, cut to the words the reshape's cap leaves for it, so a lookup is
 * never thrown away. The Shaper holds no lookup of its own: it asks for one, and nothing else. The
 * Boss is told while a lookup runs, so a scout that takes its time never reads as a frozen editor.
 *
 * What neither the session nor the scout could answer becomes exactly one round of questions, put
 * to the Boss in the grilling skill's format: each question numbered, each with the answer the
 * Shaper suggests, and one word, yes, accepts every suggestion. The questions are asked of the
 * session's own model, which states the facts the session has for each, so the round asks only what
 * only the Boss knows. The round states the words each answer has room for, because the reshape
 * drops a shape past its cap; an answer that runs past that room is left out with a notice rather
 * than vanishing when the shape is refused. Answers that fit fill their elements, and the reshape
 * goes on with them.
 *
 * Nothing is invented: a fill from the session survives only when every word of it is a word the
 * session itself carries. A short prompt whose four elements are then all there is reshaped: words
 * moved under the four headers, put in the editor for the Boss to accept or edit, never sent by
 * itself. The original is kept, and one press of `alt+r` puts it back in the editor. A prompt that
 * still has a gap, because a question went unanswered, is reported element by element and goes on
 * as typed, and no second round is asked.
 *
 * Every shaped prompt goes to the Shaper's Correction log, one JSONL file outside every repo, in
 * the record shape pi-prompterize's Correction log uses: the text as typed, the shaped text, every
 * standing element with its words and source, and the outcome (shaped when it reaches the editor,
 * kept when the Boss accepts it, reverted when he presses `alt+r`, edited when he sends changes of
 * his own from that editor). The log is a study aid for a later pass; a log that cannot be written
 * never stops or changes the prompt.
 *
 * Shaping is opt-in under the `shaper.enabled` setting, which is off when it is absent, so the
 * Tweaker's silence stays the default (pp-csw).
 *
 * The check, the inference, the scout, the question round and the reshape all fail open: a model
 * that cannot be reached, a reply that is not the one asked for, a fill the session's words do not
 * carry, a scout definition that cannot be read or a scout that cannot run, a round the Boss
 * dismisses, an answer longer than the room the round stated, or a reshape that changes the words it
 * was given or runs past the length cap leaves the prompt to go on as typed, and puts nothing in the
 * editor. An answer that runs past the round's room is the one failure the Boss is told about, with
 * the element it would have filled left open. A mode with no UI (print, JSON) has no
 * editor for a shape or a question to wait in, so its prompt goes on unchecked.
 *
 * The seam is the real pi session (see tests/shaper.test.ts): this file wires pi's `input` event
 * to the Shaper, the check, the inference, the question round and the reshape speak to the
 * session's model through `ctx.modelRegistry.streamSimple()` so pi's own credentials and model
 * choice are used, the scout runs as a pi process of its own so the Shaper never holds a lookup
 * tool, and the report, the round and the shaped text reach the Boss through `ctx.ui.notify()`,
 * `ctx.ui.editor()` and `ctx.ui.setEditorText()`, the same notices, dialog and editor the tests
 * read. The one-key revert is pi's shortcut, registered as `alt+r`, and the tests press it through
 * pi's shortcut registry.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionProjection } from "@earendil-works/pi-coding-agent";
import { getAgentDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { Api, AssistantMessage, Context, JsonObject, JsonValue, Model } from "@earendil-works/pi-ai";

/** What pi's settings.json holds under the shaper key. */
type ShaperSettings = { enabled?: boolean };

/**
 * Whether an outside value is a JSON object. The one parse step at each boundary where outside
 * JSON enters (a JSON.parse result, a model reply, a session entry, a file read): callers branch
 * on the domain value instead of narrowing the representation.
 */
function isRecord(value: unknown): value is JsonObject {
	if (Array.isArray(value)) {
		return false;
	}

	return Object(value) === value;
}

/** Whether a decoded JSON value is a string. Callers branch on the domain value. */
function isStringValue(value: JsonValue | undefined): value is string {
	return String(value) === value;
}

/** The frontmatter the scout definition carries: the model and the tools it names. */
type ScoutFrontmatter = { model?: JsonValue; tools?: JsonValue };

/**
 * Whether a decoded JSON value is a JSON array. The one parse step where an
 * outside list enters (a tools list, the scout's text parts): callers branch
 * on the domain value instead of narrowing the representation.
 */
function isJsonArray(value: JsonValue | undefined): value is ReadonlyArray<JsonValue> {
	return Array.isArray(value);
}

/**
 * The text one scout message carries. The scout runs as its own pi process, so
 * its output is outside JSON: a string is the answer, an array carries text
 * parts, and anything else is no answer.
 */
function scoutMessageText(content: JsonValue): string {
	if (isStringValue(content)) {
		return content;
	}

	if (!isJsonArray(content)) {
		return "";
	}

	return content
		.flatMap((part) => {
			if (!isRecord(part)) {
				return [];
			}

			return part["type"] === "text" && isStringValue(part["text"]) ? [part["text"]] : [];
		})
		.join("\n");
}

/** Every fill source, in the order the notice reads them. */
const FILL_SOURCES: ReadonlyArray<FillSource> = ["session", "scout", "answer"];

/** The session facts every Shaper record carries. */
type SessionFacts = { sessionId: string; model: string; thinkingLevel: string };

/**
 * pi's effective settings as `pi.getSettings()` returns them. The alias exists because pi's own
 * `Settings` type does not name the `shaper` key and is not exported from the package.
 */
type PiSettings = ReturnType<ExtensionAPI["getSettings"]>;

/** The shaper settings pi holds, before any default is filled in. */
function shaperSettings(settings: PiSettings): ShaperSettings {
	for (const [key, value] of Object.entries(settings)) {
		if (key !== "shaper") {
			continue;
		}

		const candidate: unknown = value;

		if (!isRecord(candidate)) {
			return {};
		}

		const enabled = candidate["enabled"];

		return enabled === true ? { enabled: true } : {};
	}

	return {};
}

/** Whether shaping is on. It is off unless the setting says exactly `true`, so an omitted setting keeps silence. */
function shapingEnabled(settings: PiSettings): boolean {
	return shaperSettings(settings).enabled === true;
}

/** The standing elements every typed prompt is checked for, in the order the Boss reads them. */
const STANDING_ELEMENTS = ["goal", "context", "constraints", "done-when"] as const;

/** One standing element, named the way GLOSSARY.md names it. */
type StandingElement = (typeof STANDING_ELEMENTS)[number];

/** What the check's model reported about one standing element. */
type ElementReport = { element: StandingElement; present: boolean };

/** What the inference decided about one absent element: fill it from the session, look it up, or ask about it. */
type Inference = { filled: string } | { scout: string } | "ask";

/**
 * Where one standing element stands after the check, the inference and the scout: carried by the
 * prompt, filled with words from the session or the scout, a gap with the place its answer lives,
 * or a gap to put to the Boss. Without a mark the element is `missing`, which is every gap in a
 * prompt the Shaper does not shape in this slice.
 */
type ElementState =
	| { element: StandingElement; standing: "present" | "missing" | "ask" }
	| { element: StandingElement; standing: "scout"; place: string }
	| { element: StandingElement; standing: "filled"; words: string; source: FillSource };

/** Who supplied the words an element is filled with: the session, the scout, or the Boss's answer. */
type FillSource = "session" | "scout" | "answer";

/**
 * The first line of the check's instructions, so a provider that stands in for the session's model
 * can tell the check from a prompt's own run (tests/fixtures/shaper-test-provider.ts).
 */
const CHECK_MARK = "You are the Shaper's element check.";

/**
 * What each standing element means, shared by the check, the inference and the reshape so the three
 * calls judge against the same definitions.
 */
const ELEMENT_GUIDE = `- goal: what the Boss wants done.
- context: the situation that aims the work: the repo or file, the error or behaviour, the branch,
  or the conversation the prompt belongs to.
- constraints: what the work must respect: what must not change, what to avoid, and limits on
  scope, technology or style.
- done-when: how anyone can tell the work is finished: the check that passes, the behaviour that
  changes, or the artifact that exists.`;

/**
 * What the Shaper asks the session's own model: read one typed prompt and report which standing
 * elements it carries. The check judges only what the prompt says. What the session already knows
 * is for the inference slice, so it cannot make a missing element present here.
 */
const CHECK_INSTRUCTIONS = `${CHECK_MARK}
Read one typed prompt and report which of its four standing elements it carries. Do not rewrite,
summarize or grade the prompt.

${ELEMENT_GUIDE}

An element is present only when the prompt itself carries it in words. Something only the session
or the repo knows does not count, and naming the thing to work on is not context for it.

Answer with one JSON object and nothing else, one boolean per element:

{"goal": true, "context": false, "constraints": false, "done-when": false}`;

/** The text an assistant message carries, which is where a model's reply lives. */
const textOf = (message: AssistantMessage): string =>
	message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

/**
 * The one JSON object a reply carries, or `undefined` when the reply is not one. A fenced block is
 * unwrapped first because models often answer with one.
 */
function readJsonObject(reply: string): JsonObject | undefined {
	const text = reply.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
	let parsed: unknown;

	try {
		parsed = JSON.parse(text);
	} catch {
		return undefined;
	}

	if (!isRecord(parsed)) {return undefined;}

	return parsed;
}

/**
 * Read the model's reply as one report per standing element, or `undefined` when it is not that.
 * A reply is usable only when it names all four elements with a boolean each, so a cut-off or
 * partial answer can never pass for a check.
 */
function readElementReport(reply: string): Array<ElementReport> | undefined {
	const reported = readJsonObject(reply);

	if (reported === undefined) {return undefined;}

	const report: Array<ElementReport> = [];

	for (const element of STANDING_ELEMENTS) {
		const present = reported[element];

		if (present !== true && present !== false) {return undefined;}

		report.push({ element, present });
	}

	return report;
}

/** The request the check sends: its instructions and the prompt as typed, with no conversation. */
function checkContext(prompt: string): Context {
	return {
		systemPrompt: CHECK_INSTRUCTIONS,
		messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
	};
}

/**
 * Ask the session's own model one question and return what it said. The result is total: a
 * missing model, a failed call, or a reply the model stopped short of answering answers
 * `undefined`, so the caller leaves the prompt alone instead of guessing. The call names the pi
 * session's id, as pi's own requests do, because opencode's providers answer `400 MissingSessionID`
 * unless the request carries a session to route by.
 */
async function askModel(ctx: ExtensionContext, context: Context): Promise<string | undefined> {
	const model: Model<Api> | undefined = ctx.model;

	if (model === undefined) {return undefined;}

	try {
		const reply = await ctx.modelRegistry
			.streamSimple(model, context, { sessionId: ctx.sessionManager.getSessionId() })
			.result();

		if (reply.stopReason !== "stop") {return undefined;}

		return textOf(reply);
	} catch {
		return undefined;
	}
}

/**
 * Ask the session's own model which standing elements one typed prompt carries. A reply that is not
 * one report per element answers `undefined`.
 */
async function checkElements(ctx: ExtensionContext, prompt: string): Promise<Array<ElementReport> | undefined> {
	const reply = await askModel(ctx, checkContext(prompt));

	return reply === undefined ? undefined : readElementReport(reply);
}

/**
 * The first line of the inference's instructions, so a provider that stands in for the session's
 * model can tell the inference from the check and the reshape
 * (tests/fixtures/shaper-test-provider.ts).
 */
const INFER_MARK = "You are the Shaper's inference.";

/** The most characters of the session's conversation the inference reads. */
const SESSION_CONTEXT_MAX_CHARS = 5000;

/** The most messages of the session's conversation the inference reads. */
const SESSION_CONTEXT_MAX_MESSAGES = 8;

/** The most characters of the project's Beads memories the inference reads. */
const BEADS_MAX_CHARS = 4000;

/** The most characters of the project's own notes the inference reads. */
const PROJECT_NOTES_MAX_CHARS = 6000;

/**
 * How long one shell read may take before the inference goes without that source. The reads are
 * extras beside the prompt, so a slow repository costs the inference its branch, never the prompt.
 */
const LOOKUP_TIMEOUT_MS = 2000;

/**
 * One message pi hands the Shaper at the session boundary: a chat message, or a session entry
 * like a bash run or a summary. The parse happens here, once, and the rest of the file works
 * with checked text.
 */
type SessionMessage = SessionProjection["messages"][number];

/**
 * The text one session message carries: its string content, or the text parts of its content.
 * Entries that carry no text, like a bash run or a summary, carry none, so the conversation
 * skips them the way it skips an empty message.
 */
function messageText(message: SessionMessage): string {
	if (!("content" in message)) {return "";}

	const content = message.content;

	if (!Array.isArray(content)) {return content;}

	return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/** What the conversation calls the speaker of one session message. */
function speakerOf(role: SessionMessage["role"]): string {
	if (role === "user") {return "Boss";}

	if (role === "assistant") {return "Assistant";}

	if (role === "toolResult") {return "Tool result";}

	return "Session";
}

/**
 * The newest of the session's conversation, one line per message, bounded in both messages and
 * characters: the inference reads what the Boss and the agent said, and a long session must not
 * turn every thin prompt into a second full context.
 */
function conversationText(messages: ReadonlyArray<SessionMessage>): string {
	const lines: Array<string> = [];
	let budget = SESSION_CONTEXT_MAX_CHARS;

	for (const message of [...messages].reverse()) {
		if (lines.length >= SESSION_CONTEXT_MAX_MESSAGES || budget <= 0) {break;}

		const text = messageText(message).trim();

		if (text === "") {continue;}

		const line = `${speakerOf(message.role)}: ${text.slice(0, budget)}`;
		budget -= line.length;
		lines.push(line);
	}

	return lines.reverse().join("\n");
}

/** One part of the session context: the label the model reads it under, and the source's own words. */
type SessionSource = { label: string; text: string };

/**
 * The session context the inference may fill from: the repo, the branch, what the project's Beads
 * remember, the conversation so far, and the project's own notes. The branch and the Beads need a
 * shell read in the session's folder, so gathering the context is a task rather than a string, and
 * each read that fails leaves its source out instead of failing the prompt.
 */
type SessionContext = {
	/** The reading the inference's model gets, one labelled part per source. */
	text: string;
	/** Every word the session's own sources carry, without the labels: what a fill is judged against. */
	words: ReadonlySet<string>;
};

/** A read-only command run in the session's folder, answering what it printed or `undefined`. */
type SessionRead = (command: string, args: Array<string>) => Promise<string | undefined>;

/**
 * Run one read-only command in the session's folder and answer what it printed, or `undefined` when
 * it cannot run: a binary that is not installed, a timeout, a non-zero exit and a throw all leave
 * the source out. The reads are extras beside the prompt, so one that fails costs the inference a
 * source and never the prompt.
 */
async function readCommand(
	pi: ExtensionAPI,
	command: string,
	args: Array<string>,
	cwd: string,
): Promise<string | undefined> {
	try {
		const { code, stdout } = await pi.exec(command, args, { cwd, timeout: LOOKUP_TIMEOUT_MS });

		return code === 0 ? stdout : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The branch the session is on, from git in the session's own folder, or `undefined` when the folder
 * has no repository, git is not installed, or the head is detached and there is no branch to name.
 */
async function branchOf(read: SessionRead): Promise<string | undefined> {
	const branch = (await read("git", ["branch", "--show-current"]))?.trim();

	return branch === undefined || branch === "" ? undefined : branch;
}

/**
 * What the project's Beads remember, one line per memory, or `undefined` when the folder holds no
 * Beads database. `bd memories --json` is the cheapest read that carries them: the schema version
 * beside the memories is not one of them, and a reply that is not that JSON leaves the source out.
 */
async function beadsMemories(read: SessionRead): Promise<string | undefined> {
	const output = await read("bd", ["memories", "--json"]);

	if (output === undefined) {return undefined;}

	let parsed: unknown;

	try {
		parsed = JSON.parse(output);
	} catch {
		return undefined;
	}

	if (!isRecord(parsed)) {return undefined;}

	const lines = Object.entries(parsed).flatMap(([key, value]) =>
		key !== "schema_version" && isStringValue(value) ? [`- ${key}: ${value.trim()}`] : [],
	);

	return lines.length === 0 ? undefined : lines.join("\n").slice(0, BEADS_MAX_CHARS);
}

/**
 * The project's own notes from the session's system prompt: the `<project_context>` section pi
 * renders from the folder's instruction files (AGENTS.md and its neighbours). pi renders its tools,
 * rules and docs before that section and its skills and working folder after it, so the section is
 * read by its tag, not by its place in the prompt: a long skills list must not push the notes out.
 */
function projectNotes(systemPrompt: string): string | undefined {
	const section = /<project_context>([\s\S]*?)<\/project_context>/.exec(systemPrompt)?.[1]?.trim();

	return section === undefined || section === "" ? undefined : section.slice(0, PROJECT_NOTES_MAX_CHARS);
}

/**
 * What the session already knows, read the one way the inference reads it and judged the one way a
 * fill is judged: the repo it runs in, the branch, what the project's Beads remember, the
 * conversation so far, and the project's own notes. The sources are labelled for the model and their
 * words are gathered without the labels, so one list feeds both the reading and the check.
 */
async function sessionContext(pi: ExtensionAPI, ctx: ExtensionContext): Promise<SessionContext> {
	const repo = ctx.cwd;
	const read: SessionRead = (command, args) => readCommand(pi, command, args, repo);
	const sources: Array<SessionSource> = [{ label: "Repo", text: repo }];
	const branch = await branchOf(read);

	if (branch !== undefined) {sources.push({ label: "Branch", text: branch });}

	const beads = await beadsMemories(read);

	if (beads !== undefined) {sources.push({ label: "Beads", text: beads });}

	const conversation = conversationText(ctx.sessionManager.buildSessionProjection().messages);

	if (conversation !== "") {sources.push({ label: "Session so far", text: conversation });}

	const notes = projectNotes(ctx.getSystemPrompt());

	if (notes !== undefined) {sources.push({ label: "Project notes", text: notes });}

	return {
		text: sources.map(({ label, text }) => `${label}:\n${text}`).join("\n\n"),
		words: new Set(wordsOf(sources.map(({ text }) => text).join("\n"))),
	};
}

/**
 * What the Shaper asks the session's own model: fill the elements one typed prompt lacks from what
 * the session already knows, or say where an answer can be looked up or that only the Boss can
 * answer it. The reply's fills are checked against the session's own words before they are used, so
 * the model is told the rule, not trusted with it.
 */
const INFER_INSTRUCTIONS = `${INFER_MARK}
Fill the standing elements one typed prompt lacks, from what the session already knows. Do not
rewrite the prompt.

${ELEMENT_GUIDE}

The session context is the repo, the branch, what the project's Beads remember, the conversation
so far, and the project's own notes. Fill an element only with words copied from that context:
every word of a fill must appear in it, in the same spelling, and nothing else is accepted. When
the answer is not in the context but the session says where it lives, mark the element for the
scout, with the place to look. When neither the answer nor a place to look is there, mark it for a
question to the Boss.

Answer with one JSON object and nothing else, one entry per element the prompt lacks, keyed by the
element's name, and exactly one of these three forms per entry:

{"context": {"filled": "<words copied from the session context>"},
 "constraints": {"scout": "<where the answer can be looked up>"},
 "done-when": {"ask": "<the question to put to the Boss>"}}`;

/**
 * The user message a cascade call reads: the elements the prompt lacks, the session context, and the
 * prompt as typed. The inference and the question round read the same facts, so they read them
 * through the same call and differ only in the instructions above it.
 */
function cascadeText(prompt: string, context: string, lacking: ReadonlyArray<StandingElement>): string {
	return `The prompt lacks: ${lacking.join(", ")}.

${context}

Prompt as typed:
${prompt}`;
}

/** The request the inference sends: its instructions, and the session context with the prompt as typed. */
function inferContext(prompt: string, context: string, absent: ReadonlyArray<StandingElement>): Context {
	const text = cascadeText(prompt, context, absent);

	return {
		systemPrompt: INFER_INSTRUCTIONS,
		messages: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }],
	};
}

/**
 * Whether a fill is words the session's own sources carry. Every word of the fill has to be a whole
 * word of the sources, so a fill cannot be invented out of a stray substring ("e" inside the
 * briefing's "receive") and cannot borrow pi's own preamble, which is not one of the sources. The
 * words may come from more than one source, as a model filling from notes does.
 */
function isSessionWords(fill: string, carried: ReadonlySet<string>): boolean {
	const filled = wordsOf(fill);

	return filled.length > 0 && filled.every((word) => carried.has(word));
}

/** What the inference said about one absent element, read against the session's words. */
function inferenceFor(
	reported: JsonObject,
	element: StandingElement,
	carried: ReadonlySet<string>,
): Inference {
	const entry = reported[element];

	if (!isRecord(entry)) {return "ask";}

	const filled = entry["filled"];
	const scout = entry["scout"];

	// A fill the session's words do not carry is no fill: the entry falls through to its mark, and to a
	// question when it names no place, so an invented answer can never fill an element. An entry that
	// carries only a question reaches the same mark.
	if (isStringValue(filled) && isSessionWords(filled, carried)) {return { filled: filled.trim() };}

	if (isStringValue(scout) && scout.trim() !== "") {return { scout: scout.trim() };}

	return "ask";
}

/**
 * What the inference decided about the absent elements, and the session reading those decisions were
 * made against. They travel together because the question round asks with the same facts: a second
 * read would run the same shell commands again and could see a changed repo.
 */
type InferenceRun = { decisions: Map<StandingElement, Inference>; session: SessionContext };

/**
 * Ask the session's own model to fill the prompt's absent elements from what the session knows. One
 * call answers for all of them, and each answer is read against the session's own words, so what
 * comes back is either a fill from those words, a place to look, or a question. A model that cannot
 * be reached or a reply that is not one JSON object decides nothing, leaving every absent element a
 * plain gap. The session context comes back with the decisions, because the round that follows asks
 * its questions with the same facts rather than reading the session a second time.
 */
async function inferAbsent(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	prompt: string,
	absent: ReadonlyArray<StandingElement>,
): Promise<InferenceRun> {
	const session = await sessionContext(pi, ctx);
	const reply = await askModel(ctx, inferContext(prompt, session.text, absent));
	const reported = reply === undefined ? undefined : readJsonObject(reply);

	const decisions =
		reported === undefined
			? new Map<StandingElement, Inference>()
			: new Map(absent.map((element) => [element, inferenceFor(reported, element, session.words)]));

	return { decisions, session };
}

/**
 * The scout agent's own definition: the instructions it runs under, the model its frontmatter
 * names, and the read tools it may use, narrowed from the ones its frontmatter names. The Shaper
 * reads it from the user's agent folder, where pi keeps its agents, and starts the lookup with it,
 * so the Shaper holds no read tool and never looks a gap up itself.
 */
type ScoutDefinition = { instructions: string; model?: string; tools: ReadonlyArray<string> };

/** The agent a placeable gap goes to: the name its file carries in the agent folder pi reads. */
const SCOUT_AGENT = "scout";

/**
 * The tools a scout may run with: the read tools, plus `bash`, which its own instructions use for
 * `rg`, `gitnexus` and `curl`. `write` and `edit` are never passed, so the findings file its
 * instructions describe has no tool to be written with, and the task also tells it to change no
 * file. bash could still write, and was kept because without it a scout cannot run the lookups its
 * own definition names.
 */
const SCOUT_READ_TOOLS: ReadonlyArray<string> = ["read", "bash", "grep", "find", "ls"];

/** How long one scout lookup may run before the gap goes without it. */
const SCOUT_TIMEOUT_MS = 30_000;

/** The answer the scout gives when the place it was sent to does not hold the gap's context. */
const SCOUT_NOT_FOUND = "NOT FOUND";

/** The tools an agent definition names, either as the comma-separated list pi takes or as a YAML array. */
function scoutTools(tools: JsonValue | undefined): Array<string> {
	const named = isStringValue(tools) ? tools.split(",") : isJsonArray(tools) ? tools : [];

	return named.flatMap((tool) => (isStringValue(tool) && tool.trim() !== "" ? [tool.trim()] : []));
}

/**
 * The scout agent's definition, or `undefined` when the user has no scout agent to ask. The
 * definition lives where pi looks for agents, so the scout is the one that says how a gap is looked
 * up: the Shaper never carries a copy of it.
 */
function scoutDefinition(): ScoutDefinition | undefined {
	try {
		const definition = readFileSync(join(getAgentDir(), "agents", `${SCOUT_AGENT}.md`), "utf8");
		const { frontmatter, body } = parseFrontmatter<ScoutFrontmatter>(definition);
		const instructions = body.trim();

		if (instructions === "") {return undefined;}

		const model =
			isStringValue(frontmatter.model) && frontmatter.model.trim() !== ""
				? frontmatter.model.trim()
				: undefined;

		const named = scoutTools(frontmatter.tools);
		const readOnly = named.filter((tool) => SCOUT_READ_TOOLS.includes(tool));

		return { instructions, model, tools: readOnly.length === 0 ? SCOUT_READ_TOOLS : readOnly };
	} catch {
		// A missing or malformed definition is no scout to ask, and never a reason the prompt cannot go on.
		return undefined;
	}
}

/** One gap the scout is asked about: the element, and the place the session said the answer lives. */
type ScoutGap = { element: StandingElement; place: string };

/**
 * One question put to the scout: the prompt it serves, the gap, and the words the shape has room
 * for its answer. The three travel together because the task quotes all three, and the budget is
 * per answer rather than per lookup.
 */
type ScoutQuestion = { prompt: string; gap: ScoutGap; budget: number };

/** What one question to the scout came back with: the context it found, or none there. */
type ScoutLookup = { found: string } | "not-found";

/**
 * The words one fill may carry and still leave the shape inside the reshape cap. The cap is counted
 * over the whole shaped prompt, so the prompt's own words, the four headers and any element already
 * filled come out first, and the rest is divided among the gaps. The scout's answer and the Boss's
 * answer to a question are both fills, so both get one share: an answer the cap has no room for
 * would be looked up or typed and then lost.
 */
function fillBudget(prompt: string, fills: ReadonlyArray<Fill>, gaps: number): number {
	const filled = fills.reduce((words, fill) => words + wordCount(fill.words), 0);
	const room = reshapeCap(prompt) - wordCount(prompt) - SHAPE_HEADER_WORDS - filled;

	return Math.floor(room / gaps);
}

/**
 * The question the Shaper puts to the scout: the gap, the place to look, the words the shape has
 * room for, and the prompt it serves. The budget is stated because the reshape drops any shape past
 * the cap, and an answer that runs long would be lost; the scout is also told to leave no file, so a
 * lookup puts nothing on disk.
 */
function scoutTask(question: ScoutQuestion): string {
	const { prompt, gap, budget } = question;

	return `Look up one gap in a prompt the Boss is typing, so the gap can be filled with what the sources say instead of a guess.

The gap: ${gap.element}. Where the session says it can be looked up: ${gap.place}.

Look it up in one or two reads and answer at once. Your final message is the answer and nothing else: the context itself, copied as the sources state it, in at most ${budget} words. Change no file, and name no findings file. Answer exactly ${SCOUT_NOT_FOUND} when the place does not hold it.

The prompt as typed:
${prompt}`;
}

/**
 * The answer one scout run left: the first paragraph of its last message, or `undefined` when the
 * scout said nothing or said the place does not hold the gap. The first paragraph is the scout's
 * short answer, which its own instructions put first; its evidence and any findings path follow it.
 */
function scoutAnswer(output: string): string | undefined {
	let reply = "";

	for (const line of output.split("\n")) {
		if (line.trim() === "") {continue;}

		let event: unknown;

		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}

		if (!isRecord(event)) {continue;}

		const { type, message } = event;

		if (type !== "message_end" || !isRecord(message)) {continue;}

		const { role, content } = message;

		if (role !== "assistant" || content === undefined) {continue;}

		reply = scoutMessageText(content);
	}

	const answer = reply.trim().split(/\n\s*\n/)[0]?.trim() ?? "";

	if (answer === "" || answer.toUpperCase().startsWith(SCOUT_NOT_FOUND)) {return undefined;}

	return answer;
}

/**
 * The scout's answer as far as the shape has room for it, cut between words. The scout is asked to
 * stay inside the budget; when a model runs past it anyway, the whole shape would be dropped and
 * the lookup lost, so the opening words still land and the Boss sees what the scout found.
 */
function withinBudget(answer: string, budget: number): string {
	return answer
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, budget)
		.join(" ");
}

/**
 * Ask the scout agent one question and read what it found. The lookup is a pi process of its own,
 * started with the scout's own definition, so the Shaper holds no read tool and never looks the gap
 * up itself. A failed, slow or empty run, and an answer that says the place does not hold the gap,
 * both leave the element without a fill.
 */
async function askScout(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	scout: ScoutDefinition,
	question: ScoutQuestion,
): Promise<ScoutLookup> {
	const args = ["--mode", "json", "-p", "--no-session"];

	if (scout.model !== undefined) {args.push("--model", scout.model);}

	args.push(
		"--tools",
		scout.tools.join(", "),
		"--append-system-prompt",
		scout.instructions,
		scoutTask(question),
	);

	try {
		const { code, stdout } = await pi.exec("pi", args, { cwd: ctx.cwd, timeout: SCOUT_TIMEOUT_MS });
		const answer = code === 0 ? scoutAnswer(stdout) : undefined;

		if (answer === undefined) {return "not-found";}

		const found = withinBudget(answer, question.budget);

		return found === "" ? "not-found" : { found };
	} catch {
		return "not-found";
	}
}

/** The places the scout is asked about: every gap the session could place but not fill. */
function placeableGaps(states: ReadonlyArray<ElementState>): Array<ScoutGap> {
	return states.flatMap((state) => (state.standing === "scout" ? [{ element: state.element, place: state.place }] : []));
}

/**
 * The notice while the scout looks a gap up, so a slow lookup never reads as a frozen editor: the
 * Boss pressed Enter and waits for the lookup, which may run up to the scout's timeout.
 */
function scoutingNotice(gaps: ReadonlyArray<ScoutGap>): string {
	return `Shaper: scouting ${gaps.map(({ element }) => element).join(", ")}.`;
}

/**
 * The cascade's second step: every gap the session could place but not fill goes to the scout. The
 * lookups run together, each cut off by the scout's own timeout, so a prompt with several gaps
 * waits for the slowest one rather than for all of them one after another, and the Boss is told
 * they are running. What the scout finds fills its element; a place that does not hold the answer
 * becomes a question; a scout that cannot be asked at all leaves the gap marked for the scout, so
 * the Boss still knows where it stands. A lookup the shape has no room to carry is not started: the
 * gap becomes a question instead, rather than spending the timeout on an answer that would be cut
 * away.
 */
async function placeGaps(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	prompt: string,
	states: ReadonlyArray<ElementState>,
): Promise<Array<ElementState>> {
	const gaps = placeableGaps(states);

	if (gaps.length === 0) {return [...states];}

	const scout = scoutDefinition();

	if (scout === undefined) {return [...states];}

	const budget = fillBudget(prompt, fillsOf(states), gaps.length);

	if (budget < 1) {
		return states.map((state): ElementState =>
			state.standing === "scout" ? { element: state.element, standing: "ask" } : state,
		);
	}

	const questions = gaps.map((gap): ScoutQuestion => ({ prompt, gap, budget }));
	ctx.ui.notify(scoutingNotice(gaps), "info");
	const lookups = await Promise.all(questions.map((question) => askScout(pi, ctx, scout, question)));
	const answers = new Map(questions.map(({ gap }, index) => [gap.element, lookups[index]] as const));

	return states.map((state): ElementState => {
		if (state.standing !== "scout") {return state;}

		const lookup = answers.get(state.element);

		if (lookup === undefined) {return state;}

		if (lookup === "not-found") {return { element: state.element, standing: "ask" };}

		return { element: state.element, standing: "filled", words: lookup.found, source: "scout" };
	});
}

/**
 * The state of every standing element after the check and the inference: present in the prompt,
 * filled from the session, or a gap carrying the inference's mark.
 */
function statesOf(
	report: ReadonlyArray<ElementReport>,
	decisions?: ReadonlyMap<StandingElement, Inference>,
): Array<ElementState> {
	return report.map(({ element, present }): ElementState => {
		if (present) {return { element, standing: "present" };}

		const decision = decisions?.get(element);

		if (decision === undefined) {return { element, standing: "missing" };}

		if (decision === "ask") {return { element, standing: "ask" };}

		if ("filled" in decision) {return { element, standing: "filled", words: decision.filled, source: "session" };}

		return { element, standing: "scout", place: decision.scout };
	});
}

/** Whether an element is still a gap: neither carried by the prompt nor filled. */
const isGap = (state: ElementState): boolean => state.standing !== "present" && state.standing !== "filled";

/**
 * One standing element the Shaper fills, its words, and whether the session's sources or the
 * scout supplied them.
 */
type Fill = { element: StandingElement; words: string; source: FillSource };

/** The phrase a fill's source gets after "filled" in the notices: the Boss reads who supplied the words. */
const FILL_SOURCE_PHRASES: Record<FillSource, string> = {
	session: "from the session",
	scout: "by the scout",
	answer: "by your answer",
};

/** The fills a prompt's state carries, ready for the reshape and the notice. */
function fillsOf(states: ReadonlyArray<ElementState>): Array<Fill> {
	return states.flatMap((state) =>
		state.standing === "filled" ? [{ element: state.element, words: state.words, source: state.source }] : [],
	);
}

/** The phrase each unfilled standing element's place in the cascade gets in the notice. */
const STANDING_PHRASES: Record<Exclude<ElementState["standing"], "filled">, string> = {
	present: "present",
	missing: "missing",
	scout: "marked for the scout",
	ask: "marked for a question",
};

/** The phrase one standing element's place in the cascade gets in the notice, fills naming their source. */
function standingPhrase(state: ElementState): string {
	if (state.standing !== "filled") {return STANDING_PHRASES[state.standing];}

	return `filled ${FILL_SOURCE_PHRASES[state.source]}`;
}

/**
 * The notice a thin prompt earns: every element's place in the cascade, in the order the Boss reads
 * them. `missing` is a gap no inference was made for, which is every gap in a long prompt.
 */
function thinPromptNotice(states: ReadonlyArray<ElementState>): string {
	const elements = states.map((state) => `${state.element} ${standingPhrase(state)}`).join("; ");

	return `Shaper: thin prompt. ${elements}`;
}

/**
 * The first line of the question round's instructions, so a provider that stands in for the
 * session's model can tell the round from the check, the inference and the reshape
 * (tests/fixtures/shaper-test-provider.ts).
 */
const ASK_MARK = "You are the Shaper's question round.";

/**
 * What the Shaper asks the session's own model: the one question each unanswerable element gets,
 * and the answer the Shaper suggests. The round is the grilling skill's, so one word, yes, accepts
 * every suggestion, and the Boss can also answer by number. The question states the facts the
 * session has for it, so the Boss answers what only he knows without looking anything up.
 */
const askInstructions = (elements: ReadonlyArray<StandingElement>, budget: number): string => `${ASK_MARK}
Write one question round for the standing elements one typed prompt lacks, in the grilling format:
one numbered question per element, each with the answer you would suggest.

${ELEMENT_GUIDE}

Ask about these elements and no others: ${elements.join(", ")}. Nothing else could answer them.
The session's own sources were read for each, and the scout agent was sent for every one where an
answer could be placed, and neither found it, so only the Boss can answer. Put the facts you have
that bear on the question directly above it, and word both so one word, yes, accepts the answer
you suggest. Keep each suggested answer to at most ${budget} words: the reshaped prompt has to stay
inside its length cap, and a longer answer would be lost.

Answer with one JSON object and nothing else, one entry per element, keyed by the element's name:

{"context": {"question": "<the question to put to the Boss>", "suggested": "<the answer you suggest>"}}`;

/** One question the round puts to the Boss, and the answer the Shaper suggests for it. */
type AskedQuestion = { element: StandingElement; question: string; suggested: string };

/** What the round's answer gave: the fills whose words fit, and the elements whose answers did not. */
type AnswerReading = { fills: Map<StandingElement, string>; tooLong: Array<StandingElement> };

/**
 * One round of questions as it is shown and as it is read back: the questions, and the words each
 * answer has room for. The two travel together so the room the Boss reads is the room the Shaper
 * enforces, which a second parameter could let drift apart.
 */
type Round = { questions: Array<AskedQuestion>; budget: number };

/** The request the round sends: its instructions, the session context, and the prompt as typed. */
function askContext(prompt: string, context: string, elements: ReadonlyArray<StandingElement>, budget: number): Context {
	const text = cascadeText(prompt, context, elements);

	return {
		systemPrompt: askInstructions(elements, budget),
		messages: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }],
	};
}

/**
 * Read the model's reply as one question and one suggested answer per element asked about, or
 * `undefined` when it is not that. A question or an answer that is absent or empty leaves the round
 * unusable, so the Boss is never shown half a round.
 */
function readQuestions(reply: string, elements: ReadonlyArray<StandingElement>): Array<AskedQuestion> | undefined {
	const reported = readJsonObject(reply);

	if (reported === undefined) {return undefined;}

	const questions: Array<AskedQuestion> = [];

	for (const element of elements) {
		const entry = reported[element];

		if (!isRecord(entry)) {return undefined;}

		const question = entry["question"];
		const suggested = entry["suggested"];

		if (!isStringValue(question) || question.trim() === "") {return undefined;}

		if (!isStringValue(suggested) || suggested.trim() === "") {return undefined;}

		questions.push({ element, question: question.trim(), suggested: suggested.trim() });
	}

	return questions;
}

/** The title on the dialog the round waits in, so the Boss knows which work it is about. */
const ROUND_TITLE = "Shaper: one question round";

/** The line the Boss answers after, at the end of the round: the round stays above it, unedited. */
const ANSWER_LINE = "Your answer:";

/**
 * The round the Boss reads, in the grilling skill's format: the round's number, how one word answers
 * it, the words each answer has room for, and each question numbered with the answer the Shaper
 * suggests under it. The questions are numbered in the order the elements are read and in the order
 * the Boss answers them. The room is stated because the reshape drops a shape past its cap, and an
 * answer longer than the room would be typed and then lost.
 */
function renderRound({ questions, budget }: Round): string {
	const head = `**Round 1**

Answer yes to accept every suggestion, or answer by number, as Q1: no, ...

Each answer has room for at most ${budget} words; a longer one is left out.`;

	const asked = questions
		.map(
			({ element, question, suggested }, index) =>
				`❓ **Q${index + 1}** - **${element}**\n\n${question}\n\n➡️ ${suggested}`,
		)
		.join("\n\n---\n\n");

	return `${head}\n\n${asked}`;
}

/** What the Boss left in the round's dialog after the answer line, or nothing when it is gone. */
function answerText(dialog: string): string {
	const at = dialog.lastIndexOf(ANSWER_LINE);

	return at === -1 ? "" : dialog.slice(at + ANSWER_LINE.length).trim();
}

/**
 * The word the round invites, yes, at the start of what the Boss says. Nothing else is offered in
 * the round, so nothing else is read as an accept: every other word is the Boss's own answer.
 */
const ACCEPTS = /^yes\b/i;

/**
 * A leading no that declines the suggestion, with the comma the round's example invites or alone.
 * The round shows `Q1: no, ...`, so the decline is the Boss's answer to the suggestion and not his
 * words for the element; a bare `no` says nothing to fill the element with. A no followed by words
 * without a break, as in "no errors in the suite", is the Boss's answer and is kept.
 */
const DECLINES = /^no\s*(?:[,.;:]|$)\s*/i;

/** What the Boss said for one question with a leading decline taken off, which may leave nothing. */
const answerWithoutDecline = (said: string): string => said.trim().replace(DECLINES, "").trim();

/**
 * The marker one answer starts with, as the round writes it: `Q1:`. It is looked for anywhere in the
 * answer, not only at the start of a line, because the Boss may type several answers on one line.
 */
const QUESTION_NUMBER_MARK = /\*{0,2}\bQ(\d+)\b\*{0,2}\s*[:.-]?\s*/gi;

/**
 * The Boss's text for each question number, read from the `Q<n>:` markers wherever they sit. The
 * text runs to the next marker, so answers typed on one line each keep their own words.
 */
function answersByNumber(said: string): Map<number, string> {
	const marks = [...said.matchAll(QUESTION_NUMBER_MARK)].map((match) => ({
		number: Number(match[1]),
		at: match.index ?? 0,
		opensAt: (match.index ?? 0) + match[0].length,
	}));

	return new Map(
		marks.map((mark, index) => [
			mark.number,
			said.slice(mark.opensAt, index + 1 < marks.length ? marks[index + 1].at : said.length).trim(),
		] as const),
	);
}

/**
 * The fills the Boss's answer gives, one per question it answers, and the elements whose answers ran
 * past the room the shape has, or `undefined` when it answers none. One word accepts every
 * suggestion. Otherwise a line headed by the question's number, as `Q1: ...`, answers that question
 * in the Boss's own words; a word of acceptance on that line takes the suggestion instead, and a
 * leading no takes off only the decline. A round of one question may be answered in the Boss's
 * words without the number, since there is only one answer to give. An answer longer than the
 * room the round stated is not used: the reshape would drop the whole shape and the Boss's words
 * with it, so the element stays open instead.
 */
function answerFills(answer: string, { questions, budget }: Round): AnswerReading | undefined {
	const said = answer.trim();

	if (said === "") {return undefined;}

	const fills = new Map<StandingElement, string>();
	const tooLong: Array<StandingElement> = [];

	const take = (element: StandingElement, words: string) => {
		if (words === "") {return;}

		if (wordCount(words) > budget) {tooLong.push(element);}
		else {fills.set(element, words);}
	};

	const numbered = answersByNumber(said);

	if (numbered.size === 0) {
		if (ACCEPTS.test(said)) {
			for (const { element, suggested } of questions) {take(element, suggested);}
		} else if (questions.length === 1) {
			take(questions[0].element, answerWithoutDecline(said));
		}
	} else {
		questions.forEach(({ element, suggested }, index) => {
			const saidForIt = numbered.get(index + 1);

			if (saidForIt === undefined) {return;}

			take(element, ACCEPTS.test(saidForIt) ? suggested : answerWithoutDecline(saidForIt));
		});
	}

	return fills.size === 0 && tooLong.length === 0 ? undefined : { fills, tooLong };
}

/** The names of a few elements as the notices read them: "done-when", or "context and done-when". */
function elementList(elements: ReadonlyArray<StandingElement>): string {
	if (elements.length === 1) {return elements[0];}

	return `${elements.slice(0, -1).join(", ")} and ${elements.at(-1)}`;
}

/**
 * The notice when an answer the round took has no room in the shape: the Boss hears that his words or
 * the suggestion he accepted were left out, and the element stays open for the notice that follows.
 */
function answerTooLongNotice(elements: ReadonlyArray<StandingElement>, budget: number): string {
	return `Shaper: the answer to ${elementList(elements)} runs past the ${budget} words the shape has room for, so it was left out.`;
}

/**
 * The cascade's last resort: every element the session and the scout could not answer becomes one
 * numbered question round with a suggested answer each, and the Boss's answers fill them. The round
 * is asked of the session's own model, which states what the session knows for each question, and it
 * waits in pi's editor for the Boss, so a round never arrives mid-sentence. A reply that is not a
 * round, or a round the Boss dismisses or answers nothing in, leaves the gaps where they were, and
 * nothing is asked twice.
 */
async function askRound(
	ctx: ExtensionContext,
	prompt: string,
	states: ReadonlyArray<ElementState>,
	sessionText: string,
): Promise<Array<ElementState>> {
	const gaps = states.flatMap((state) => (state.standing === "ask" ? [state.element] : []));

	if (gaps.length === 0) {return [...states];}

	const budget = fillBudget(prompt, fillsOf(states), gaps.length);

	if (budget < 1) {return [...states];}

	const reply = await askModel(ctx, askContext(prompt, sessionText, gaps, budget));
	const questions = reply === undefined ? undefined : readQuestions(reply, gaps);

	if (questions === undefined) {return [...states];}

	const round: Round = { questions, budget };
	const dialog = await ctx.ui.editor(ROUND_TITLE, `${renderRound(round)}\n\n${ANSWER_LINE}`);
	const reading = dialog === undefined ? undefined : answerFills(answerText(dialog), round);

	if (reading === undefined) {return [...states];}

	if (reading.tooLong.length > 0) {ctx.ui.notify(answerTooLongNotice(reading.tooLong, round.budget), "info");}

	if (reading.fills.size === 0) {return [...states];}

	return states.map((state): ElementState => {
		if (state.standing !== "ask") {return state;}

		const words = reading.fills.get(state.element);

		return words === undefined ? state : { element: state.element, standing: "filled", words, source: "answer" };
	});
}

/**
 * The most words a short prompt may carry and still be reshaped: 20. The Spec names thinness as
 * short or missing elements and leaves the short line open; 20 words is one rushed line, and its
 * reshape budget still leaves room for the four headers.
 */
const SHORT_PROMPT_MAX_WORDS = 20;

/** How many whitespace-separated words a text carries. */
const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** Whether a typed prompt is short, the first half of what GLOSSARY.md calls a thin prompt. */
const isShort = (prompt: string): boolean => wordCount(prompt) <= SHORT_PROMPT_MAX_WORDS;

/**
 * The first line of the reshape's instructions, so a provider that stands in for the session's
 * model can tell the reshape from the check, the inference and the prompt's own run
 * (tests/fixtures/shaper-test-provider.ts).
 */
const RESHAPE_MARK = "You are the Shaper's reshape.";

/**
 * The most words a reshape may use, however long the prompt: the second half of `min(3 x, 250)`.
 * This slice reshapes only prompts of 20 words or fewer, so the three-times bound is the one a
 * reshape can hit here; the 250 bound is kept for the wider reshapes later slices allow.
 */
const SHAPE_WORD_CAP = 250;

/** The reshape's word budget: three times the prompt's words, or 250, whichever is smaller. */
const reshapeCap = (prompt: string): number => Math.min(wordCount(prompt) * 3, SHAPE_WORD_CAP);

/** Which standing elements the session already fills, and which are the model's to place. */
type ShapePlan = { filled: ReadonlyArray<StandingElement>; toPlace: ReadonlyArray<StandingElement> };

/** Split a prompt's standing elements into the session's fills and the ones left to the model. */
function planOf(fills: ReadonlyArray<Fill>): ShapePlan {
	const filled = fills.map(({ element }) => element);

	return { filled, toPlace: STANDING_ELEMENTS.filter((element) => !filled.includes(element)) };
}

/**
 * What the Shaper asks the session's own model: reorganize one short prompt under the four
 * standing headers without changing what it asks for. The Boss's own words are the contract: every
 * word of the prompt moves into exactly one field, and nothing is added, rephrased or explained.
 * An element the session already fills keeps the session's words and is not the model's to answer.
 * The length cap is `min(3 x the prompt's words, 250)`, borrowed from Kiro's contract (pp-csw), so
 * the reshape cannot balloon past what the Boss asked for.
 */
const reshapeInstructions = (prompt: string, plan: ShapePlan): string => {
	const budget = reshapeCap(prompt);

	// The session's fills are not answered by the model: they are the session's own words, and the
	// Shaper keeps them rather than letting a reshape reword or drop them.
	const filledNote =
		plan.filled.length === 0
			? ""
			: `
These elements are already filled with words that are not yours to change: ${plan.filled.join(", ")}.
Answer only ${plan.toPlace.join(", ")}: the shape keeps the filled words as they stand.
`;

	return `${RESHAPE_MARK}
Reorganize one short typed prompt under its four standing elements, using the prompt's own words.
Do not change what the prompt asks for: add no requirement, step, edge case or value that the
prompt did not name, and leave every word of it in place.
${filledNote}
${ELEMENT_GUIDE}

Each word of the prompt appears in exactly one field, unchanged. Move whole clauses under the
element they serve; do not rephrase, shorten or explain them. The reshaped prompt, headers
included, may use at most ${budget} words: three times the prompt's ${wordCount(prompt)} words, or
${SHAPE_WORD_CAP}, whichever is smaller.

Answer with one JSON object and nothing else, one string per element you answer:

{${plan.toPlace.map((element) => `"${element}": "..."`).join(", ")}}`;
};

/** The four fields of a reshape, one per standing element. */
type ShapeFields = Record<StandingElement, string>;

/** The header each standing element is rendered under, in the order the Boss reads them. */
const SHAPE_HEADERS: Record<StandingElement, string> = {
	goal: "## Goal",
	context: "## Context",
	constraints: "## Constraints",
	"done-when": "## Done-when",
};

/**
 * The words the four headers add to `wordCount`: `##` and the element's name for each, read from
 * the headers themselves.
 */
const SHAPE_HEADER_WORDS = wordCount(Object.values(SHAPE_HEADERS).join(" "));

/**
 * Read the model's reshape as one string per element it was asked for, or `undefined` when it is not
 * that. A field that is absent or empty cannot carry the element it names, so the reshape is
 * unusable.
 */
function readShapeFields(
	reply: string,
	elements: ReadonlyArray<StandingElement>,
): Partial<ShapeFields> | undefined {
	const reported = readJsonObject(reply);

	if (reported === undefined) {return undefined;}

	const fields: Partial<ShapeFields> = {};

	for (const element of elements) {
		const text = reported[element];

		if (!isStringValue(text) || text.trim() === "") {return undefined;}

		fields[element] = text.trim();
	}

	return fields;
}

/** The shaped prompt the Boss reads: each field under its header, in the standing order. */
function renderShape(fields: ShapeFields): string {
	return STANDING_ELEMENTS.map((element) => `${SHAPE_HEADERS[element]}\n${fields[element]}`).join("\n\n");
}

/**
 * The words a text carries, lowercased and stripped of the punctuation around each word but not
 * inside it, in a stable order. A path or identifier stays one word, so the comparison notices when
 * one is dropped or invented.
 */
function wordsOf(text: string): Array<string> {
	return text
		.toLowerCase()
		.split(/\s+/)
		.map((word) => word.replaceAll(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""))
		.filter(Boolean)
		.sort();
}

/** Whether two texts carry the same words, each as often as the other. */
function sameWords(left: string, right: string): boolean {
	const a = wordsOf(left);
	const b = wordsOf(right);

	return a.length === b.length && a.every((word, index) => word === b[index]);
}

/** The request the reshape sends: its instructions, and the prompt as typed, with no conversation. */
function reshapeContext(prompt: string, plan: ShapePlan): Context {
	return {
		systemPrompt: reshapeInstructions(prompt, plan),
		messages: [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() }],
	};
}

/**
 * Whether the session's fills and the model's answers together carry every standing element, so the
 * shape can be rendered. The one place the partial record is proved complete, so no caller casts.
 */
function isCompleteShape(fields: Partial<ShapeFields>): fields is ShapeFields {
	return STANDING_ELEMENTS.every((element) => isStringValue(fields[element]));
}

/**
 * Ask the session's own model to reorganize one short prompt under the headers, with the elements
 * the session already fills kept as the session's words, and render the result. A missing model, a
 * failed call, a reply that does not carry a field for every element the model was asked for, a
 * reshape that changes the words it was given, or a reshape past the length cap answers `undefined`,
 * so the caller leaves the prompt to go on as typed.
 */
async function reshape(
	ctx: ExtensionContext,
	prompt: string,
	fills: ReadonlyArray<Fill>,
): Promise<string | undefined> {
	const plan = planOf(fills);
	const fields: Partial<ShapeFields> = {};

	for (const { element, words } of fills) {fields[element] = words;}

	// With every element filled from the session there is nothing for the model to place, and the
	// shape is the session's words alone.
	if (plan.toPlace.length > 0) {
		const reply = await askModel(ctx, reshapeContext(prompt, plan));
		const answered = reply === undefined ? undefined : readShapeFields(reply, plan.toPlace);

		if (answered === undefined) {return undefined;}

		Object.assign(fields, answered);
	}

	if (!isCompleteShape(fields)) {return undefined;}

	// The words are the contract: the fields together carry every word of the prompt and of the
	// session's fills, and no other, so a reshape cannot quietly add, drop or reword anything.
	const supplied = [prompt, ...fills.map(({ words }) => words)].join(" ");

	if (!sameWords(STANDING_ELEMENTS.map((element) => fields[element]).join(" "), supplied)) {return undefined;}

	const shaped = renderShape(fields);

	return wordCount(shaped) <= reshapeCap(prompt) ? shaped : undefined;
}

/** The key that puts the Boss's original words back in the editor after a reshape. */
const REVERT_KEY = "alt+r";

/** The notice after a reshape, naming the elements each source filled when any did. */
function shapeNotice(fills: ReadonlyArray<Fill>): string {
	const filled = FILL_SOURCES.flatMap((source) => {
		const elements = fills.flatMap((fill) => (fill.source === source ? [fill.element] : []));

		return elements.length === 0 ? [] : [`${elements.join(", ")} filled ${FILL_SOURCE_PHRASES[source]}`];
	});

	return `Shaper: shaped.${filled.length === 0 ? "" : ` ${filled.join("; ")}.`} ${REVERT_KEY} restores your words.`;
}

/** The facts a Correction log's record for a shape carries, before the record has an id. */
type ShapedPrompt = {
	original: string;
	shaped: string;
	/** Every standing element as the shape carries it, for the Correction log. */
	elements: ReadonlyArray<ElementState>;
	/** When the prompt arrived, ISO 8601, and how long the Shaper's run took to shape it. */
	time: string;
	durationMs: number;
};

/** A shaped prompt held for the Boss: the facts the log records, and when the shape reached the editor. */
type PendingShape = ShapedPrompt & {
	shapedAt: number;
	/**
	 * The id of the Correction log record written for the shape, or undefined when the log could not
	 * be written. It is a promise made before the shape reaches the editor, so a fate the Boss decides
	 * the instant he sees the shape waits for the record's id instead of being dropped.
	 */
	recorded: Promise<string | undefined>;
};

/** How a shaped prompt ended, as the Shaper's Correction log records it. */
type ShapeOutcome = "shaped" | ShapeFate;

/** The outcomes a shape's record can be followed by: the Boss's answer to the shape he was shown. */
type ShapeFate = "kept" | "reverted" | "edited";

/**
 * One shaped prompt as the Shaper's Correction log keeps it: the shape itself, the elements it
 * carries, and what came of it. The record carries the same fields as the Tweaker's Fixer record,
 * with the shaped text where the fixed text sits and the elements where the changes sit, because
 * the Spec shares the Correction log's record shape between the two products (pp-csw).
 */
type ShapeRecord = RepoFacts & {
	id: string;
	/** The shape this record reports on, for a kept, reverted or edited shape; absent on the shape itself. */
	shapeRecordId?: string;
	sessionId: string;
	model: string;
	thinkingLevel: string;
	original: string;
	time: string;
	/**
	 * How long the Shaper's run took, on the record for the shape itself; on a record for what became
	 * of it, how long the shape waited in the editor for the Boss's answer.
	 */
	durationMs: number;
	outcome: ShapeOutcome;
	shaped: string;
	elements: ReadonlyArray<ElementState>;
};

/** The repo a prompt was typed in, so a shape can be judged against the code as it was then. */
type RepoFacts = { repoPath: string; remote: string; commit: string };

/** The Shaper's Correction log's one file, outside every repo: under XDG_DATA_HOME, or ~/.local/share. */
function correctionLogPath(): string {
	const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");

	return join(dataHome, "pi-shaper", "corrections.jsonl");
}

/**
 * The repo's path, its first remote's URL and its current commit, asked of git in `cwd`. A folder
 * git does not know, or a repo with no remote, gives an empty field instead of a failure.
 */
async function repoFacts(pi: ExtensionAPI, cwd: string): Promise<RepoFacts> {
	const pathAndCommit = await pi.exec("git", ["rev-parse", "--show-toplevel", "HEAD"], { cwd });

	if (pathAndCommit.code !== 0) {return { repoPath: cwd, remote: "", commit: "" };}

	// One call answers both questions, one line each: the repo's top level, then HEAD.
	const [repoPath, commit = ""] = pathAndCommit.stdout.trim().split("\n");
	const remoteNames = await pi.exec("git", ["remote"], { cwd });
	const remoteName = remoteNames.stdout.split("\n").find((name) => name.trim().length > 0);

	if (remoteName === undefined) {return { repoPath, remote: "", commit };}

	const url = await pi.exec("git", ["remote", "get-url", remoteName.trim()], { cwd });

	return { repoPath, remote: url.code === 0 ? url.stdout.trim() : "", commit };
}

/**
 * Append one record to the Shaper's Correction log with the repo it was typed in filled in, and
 * answer whether it was written. The log is a study aid, so a log that cannot be made or written
 * is dropped: whatever the log does, the Boss's prompt still goes on.
 */
async function appendCorrectionRecord(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	record: Omit<ShapeRecord, keyof RepoFacts>,
): Promise<boolean> {
	try {
		const facts = await repoFacts(pi, ctx.cwd);
		const path = correctionLogPath();
		await mkdir(dirname(path), { recursive: true });
		await appendFile(path, `${JSON.stringify({ ...record, ...facts })}\n`, "utf8");

		return true;
	} catch {
		// A Correction log that cannot be written never stops or changes the Boss's prompt.
		return false;
	}
}

/** The session facts every Shaper record carries: its id, the model and the thinking level it ran at. */
function sessionFacts(ctx: ExtensionContext): SessionFacts {
	return {
		sessionId: ctx.sessionManager.getSessionId(),
		model: ctx.model === undefined ? "" : `${ctx.model.provider}/${ctx.model.id}`,
		thinkingLevel: ctx.thinkingLevel ?? "",
	};
}

/**
 * Append the record for a shape the Boss is about to see, and answer its id so the record that
 * says what became of it can link back. The record is started when the shape reaches the editor,
 * so a shape the Boss leaves there is still in the log.
 */
async function logShape(pi: ExtensionAPI, ctx: ExtensionContext, shape: ShapedPrompt): Promise<string | undefined> {
	const id = randomUUID();

	const written = await appendCorrectionRecord(pi, ctx, {
		id,
		...sessionFacts(ctx),
		original: shape.original,
		time: shape.time,
		durationMs: shape.durationMs,
		outcome: "shaped",
		shaped: shape.shaped,
		elements: shape.elements,
	});

	return written ? id : undefined;
}

/**
 * Append what came of a shape: the Boss accepted it, pressed the revert key, or sent an edit of it
 * from the same editor. The fate waits for the shape's own record, so a keypress the instant the
 * shape appears still links to it. A shape whose record was never written is not reported on again,
 * so the log is never left with a fate that links to a record it does not hold.
 */
async function logShapeFate(
	pi: ExtensionAPI,
	ctx: ExtensionContext,
	shape: PendingShape,
	outcome: ShapeFate,
	/** The words that went on in place of the shape: the Boss's edit, when there was one. */
	sent: string = shape.shaped,
): Promise<void> {
	const recordId = await shape.recorded;

	if (recordId === undefined) {return;}

	await appendCorrectionRecord(pi, ctx, {
		id: randomUUID(),
		shapeRecordId: recordId,
		...sessionFacts(ctx),
		original: shape.original,
		time: new Date().toISOString(),
		durationMs: Date.now() - shape.shapedAt,
		outcome,
		shaped: sent,
		elements: shape.elements,
	});
}

export default function shaper(pi: ExtensionAPI): void {
	/** The shape waiting in the editor for the Boss to accept, edit or revert, if any. */
	let pending: PendingShape | undefined;
	/** The original a revert put back in the editor: it goes on once, unshaped. */
	let revertedText: string | undefined;

	// The one-key revert: the Boss's own words go back in the editor, and the next Enter sends them
	// as typed. The shape is dropped, so nothing the Boss did not approve can follow the revert.
	pi.registerShortcut(REVERT_KEY, {
		description: "Shaper: restore the words you typed before the reshape",
		handler: async (ctx) => {
			const shape = pending;

			if (shape === undefined) {return;}

			ctx.ui.setEditorText(shape.original);
			revertedText = shape.original;
			pending = undefined;
			// The log learns what became of the shape after the Boss's own words are back, so a slow
			// log never delays the revert.
			await logShapeFate(pi, ctx, shape, "reverted");
		},
	});

	pi.on("input", async (event, ctx) => {
		// The run's start is the record's time: a log written after the model calls still says when the
		// Boss typed the prompt, and how long the Shaper took to answer it.
		const startedAt = Date.now();

		// Only the Boss's own typing is a typed prompt (GLOSSARY.md).
		if (event.source !== "interactive") {return { action: "continue" };}

		// Slash commands are pi's, not the Shaper's.
		if (event.text.startsWith("/")) {return { action: "continue" };}

		// A shape has to wait in an editor, and print and JSON modes have none: there the prompt goes
		// on unchecked, rather than being held back with nowhere to land.
		if (!ctx.hasUI) {return { action: "continue" };}

		// Shaping is opt-in and off by default, so a prompt is untouched unless the Boss turned it on.
		if (!shapingEnabled(pi.getSettings())) {return { action: "continue" };}

		// The Boss's own shaped text coming back from the editor goes on as it stands: accepting it is
		// the send, and it is never checked or shaped a second time.
		const shape = pending;
		const acceptedShape = shape !== undefined && shape.shaped === event.text;
		// A reverted original goes on once, exactly as the Boss typed it, without a second reshape.
		const revertedOriginal = revertedText !== undefined && revertedText === event.text;
		// Either way the held state has done its work; anything else is a new typed prompt, so a shape
		// left in the editor is no longer waiting.
		pending = undefined;
		revertedText = undefined;

		if (acceptedShape || revertedOriginal) {
			// Accepting the shape is the outcome the log is for: the Boss read the shape and kept it.
			if (acceptedShape && shape !== undefined) {await logShapeFate(pi, ctx, shape, "kept");}

			return { action: "continue" };
		}

		// A shape that comes back with different words was edited: a later study of the lift needs to
		// tell the Boss's correction apart from a shape he accepted and from one he left unsent. The
		// edited words go in the record, and the text goes on as a new typed prompt of its own.
		if (shape !== undefined) {await logShapeFate(pi, ctx, shape, "edited", event.text);}

		// A shape is text in the editor, which cannot carry the prompt's images, so a prompt with images
		// goes on as typed rather than losing them.
		if (event.images !== undefined && event.images.length > 0) {return { action: "continue" };}

		const report = await checkElements(ctx, event.text);

		if (report === undefined) {return { action: "continue" };}

		const absent = report.filter(({ present }) => !present).map(({ element }) => element);

		// A shape has to be short in this slice, so a long prompt's gaps get no inference: the reshape
		// could not carry a fill anywhere. Its elements are reported and it goes on as typed.
		if (!isShort(event.text)) {
			if (absent.length > 0) {ctx.ui.notify(thinPromptNotice(statesOf(report)), "info");}

			return { action: "continue" };
		}

		// The cascade's first step: the session fills what it knows, and the second sends every gap it can
		// place but not fill to the scout. What comes back is a fill; the Shaper itself never looks
		// anything up.
		const inferred = absent.length === 0 ? undefined : await inferAbsent(pi, ctx, event.text, absent);
		const states = await placeGaps(pi, ctx, event.text, statesOf(report, inferred?.decisions));

		// The last resort: what neither the session nor the scout could answer goes to the Boss as one
		// round of questions, and his answers fill their elements.
		const answered =
			inferred === undefined ? [...states] : await askRound(ctx, event.text, states, inferred.session.text);

		// A prompt that still has a gap is reported element by element and goes on as typed.
		if (answered.some(isGap)) {
			ctx.ui.notify(thinPromptNotice(answered), "info");

			return { action: "continue" };
		}

		const fills = fillsOf(answered);
		const shaped = await reshape(ctx, event.text, fills);

		if (shaped === undefined) {return { action: "continue" };}

		// The reshape waits in the editor for the Boss; returning handled keeps it from sending itself.
		const shapedAt = Date.now();

		const record: ShapedPrompt = {
			original: event.text,
			shaped,
			elements: answered,
			time: new Date(startedAt).toISOString(),
			durationMs: shapedAt - startedAt,
		};

		// The record starts before the editor shows the shape, so the Boss can decide its fate at once
		// and still have it logged; the handler waits for it so the shape is in the log when it ends.
		const shapeToShow: PendingShape = { ...record, shapedAt, recorded: logShape(pi, ctx, record) };
		pending = shapeToShow;
		ctx.ui.setEditorText(shaped);
		ctx.ui.notify(shapeNotice(fills), "info");
		await shapeToShow.recorded;

		return { action: "handled" };
	});
}
