# Writing rules

A subset of ASD-STE100 for Spinner's docs, briefs, run sheets, system-prompt sections and tool descriptions. The reason is practical. Agents read the briefs every turn. Contributors turn the protocol into code. An ambiguous sentence costs on every run.

`python3 tools/doc-metrics.py --fail` checks rule 1 for briefs and run sheets. `python3 tools/check-glossary.py README.md docs/*.md` checks the banned phrases of rule 7. A person checks the rest.

## Rules

1. Keep sentences short. Procedures: 20 words. Descriptions: 25 words.
2. Write one instruction per sentence. Do not chain instructions with semicolons.
3. Use the imperative for instructions: "Read", "Update", "Do not". Use the simple present for descriptions.
4. Use the active voice. Name the actor: the daemon, the extension, the agent, you.
5. Do not use "-ing" verb forms. Stage names (*fixing*, *approving*) are names, not verbs. Write them in italics or code font.
6. Use one word for one thing. The glossary below is the dictionary. Add a term to the glossary before you use it in a doc.
7. Do not use synonyms for a glossary term. Not "env" or "environment" for *stack*. Not "status" for *stage*.
8. Use a vertical list for more than three items.
9. Put a warning before the step it protects, as its own sentence. Start it with "Do not" or "Make sure".
10. Do not use the words in the left column below. Use the right column.
11. Keep the articles. Write "the daemon", not "daemon".
12. Write a paragraph about one topic, with at most six sentences.
13. A tracked file names no customer, employer, private repo, person or vendor project. Write "the operator's project" or use the fictional *acme* names. A product name (Supabase, Doppler, Traefik) is allowed in a recipe about that product. Private names and values live under `local/`.

| Do not use | Use |
|---|---|
| via | through, with |
| whether | if |
| may, should, shall | can, must |
| prior to | before |
| in order to | to |
| leverage, utilize | use |
| ensure | make sure |
| as well as | and |

## Document types

| Type | Files | Rules that apply |
|---|---|---|
| Procedure | `BRIEF.md`, `RUN.md`, the protocol's rule lists and command list, system-prompt sections, tool descriptions | All, with the 20-word limit |
| Description | `SESSION_PROTOCOL.md` narrative, `ARCHITECTURE.md`, `STACK_SPEC.md`, mission Goal and Contracts | All, with the 25-word limit |
| README | `README.md` | Rules 4, 6, 7, 10. Longer sentences are permitted in the opening |

## Glossary

One meaning each. The operator, 2026-12-04: "we are using vocab intentionally to describe only one thing."

Capitalize only file names, section names and a name as a screen shows it (Home, Run).

Four nouns carry the domain. A **project** owns a **stack spec**. A **stack** runs from one. A **session** owns the work and at most one stack. `ARCHITECTURE.md`, "Project, stack spec, stack, session", says who owns what.

| Term | Meaning | Not |
|---|---|---|
| **address** | The URL of one service of a stack: `http://web.pricing-evals.atlas.localhost`. | "URL" or "hostname" for it in the UI; the hash of the window (the window's address) |
| **agent** | One coding-agent process attached to a session. | "thread", "worker", "bot" (a bot is a GitHub review bot) |
| **board** | The pipeline board: every session with its stage and `needs_human`. `spinner board`. | the roster |
| **brief** | `BRIEF.md`: what one agent owns and must do. | "prompt" |
| **build** | A built version of Spinner. `New build · reload`. | what an agent makes (a **change**) |
| **change** | Spinner's unit of work on one branch. | "PR", "pull request" (GitHub's object for it) |
| **change group** | The changes of one session that ship together: one head in the PRs panel. | "group" alone, which is a set of tabs |
| **cloud stack** | One CloudFormation stack. | "stack": the name is never shortened |
| **context file** | An `AGENTS.md` or `CLAUDE.md` that a harness reads from a directory. | "rules", "memory" |
| **context chain** | The context files an agent sees, from user level down to its working directory. | |
| **environment** | One hosted copy of a project: `prod`, `staging`. | a stack; "env" |
| **fixer** | The agent role that works through threads. | "reviewer" |
| **glyph** | The drawing of a control. | "icon"; a mark, which shows a state |
| **group** | A set of tabs in the dock. | "pane", "tab group"; a change group |
| **Home** | The start screen. | the home directory |
| **home directory** | `~/.spinner`, or the directory `SPINNER_HOME` names. | "home" alone in a doc (an identifier in code keeps its name) |
| **inbox** | The message directory of a session. | |
| **machine** | The computer Spinner runs on: `This machine`, `machine 9.8 / 32 GB`. | a machine mark |
| **machine mark** | A mark of the family: blade, gear, press, conveyor, stack plates. | "icon"; "machine" alone |
| **mark** | A drawing that shows a state. | "icon" for the mark of a state |
| **mission doc** | `MISSION.md`. | "plan", "spec" |
| **operator** | The person who runs the sessions. In docs, "you". In session files, by name. | "human" (a human thread is a thread written by a person, not a bot), "user", "orchestrator" |
| **page** | What fills the work area in place of a session: Projects, Settings. | "tab", "pane" |
| **panel** | A thing in the dock: Agents, PRs, Services. | "pane" |
| **pipeline** | The stages from *planned* to *closed*. | "workflow" (a Temporal workflow is a workflow) |
| **post** | The Slack message that asks for peer review. `spinner post`. `slack_post`. | "Slack thread", "review request" |
| **preview** | A running service of a session, shown in the previews panel. | "preview window", "preview pane", "frame", "iframe" (the implementation) |
| **process** | The daemon-observed state of an agent process: `running`, `idle`, `exited`. | the agent's own report, which is its roster row |
| **project** | A codebase the operator comes back to: repos, stack spec, accounts, `requires`, pipeline, cloud binding. It has many sessions. | a project of another product (a tracker's, Doppler's), which always carries its owner's name |
| **project library** | A view over one folder of lasting project knowledge: a repo folder, or a private folder in the home directory. | session work (`artifacts/`), or a separate store |
| **pull request** | GitHub's object for a change. | "PR" in the prose of a doc (the panel's label `PRs` stays) |
| **restart** | Stop the daemon and start it again. `spinner daemon restart`. | for a stack (spin down, then spin up) |
| **roster** | The per-agent table in the mission doc: Owns, Doing, Blocked?, Updated. | "board" |
| **Run** | The control that starts a session. | for a stack (spin up) |
| **Running** | The state of an agent at work. | a stack that is up |
| **session** | The unit of work. | "task", "ticket", "workspace"; "pi session" (say "pi transcript"), a sign-in, a shell |
| **session directory** | The directory of one session under `~/.spinner/sessions/`. | "session dir", "workspace" |
| **setup** | The setup steps of a session: the installs that run beside the lead. | "set up a project" for the making of one ("create a project") |
| **short name** | The session's name in its addresses, given once. | "slug" (the session directory's), "title", "alias" |
| **skill** | A pi skill: a directory with a `SKILL.md`, loaded from user, project or session scope. | "plugin" (an extension is an extension) |
| **spin up**, **spin down** | Start and stop a stack. Nothing else spins. | "start", "stop", "run" for a stack |
| **Spinner** | The product. | the daemon ("the daemon"); the lead agent in a doc ("the lead"; its name on screen stays Spinner) |
| **stack** | The running instance of one stack spec for one session. | the stack spec; a cloud stack; "environment", "env", "sandbox" |
| **stack spec** | The text that says what must run: `spinner.yaml`. A project owns it, or one session. | "stack", "config", "the project file" when the running thing or the project is meant |
| **stage** | The pipeline position of a session, derived by the daemon. | "status", "state", "phase" |
| **state** | A daemon-observed fact: PR state, stack service state. | the pipeline position |
| **tab** | The label of a panel in a group. | a page (Projects is a page) |
| **thread** | A GitHub review thread. `threads/`, `thread_*` tools. | a Slack thread, an agent transcript |
| **variable** | A process environment variable. | "env", "env var" |
| **verify** | The operator's local-test tick. `spinner verify`. | "test", "QA", "sign-off" |
| **worktree** | A git worktree of one repo inside a session. | "checkout", "clone" |

### Banned phrases

`python3 tools/check-glossary.py README.md docs/*.md` holds a part of the "Not" column. It fails a doc whose prose has one of these phrases. It skips code, a link's target and words in double quotes.

| Phrase | Write |
|---|---|
| "pane", "panes" | panel, group, page |
| "tab group" | group |
| "preview window" | preview |
| "set up a project" | create a project |
| "pi session" | pi transcript, pi process |
| "session dir" | session directory |
| "env var" | variable |
| "start the stack", "starts the stack", "stop the stack", "stops the stack" | spin up the stack, spin down the stack |

A word with a right use is not in the check: "home", "build", "stack", "env", "icon", "PR", "environment", "machine". A person checks those.
