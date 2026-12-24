# Coding tasks

Two fixed sets of tasks that show how well a model works with the coding agent, and whether a change
to the agent made it better or worse. Run it with the model you want to score (macOS only):

```sh
bin/tantular --eval              # local model
bin/tantular --eval --hosted     # your own server
bin/tantular --eval-hard --hosted
```

- `tasks/`: 12 small JavaScript tasks. A quick check that model and agent work together.
- `hard/`: 12 tasks for telling good models apart: precise specifications, timing bugs, algorithms, speed, changes across
  a whole project, and a bug report that blames the wrong place. Four are in Python (skipped if the sandbox has no
  Python 3.9), and four have their goal in Indonesian.

Each task has a goal, the starting `files/`, a hidden `check.mjs`, and a `solution/` that proves
the check can be passed (`test/integration/evals.test.mjs`). The model works on throwaway copies.

Read the score with care: a set has 12 tasks, and one run each. A difference of one or two tasks between models can be
chance. Every rule that a check tests is written in the goal or the task's files, but the checks are strict: one
missed case fails the task. A test file that the model leaves behind fails a task only if the goal forbids other changes. The sets do not measure security, user interfaces or projects with thousands of files. Do not
use these tasks to train a model that you want to score with them.
