# Coding agent (`bin/tantular`)

**Status:** experimental. Used on real projects by its author, with a local model, a server of his own and Gemini
Helium. The automated tests use scripted models only. Measure a model with the [coding tasks](#measuring-a-model) before
you rely on it.

An interactive session that reads a repository and edits it with your approval. The `tantular-coder`
commands (`analyze`, `plan`, `propose`) are unchanged and stay read-only.

## Use

```sh
bin/tantular setup                                     # first time: get a model that runs on this computer
bin/tantular <folder>                                  # the model from setup (else profile tantular-latest)
bin/tantular <folder> --profile tantular-cyber         # another local profile
bin/tantular --setup-hosted                            # save your own server's address, model, key
bin/tantular <folder> --hosted                         # use the model on that server
bin/tantular <folder> --helium --vertex-project <id>   # Gemini Helium: remote and billed
bin/tantular <folder> --carbon --vertex-project <id>   # Gemini 4 Carbon: the same; one small live test so far
bin/tantular <folder> -g "Fix the failing date parser" # one task, then exit
```

Requires Node v22.24.0 (or v22.17.0, which misses later security fixes): the permission validator is tested on exactly
these versions. `tantular setup` can get it for you, or set `TANTULAR_NODE` to choose a binary. Local models need Ollama. To call it from anywhere, link it into a directory on
your `PATH`, for example `ln -s "$PWD/bin/tantular" /usr/local/bin/tantular`.

The agent can edit, create, move and delete files. Each change is shown as a diff: answer `y`, `n`, or type what to do instead. `/undo` reverts the last
change, `/auto` stops asking for ordinary edits, `/ask` turns that off, and Ctrl-C stops the current
task. A task may have several lines if you paste them together; press Enter if the last line is still
waiting. Enter `/` commands one at a time. `/quit` leaves at any time, even while it works. Other text typed while it works is ignored.

## Project notes (`TANTULAR.md`)

A file named `TANTULAR.md` in the project's main folder tells the model what it should know in every task:
what the project is, where things are, which rules to follow. `/init` lets the model write a first version for
you to check. Keep it short; files over 8000 bytes are not used.

The notes are used only after you approve them, and again after every change, because anyone who can change
that file could otherwise steer the model. They cannot switch off approvals or the sandbox.

## Tests after every change (macOS)

Put a line like this in `TANTULAR.md`, or type `/test npm test` in a session:

```
Test command: `npm test`
```

You approve the command once per project. From then on the agent runs it before its first change and again
when it says it is done. If tests that passed before now fail, the output goes back to the model, up to three
times. If they already failed before, you are told and the model is not asked to repair them; for that, type
`fix the failing tests`. Changes to `TANTULAR.md` alone do not run the tests. Every repair is still shown to you for approval. `/test` runs the
tests now and `/test off` stops the automatic runs. The sandbox limits below apply to the tests too.

Approvals are remembered in the newest session folder and carried to the next session.

## Repairing failing tests (`/repair`, macOS)

```
/repair src/prices.js src/tax.js the total is wrong for an empty list
```

First come one to eight files that may hold the mistake, then what is wrong. You need a test command (`/test`) and a test that
fails because of the mistake; if your tests pass, nothing is sent to the model.

The agent numbers the lines of those files and asks the model to replace up to six of them. It tries each proposal in a copy
of the project and gives a failure back to the model, up to four proposals in all. When one passes, you see a diff of every
file. If you decline one, none is changed. After you approve them the tests run once more in your folder. `/undo` takes back
one file at a time.

What to know:

- You agree once, at the start, to run your tests against code that you have not read yet. It runs in the sandbox described
  under [Running commands](#running-commands-macos): no network, and no changes to your files.
- The copy leaves out `.git` and secret files. `node_modules`, `.venv`, `venv`, `vendor` and `target` are linked, not copied. A
  project whose tests need Git, or fail for another reason in a copy, cannot be repaired this way.
- It replaces whole lines. It cannot add files or make large changes: describe those as an ordinary task.
- Tests cannot be named as files to change. Lines with known secret formats are not sent.
- It asks the server to switch the model's thinking off, as in the measurement. Some servers ignore that. If the thinking then
  uses up the whole reply, the agent asks again with more room, and that does not count as a try.
- If nothing passes, you see why each try failed. Read those errors: sometimes the test is wrong and not the code.
- Passing tests show only what they cover, so read the diff.

## Setup

`tantular setup` gets Node.js and a local model ready. If your Node.js is not a version that Tantular Coder is verified
with, it offers to download that version from nodejs.org, checks it against the published SHA-256 list and keeps it in
`~/.tantular-coder/node`, for Tantular Coder only. Your own Node.js stays as it is, and approved commands such as your tests keep using it, unless
you have none or it lies in your home folder: then they use the one from setup. Then it checks [Ollama](https://ollama.com/download) (which you install
yourself) and the memory of your computer, suggests a model, asks before it downloads it, tries it once and
remembers it as the default. Tantular is Qwen 3.5 with its own instructions, not a newly trained model. The model runs on
your computer, so your code stays there. A small local model makes more mistakes than a large one: see
[Measuring a model](#measuring-a-model). For a folder that is called `setup`, type `tantular ./setup`.

## A second look

When the model says it is done and code has changed, the agent looks at the work again before you get the answer.
The second look starts with a fresh context: it gets your goal, the changes and the files, but not the reasoning or the
summary of the first attempt. It goes through the rules in the goal and in the comments, looks for forgotten places,
makes sure that nothing the code did before got lost, tries unusual input and repairs what is wrong. Problems in files
that your goal does not let it change are named in the answer. If it changes files and then stops before it is
finished, the task counts as stopped, not as done. If it changed code, that is checked once more. A task that stopped
halfway, for example because it used all its steps, goes on in the same way.

There are at most two such passes. Each has the limits of a task of its own, and you approve its edits and commands as
usual. It costs time and model use: `/check off` turns it off for the session, `--no-check` from the start. It finds
some mistakes, not all; it is the same model.

## Running commands (macOS)

The agent can ask to run a command, usually your tests, read the result and fix what fails. You see each
command first: `y` runs it, `a` runs it and stops asking about that exact command in this session, `n` or a
typed instruction declines it. `/auto` does not apply to commands. A command has five minutes; Ctrl-C stops it.

Commands run in the macOS sandbox. They cannot:

- use the network, including servers on this computer, so tests that open a local server fail;
- change your files: writing works only in `$TMPDIR`. Builds, formatters and installs therefore fail here;
  run them yourself;
- read other folders in `/Users` or `/Volumes`, or anything on the list of secret files that the agent itself
  may not read (`.env`, keys, `secrets/`, `.git` and more), so commands that need Git fail. Other files your
  `.gitignore` excludes can be read, because tests need `node_modules` and the like. Programs installed inside
  your home folder (for example with nvm or pyenv) do not run; instead of such a Node.js, commands use the one from
  `tantular setup`.

Your environment variables are not passed on. The output goes to the model, so with a remote model it leaves
your computer; known secret formats are removed first.

A separate helper runs the commands. When a session starts it tries to break each limit, and turns commands
off if the sandbox does not stop it. On other systems commands are off.

## Your own server (`--hosted`)

Works with a server that offers the Ollama API or an OpenAI-compatible API with tool calling (vLLM,
llama.cpp, gateways). Calls that such a server returns as text in the Qwen or Hermes format are read too. `--setup-hosted` lists the server's models and saves your choice in
`~/.tantular-coder/hosted.conf`; a key goes to the macOS keychain. The server always counts as remote, so
each session asks before sending code. Plain `http` is refused for internet addresses: use `https` or an
SSH tunnel, for example `ssh -N -L 11435:127.0.0.1:11434 <server>` and `http://127.0.0.1:11435`.

The server must allow the context the agent uses (32768 tokens; lower it with `--context-tokens`). With an
OpenAI-compatible server the agent cannot set this, and some silently cut longer requests. A model that
thinks needs room for it: if a task ends with `incomplete_reasoning_exhausted`, raise `--context-tokens`, if the
server allows that much, or try `--reasoning off`.

## Measuring a model

```sh
bin/tantular --eval              # local model
bin/tantular --eval --hosted     # your own server
bin/tantular --eval-hard --hosted
bin/tantular --eval-hard --hosted --no-check   # without the second look
```

This runs 12 small JavaScript tasks, or with `--eval-hard` 12 hard ones in JavaScript and Python, from
[`evals/`](../../evals/README.md) on throwaway copies, without
asking for each edit, and prints a score. It needs macOS, because a hidden check runs each result in the
sandbox. One run is a rough indication: a difference of one or two tasks can be chance.

## What is enforced

- **Confinement.** The launcher starts Node with its permission model. The process may read its own
  installation and read and write the chosen folder and its session directory, nothing else, and it
  cannot start other programs (on macOS a separate, sandboxing helper does that). The agent refuses to run if the grants differ.
- **Approval** is bound to the exact file, original content and new content, and is used once. If the
  file changes while you decide, nothing is written.
- **Always asked, even with `/auto`:** CI files, dependency manifests, build scripts, agent and editor
  configuration, `TANTULAR.md`, security-related paths and governance files, and every move or delete.
- **Never accessible:** `.git`, secret files, git-ignored files, symbolic and hard links, anything
  outside the folder.
- **Its own installation.** The agent will not edit the copy of Tantular Coder it runs from. Use a
  second checkout to work on Tantular Coder itself.
- **Remote models** need a yes at the start of every session. Local models never fall back to them.
- **Evidence.** Every task writes a hash-chained log under `~/.tantular-coder/agent-sessions/`, checked
  with `tantular-coder verify-evidence <session>/task-0001`.

Limits per pass (a task is one pass, plus up to two for the second look): 30 steps, 60 tool calls, 30 minutes (not counting the time you take to answer; one question waits at most 30 minutes), 4 MiB
read, and per reply the output that the context has left (4096 to 24576 tokens). These are higher than the read-only commands' caps.

## Limitations

- Commands run only on macOS, within the limits above. `sandbox-exec` is deprecated by Apple but still
  part of macOS; if it disappears, commands turn themselves off.
- If the model repeats the same read four times in a row, the task stops.
- It moves and deletes single files, not folders, and never overwrites a file by moving.
- Passing tests show only what the tests cover. Read the diffs.
- A single edit or new file is limited to about 20 KB.
- `/undo` covers the current session only. Commit before you start.
- A later task sees a short digest of earlier ones, not the full conversation.
- A Google access token lasts about an hour and is fetched once, at the start. When it expires, start a
  new session.
- The Node permission model is defense in depth, not a sandbox.
