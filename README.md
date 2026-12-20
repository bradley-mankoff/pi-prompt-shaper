# pi-prompt-shaper

The Shaper is the `shape-prompt` skill: it lifts a rough prompt toward a consistent high-quality
shape when the Boss calls it, and does nothing otherwise. It reorganizes the prompt under Goal,
Context, Constraints and Done-when, fills what it can from the session and from lookups, shows the
result in a viewer at the right, and asks in the chat for what is left. It never corrects typos or
near-miss names, and it never touches a prompt the Boss did not hand it.

This repository is the Shaper's own home. It holds the skill in `shape-prompt/`, with its
`SKILL.md` and the script that does the plumbing, and it is installable as a pi package on the work
Mac and the personal Mac alike.

## How to call it

In pi, type:

```
/skill:shape-prompt <rough prompt>
```

In Claude Code, ask for the `shape-prompt` skill by name. Both agents then follow the same
`SKILL.md`.

What happens next:

1. The agent checks the rough prompt for the four standing elements (goal, context, constraints,
   done-when), with task-type extras where the type is evident: a bug carries
   observed-versus-expected, a feature carries acceptance criteria.
2. It fills absent elements from the session first (the conversation, the repo and branch, the
   project's notes, whatever the repo's issue tracker remembers), then from lookups with the read
   tools it has.
3. It writes the rough and shaped prompts to files and runs the script's `start` action with
   their paths: `start` writes the shaped prompt to a shape file, logs the use and opens the
   shape file in the viewer. Only paths reach the shell, so every character of a prompt stays as
   it stands.
4. It asks one numbered question in the chat for each element still open, each with a suggested
   answer. One word, `yes`, accepts every suggestion; the Boss can also answer by number, as
   `Q1: ...`.
5. Nothing starts until the Boss answers. On his reply the agent writes it to a file and runs
   `finish` with it; on `go` it works on the shape file as it stands then, saved edits included.
   If he asks for more shaping, the agent shapes again with his reply and runs `start` again for
   the new shape; the `finish` for the shown shape already ran.

The shape stays in proportion to the rough prompt: three times its words at most, and never more
than 250 words, headers included.

## The viewer

The viewer is the herdr-click-open plugin's opener, the one a Ctrl-click on a markdown file runs. It
draws the shape file rendered in a pane at the right of the agent's own herdr pane. Press `e` there
to edit the shape in micro; a save is redrawn, and the Boss's saved text is what `go` works on.

The script finds the plugin from herdr's own plugin list, not a fixed path. When the session is not
in a herdr pane, the plugin is missing, or the opener fails, the script says so and the agent prints
the shaped prompt in the chat instead. Writing the shape file and the use log never depends on the
viewer.

## The shape file and the use log

Both live outside every repo, in the user's data folder (`XDG_DATA_HOME` when it is set, else
`~/.local/share`), under `pi-prompt-shaper/`:

- `shapes/` holds one markdown file per use, named with the time and a random id so two uses never
  share one. The file holds the shaped prompt and nothing else, so the file as saved is the prompt.
- `use-log.jsonl` holds one record per line. A `start` record names the time, the folder, the repo
  and branch where there is one, the agent (pi or Claude Code, as far as the environment tells),
  the rough prompt, the shaped prompt and the shape file. A `finish` record names the time, the
  shape file, whether it was edited since `start` (with the edited text when it was), and the Boss's
  reply word for word.

The script calls no model. It sorts the Boss's reply into no kinds; it records what it can tell and
leaves the rest to a later study. A use log that cannot be written is reported and dropped, and
never stops the skill.

## Install

For pi, install the package:

```bash
pi install git:github.com/bradley-mankoff/pi-prompt-shaper
```

For Claude Code, clone this repo and link the skill folder into the shared skills folder:

```bash
ln -s /path/to/pi-prompt-shaper/shape-prompt ~/.agents/skills/shape-prompt
```

## Development

```bash
npm test
```

The tests drive the seam the Spec names: the script's command line. Each runs the script as the
skill's agent does, with arguments and a temporary data folder, and reads what it printed and the
files it left; it never imports the script's insides. The manifest test reads `package.json` and the
skill's frontmatter as pi and Claude Code read them. The commands `SKILL.md` shows are run under
`/bin/bash` with their values in files holding an apostrophe, an unbalanced `)`, a backslash, a
backtick, `$` and a double quote, and the shape file and use log are read back byte for byte. The
skill's own wording is checked by the writing-skills skill's checks, and by one shaping in each
agent.

## License

MIT. See [LICENSE](LICENSE).
