---
name: shape-prompt
description: "Use when the Boss asks to shape a rough prompt before work starts, in pi as /skill:shape-prompt followed by the rough prompt, or by name in Claude Code."
---

# Shape prompt

Turn a rough prompt into a shaped prompt the agent can work from: the Boss's words under Goal,
Context, Constraints and Done-when, with what the session and lookups know filled in. The skill
does nothing until the Boss calls it, and nothing starts until he answers.

## When to use

The Boss calls it with `/skill:shape-prompt <rough prompt>` in pi, or names the shape-prompt skill
in Claude Code. Use it only then: never shape a prompt he did not hand you.

## What the shaped prompt carries

Check every rough prompt for the standing elements:

- **Goal**: what the Boss wants done.
- **Context**: the situation that aims the work: the repo or file, the error or behaviour, the
  branch, or the conversation the prompt belongs to.
- **Constraints**: what the work must respect: what must not change, what to avoid, and limits on
  scope, technology or style.
- **Done-when**: how anyone can tell the work is finished: the check that passes, the behaviour
  that changes, or the artifact that exists.

Task-type extras apply where the type is evident: a bug carries observed-versus-expected, a feature
carries acceptance criteria.

Keep the preservation clause: nothing the Boss did not name stays out. Add no requirement, step,
edge case or value he did not name, beyond what the session or a lookup shows him the answer to.

Keep the shape in proportion to the rough prompt: within three times its words, and at most 250
words, headers included.

## Steps

1. **Check the standing elements.** Read the rough prompt and mark which of the four it already
   carries in its own words.
2. **Fill from the session first.** Look for each absent element in what the session already
   knows: the conversation so far, the repository and branch, the project's notes, and whatever
   the repo's own issue tracker remembers. Then look up what is still missing with the read tools
   you have (grep, file reads, git, a web search where one exists). Ask only for what neither can
   answer.
3. **Write the shape.** Reorganize the prompt under the four headers, keeping every word the Boss
   wrote and moving whole clauses under the element they serve. Add the fills you found, each as
   its source states it, and leave an element open when nothing fills it.
4. **Run start** with the rough prompt and the shape, each in a file. Write the rough prompt to
   one file and the shaped prompt to another with your file-writing tool, each exactly as it
   stands, then run:

   ```bash
   node "<the folder holding this SKILL.md>/scripts/shape-prompt.mjs" start \
     --rough-file "<the file holding the rough prompt>" \
     --shaped-file "<the file holding the shaped prompt>"
   ```

   Only the files' paths reach the shell, so an apostrophe, a backtick, a `$` or a quote in either
   prompt arrives as it stands. Put the files in a new folder of your own for this shaping, in the
   system's temporary folder, named with the time and a random id, such as
   `/tmp/shape-prompt-20261220T201530-a1b2c3/rough.txt` and `.../shaped.txt`: two shapings at once
   never share a file, and your file-writing tool never meets a file it has not read.

   It writes the shape file, logs the use, and opens the shape file in the viewer at the right. It
   prints the shape file's path, then a line saying whether the viewer opened. Read that line.
5. **Show it.** When the viewer opened, the Boss reads the shape there: he presses `e` to edit it
   in micro, and a saved change is redrawn. When it did not open, print the shaped prompt in the
   chat instead, word for word.
6. **Ask the rest.** For each element still open, ask one numbered question in the chat, each with
   the answer you suggest, in this form:

   ```
   ❓ **Q1** - **Context**

   Where should the fix go?

   ➡️ src/login.ts
   ```

   Say that one word, yes, accepts every suggestion, and that he can also answer by number, as
   `Q1: ...`.
7. **Stop.** Start nothing until the Boss answers: no tool that changes anything, and no work on
   the prompt's task.
8. **Run finish on his reply**, with the reply in a file. Write his reply to a file word for word
   first, then run:

   ```bash
   node "<the folder holding this SKILL.md>/scripts/shape-prompt.mjs" finish \
     --shape-file "<the shape file's path>" \
     --reply-file "<the file holding the Boss's reply>"
   ```

9. **Then follow his reply.** On go, work on the shape file as it stands then: read it again,
   because his saved edits are the prompt. When he answers the questions or asks for more shaping,
   shape again with his reply and run start again for the new shape: step 8 already ran finish
   for the shown shape, so run no second finish for it.

When start prints no shape file's path, the data folder could not be written: print the shaped
prompt in the chat and carry on without finish, since there is no shape file to compare.
