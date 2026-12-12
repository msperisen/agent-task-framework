# The Plans workspace

Status: built (2026-12-12), being tried. Code: `adapters/web/workspaces/plans/`.

## Why

Some plans have many tasks (fifty, a hundred). In the cockpit, and in its details, they are
a long tree: hard to get an overview, and hard to find when something was done; asking the
coordinator works, but takes time. The workspace is for that: one big plan at a time, its
shape at a glance, and what happened in it found by a word.

Tried and dropped on the way: the plan as one long document (where it stands, decisions,
every task with its outcome, documents): read once, not worked in; and tasks expanded in
place: the details show more.

## What it is

Three columns.

- **The index** (left, its width dragged, hidden from the rail): every plan of every known
  project, closed ones too (Open / Closed / All, `p`), one row each: title, project, state
  when not active, done of total, at work, what waits for you, last change. Filtered (`i`).
  Sorted by the column you pick; **nothing moves on its own**: a plan that changes keeps its
  place, a new one comes last. A dot: changed since you last read it. `J K`.
- **The plan** (middle). Its head: project, title, state, the tasks' states as one bar,
  where it stands (the coordinator's checkpoint, or why it was paused or closed; two lines,
  a click for all).
  - **Overview** (default): the task tree folded to its top-level parts. A part: its
    progress over its leaves (done of total, cancelled not counted), how many are at work,
    waiting, waiting for you. A leaf: who, `after T…`, its state, and what it came to on a
    second line (its summary when done, hand-in, question, last checkpoint). `l` / `h`
    unfold and fold (`h` on a task: to its part), `e` all. A state filter: All / Left (not
    done) / At work / Waiting (questions, reviews) / Done, with the parts above what it keeps.
  - **Timeline** (`t`): what happened, newest first, by day: tasks started, resumed, handed
    in, waiting, done, failed, cancelled (with their words), decisions, questions, warnings,
    checkpoints and other notes (the plan's and its tasks'), what tasks left (commits,
    branches, links). Not the raw log: no steps, no progress beats. 400 first, the rest on
    request.
  - **Search** (`/`, the third view): everything in the plan, full text, on a page of its
    own: a box, the sources with how many places each has (a click: that one only), the
    hits by source.
    - **Plan log:** every event (what was created, said, decided, asked and answered,
      handed in, done), by day, newest first: the event's words, its task, who wrote it.
    - **Documents:** its documents folder and the documents it lists in the project.
    - **Written files:** what its agents wrote outside the code (recorded by the harnesses,
      every version), under the path they wrote.
    - **Scratch:** its agents' temporary files.
    - **Run output:** what its builds, tests and commands printed, by task.
    A file matches when every term is in it (anywhere) or in its name; its lines with a word
    are shown (20 at most, with how many there are). An event matches when every term is in
    its words, its task or its writer. Any case; `"quotes"` for a phrase. `⏎` goes to the
    hits, `j k` through them; a hit opens on the right, a file at its line with the words
    marked, an event's task in the inspector. The hits shown stay while the next words are
    searched (no blank page between two keys); new words show every source again. A plan
    that changes does not search again on its own: the page says so, a click searches.
- **A shared plan** (docs/team-plans.md): its ⇄ chip in the index and the head (how many
  people, who shared it, its sync on hover, red while the sync fails: the cockpit's own).
  People are named as the cockpit names them (`atf.who`): `human` is the writer's person
  (Greg's answer is Greg's, not yours), another person's agent `w-t3 · greg`; a closed
  plan's people come with it (`atf.team`). What waits for you is yours alone, as in Needs
  you (another person's review is theirs). A task says who holds it (yours, Greg's,
  nobody's: open to take) where that differs from the part above it; two more filters, Mine
  and Nobody's (not held, not ended). Above the tasks, a **Team** section with what is open
  for the team: plan questions (for you, for someone, nobody's yet; who asked), conflicts
  (on which task, between whom), your tasks someone took over; yours first, with the accent
  edge. A row opens it as Needs you does (`atf.openNeed`: Answer, Take it, Drop, Settled,
  Seen). Nothing open: no section. The Timeline has the plan questions asked and answered
  (or dropped) and the conflicts.
- **The inspector** (right, its width dragged): the details docked in the workspace's
  column (`atf.inspector`), not sliding in: the plan picked, then the task under the cursor
  (`j k`, a click; in place of the one shown, no back step each), its row marked. Whatever
  the details open in this workspace (Needs you, the search) shows there. With less room
  than the index, 420px of plan and 380px of inspector, the details slide in as elsewhere.
- **Marks:** tasks and events newer than what you last read carry an accent edge; another
  plan picked or leaving counts as read. A change while you read is marked; the row you
  read stays at its place.

## How

- Its server part reads every plan in full (`GET index`: the rows, with what waits for you
  counted as in Needs you; `GET plan`: one plan, its tasks with notes, status changes and
  artifacts that are not runs; `GET find`: the Search. ripgrep, when installed, lists the
  plan's folder and keeps the files that hold every word, and takes the log's lines that may
  match; what matches (phrases, every term) and where is found in Node, which reads the
  files itself without rg. Files over 4 MB and binary ones are left out (not the log); 200
  files and 500 events at most, all counted).
- `plan.mjs`: rows, outcomes, a part's stats, the state filter, the timeline, the search,
  marks, the index's filter, sort and kept order; pure and tested.
- The frame: `atf.inspector(el)` docks the details in a workspace's column while it is
  shown (`drawer.js` `dock`); `atf.details()` / `atf.on('details')` say what they show;
  `atf.openTask` / `openPlan` take `{replace}`.
- Keys (in the workspace only): `j k` the cursor, `l h` unfold / fold, `e` all, `t`
  Overview / Timeline, `/` the Search, `i` filter the plans, `J K` plans, `p` open /
  closed / all.

## Later, if needed

- Dependencies drawn: what blocks what, the critical path.
- The workspace's place among the tabs (built-in workspaces are ordered by folder name: it
  comes after Kubernetes).
- The search over every plan (the index's filter): which plan was that in?
