# Why Spinner

This is the reason for Spinner, kept from the first README and checked against the app of
2026-12-01. The [README](../README.md) says what the app does. This page says why.

## The problem

An agent writes a well-described fix or feature for almost nothing. You review the plan and
correct it in a few places. What takes the day is the work after that, for each change:

1. Wait for the review bot on the pull request, and see when it posts.
2. Tell the agent to answer each bot comment.
3. Run the branch on your machine to see that it works.
4. Ask a peer for a review, and answer the peer's comments.
5. Approve, merge, and see that the change reached the base branch.

Each step is small. With four or more features in flight, the steps spread over agent
transcripts, pull requests, messages and branches. The usual answer is one browser window
per feature and one clone that you switch between branches to test. You lose tabs. The
clone is on the wrong branch. "What does this feature need from me now?" takes minutes to
answer.

Spinner removes these pains:

- **No one place knows the state of each change.** Which pull request waits on a bot,
  which has open comments, which failed its checks an hour ago.
- **The loop after the code is manual.** A person carries each message between systems
  that can talk to each other.
- **A local test between branches is slow.** One clone, ports that collide, seed data that
  drifts. Cookies ignore ports, so two branches on `localhost:3000` and `localhost:3001`
  log each other out.
- **Agents do not know about each other.** Two agents on one feature share no goal and no
  plan.

## The idea

- **Session.** One feature. It has an id, a session directory, agents, one worktree per
  repo, a stack and its pull requests. It replaces the browser window per feature.
- **Stack.** The repos and services that make the app work. Each session runs its own
  copy, at hostnames such as `admin.s17.localhost`.
- **Agent.** One [pi](https://pi.dev) process attached to a session, with its own chat and
  its own transcript. The lead agent takes your request and adds other agents.
- **Change.** One branch and its pull request in each repo it touches. A session holds
  several changes.
- **Mission doc.** `MISSION.md` in the session directory: the goal, the plan and the log.
  The agents and you read the same file.
- **Preview.** A running service of the session in the previews panel. You click through the
  feature beside the agent that built it.

## How Spinner differs

Good tools run coding agents in parallel git worktrees. They solve isolation: one agent,
one worktree. Spinner starts from the other end.

1. **The session is the unit, not the agent.** Several agents share one set of worktrees
   and one mission.
2. **It follows pull requests to the merge.** It reads checks, bot reviews and peer
   comments. The lead answers what it can. The list of sessions says when a session needs you.
3. **The whole stack runs for each session.** The frontends, the API and a seeded database
   run, not only the repo under edit.
4. **A feature can touch several repos.** A change carries one branch name across the
   repos it touches, with one pull request in each.
5. **Your pi setup carries over.** Each agent runs with your own pi configuration, so your
   login, your skills, your extensions and your `AGENTS.md` files apply.

## What Spinner is not

- Not a hosted service. The daemon, the agents and the stacks run on your machine.
- Not CI. It reads checks; it does not run them.
- Not a replacement for review. A peer still approves a pull request.
- Not an agent harness. It drives pi; it does not replace it.
- Not a sandbox. An agent runs with your rights.

## Where things live

- `~/.spinner/`: your sessions, your settings and your private project specs. It is never
  inside a repo. There is no database: a session is a directory of YAML, Markdown and
  JSONL.
- Your work repos: unchanged, apart from a `.spinner` symlink in each worktree. Spinner
  lists the link in the repo's `info/exclude`, so git never commits it.
- This repo: the code, the docs and `examples/sample-stack`. Git ignores `local/`, which
  holds private stack specs.
