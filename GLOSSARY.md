# pi-prompt-shaper

The Shaper lifts a rough prompt toward a consistent high-quality shape when the Boss asks it to,
as a skill both pi and Claude Code can load, on the work Mac and the personal Mac alike.

## Language

**Shaper**:
The `shape-prompt` skill in this repo. It does nothing until the Boss calls it, with
`/skill:shape-prompt <rough prompt>` in pi or the same skill by name in Claude Code.
_Avoid_: rewriter, enhancer, prompterize, extension

**Rough prompt**:
The words the Boss hands the Shaper when he calls it, as he wrote them.
_Avoid_: typed prompt, thin prompt, user input

**Shaping**:
The Shaper's work on a rough prompt: checking the standing elements, filling the absent ones from
the session and from lookups, writing the result under headers to the shape file, and showing it
in the viewer. Nothing starts until the Boss answers.
_Avoid_: rewriting, enhancement

**Shaped prompt**:
A rough prompt after shaping, as the shape file holds it. When the Boss says go, the shape file as
it stands then, with any edits he saved, is the prompt the agent works on.
_Avoid_: rewritten prompt, improved prompt

**Shape file**:
The markdown file one shaping writes the shaped prompt to, outside every repo, which the viewer
shows and the Boss may edit.
_Avoid_: draft, temp file

**Viewer**:
The herdr-click-open plugin's opener, the one a Ctrl-click on a markdown file uses: it draws the
shape file rendered in a pane to the right, and `e` there opens it in micro, whose saved changes
are redrawn. Where herdr or the plugin is missing, the shaped prompt is printed in the chat instead.
_Avoid_: preview, editor pane

**Standing elements**:
The elements every rough prompt is checked for: goal, context, constraints and done-when, plus a
preservation clause (nothing the Boss did not name stays out). Task-type extras apply where the
type is evident: a bug carries observed-versus-expected, a feature carries acceptance criteria.
_Avoid_: template, rubric

**Questions**:
The numbered questions, each with a suggested answer, that the Shaper puts in the chat beside the
viewer for what neither the session nor a lookup could answer; one word, yes, accepts every
suggestion.
_Avoid_: interview, clarification, question round

**Use log**:
The one JSONL file on each Mac, outside every repo, where each use of the Shaper is recorded by a
short script with no model call: the time, the folder, the rough prompt, the shaped prompt, and on
the Boss's next reply whether the shape file was edited and that reply word for word. It sorts
nothing it cannot tell, so a later study can judge whether the Shaper is worth keeping.
_Avoid_: correction log, history, audit log, metrics
