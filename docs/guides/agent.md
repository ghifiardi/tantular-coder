# Coding agent (`bin/tantular`)

**Status:** experimental. Tested offline with scripted models only; no live model has been measured.

An interactive session that reads a repository and edits it with your approval. The `tantular-coder`
commands (`analyze`, `plan`, `propose`) are unchanged and stay read-only.

## Use

```sh
bin/tantular <folder>                                  # local model, profile tantular-latest
bin/tantular <folder> --profile tantular-cyber         # another local profile
bin/tantular --setup-hosted                            # save your own server's address, model, key
bin/tantular <folder> --hosted                         # use the model on that server
bin/tantular <folder> --helium --vertex-project <id>   # Gemini Helium: remote and billed
bin/tantular <folder> -g "Fix the failing date parser" # one task, then exit
```

Requires Node v22.17.0 exactly (the version the permission validator supports; set `TANTULAR_NODE` to
choose a binary), and Ollama for local models. To call it from anywhere, link it into a directory on
your `PATH`, for example `ln -s "$PWD/bin/tantular" /usr/local/bin/tantular`.

Each edit is shown as a diff: answer `y`, `n`, or type what to do instead. `/undo` reverts the last
change, `/auto` stops asking for ordinary edits, `/ask` turns that off, and Ctrl-C stops the current
task. `/quit` leaves at any time, even while it works. Other text typed while it works is ignored.

## Your own server (`--hosted`)

Works with a server that offers the Ollama API or an OpenAI-compatible API with tool calling (vLLM,
llama.cpp, gateways). Calls that such a server returns as text in the Qwen or Hermes format are read too. `--setup-hosted` lists the server's models and saves your choice in
`~/.tantular-coder/hosted.conf`; a key goes to the macOS keychain. The server always counts as remote, so
each session asks before sending code. Plain `http` is refused for internet addresses: use `https` or an
SSH tunnel, for example `ssh -N -L 11435:127.0.0.1:11434 <server>` and `http://127.0.0.1:11435`.

The server must allow the context the agent uses (32768 tokens; lower it with `--context-tokens`). With an
OpenAI-compatible server the agent cannot set this, and some silently cut longer requests. If the model
thinks at length before answering, try `--reasoning off`.

## What is enforced

- **Confinement.** The launcher starts Node with its permission model. The process may read its own
  installation and read and write the chosen folder and its session directory, nothing else, and it
  cannot start other programs. The agent refuses to run if the grants differ.
- **Approval** is bound to the exact file, original content and new content, and is used once. If the
  file changes while you decide, nothing is written.
- **Always asked, even with `/auto`:** CI files, dependency manifests, build scripts, agent and editor
  configuration, security-related paths and governance files.
- **Never accessible:** `.git`, secret files, git-ignored files, symbolic and hard links, anything
  outside the folder.
- **Its own installation.** The agent will not edit the copy of Tantular Coder it runs from. Use a
  second checkout to work on Tantular Coder itself.
- **Remote models** need a yes at the start of every session. Local models never fall back to them.
- **Evidence.** Every task writes a hash-chained log under `~/.tantular-coder/agent-sessions/`, checked
  with `tantular-coder verify-evidence <session>/task-0001`.

Limits per task: 30 steps, 60 tool calls, 30 minutes (including the time you take to answer), 4 MiB
read, 4096 output tokens per reply. These are higher than the read-only commands' caps.

## Limitations

- It cannot run commands or tests. It tells you which command to run.
- If the model repeats the same read four times in a row, the task stops.
- It cannot delete, rename or move files.
- A single edit or new file is limited to about 20 KB.
- `/undo` covers the current session only. Commit before you start.
- A later task sees a short digest of earlier ones, not the full conversation.
- A Google access token lasts about an hour and is fetched once, at the start. When it expires, start a
  new session.
- The Node permission model is defense in depth, not a sandbox.
