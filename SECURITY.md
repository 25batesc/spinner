# Security

Spinner is a local app. The daemon, the agents and the stacks run on your machine, with
your rights. This page says how to report a problem, what counts as one, and what Spinner
does not protect.

## Report a problem

Open a private advisory: on https://github.com/25batesc/spinner, choose **Security**, then
**Report a vulnerability**. Only the maintainer, [@25batesc](https://github.com/25batesc),
reads it.

If the repository does not offer that button, open an issue that says only "security
report, please contact me". Do not put the details in the issue. The maintainer answers
there and gives you a private channel.

Say which version or commit you ran, what you did, and what happened. One person maintains
Spinner, so an answer can take some days.

## In scope

A report about one of these is a security report:

- **The daemon's API gate.** The daemon binds to `127.0.0.1`. It answers Spinner's own page
  and refuses a request from any other web page (`packages/daemon/src/gate.ts`,
  [docs/DAEMON_API.md](docs/DAEMON_API.md), "Who may call the daemon"). A web page that is
  not Spinner's and reaches a route or a WebSocket is a bug.
- **The artifact sandbox.** An HTML page that an agent wrote runs with an opaque origin.
  A page that calls the daemon API, or reads another session's files, is a bug.
- **The terminal.** A terminal is a shell with your rights, by design. A web page that is
  not Spinner's and opens a terminal, writes to one or reads one is a bug.
- **Plugin loading.** The daemon loads a plugin only from `plugins/<id>/` of its own
  checkout. A path that makes the daemon load code from another place is a bug.
- **Secrets.** A secret from `~/.spinner/env` or from the environment that reaches a log,
  a session file or a page is a bug.

## Not a boundary

Spinner does not protect against these, and a report about one is not a vulnerability:

- **Agents run with your rights.** An agent is a `pi` process started by the daemon. It
  can read and change any file that you can, and run any command. The worktree is where
  it works, not a sandbox. The rules that stop a lead from a push or a merge are a guard
  in the agent's tools, not a boundary.
- **Plugins run with the daemon's rights.** A plugin is code in the daemon and in the page.
  Read a plugin before you add it.
- **The gate is not a login.** A process on your machine can call the daemon's API.
- **A stack runs what its `spinner.yaml` says.** A project's spec starts containers and
  host commands as you.
