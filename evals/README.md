# Coding tasks

A small, fixed set of tasks that shows how well a model works with the coding agent, and whether a change
to the agent made it better or worse. Run it with the model you want to score (macOS only):

```sh
bin/tantular --eval              # local model
bin/tantular --eval --hosted     # your own server
```

Each task in `tasks/` has a goal, the starting `files/`, a hidden `check.mjs`, and a `solution/` that proves
the check can be passed (`test/integration/evals.test.mjs`). The model works on throwaway copies.

Read the score with care: these are 12 small JavaScript tasks and one run each. A difference of one or two
tasks between models can be chance. The set does not measure large projects, other languages or security.
