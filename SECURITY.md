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
- **Accounts for previews.** The values of an account you enter for a project are kept in
  `<home>/accounts/<project>.json`, mode 600 in a directory of mode 700: your user can read
  them, and so can every program that runs as you. They are not encrypted. The daemon puts
  them in one place only, the sign-in page it serves on the app's own host, and never in an
  address. A value in a log, an event, a session file, an export or an answer of the API is
  a bug.
- **The sign-in address.** `/__spinner/login/<token>` is the one path the daemon answers
  for a host that is not its own. The token is 32 random bytes, good for one load within
  60 seconds, bound to one session and one service's host, and kept in memory. A request
  that gets the sign-in page without such a token, or any other route through a service's
  host, is a bug ([docs/DAEMON_API.md](docs/DAEMON_API.md), "Signing in to a session's
  previews").

- **The Skills page's writes.** The page changes two keys of pi's `settings.json` and
  moves or copies skill directories. A request that makes the daemon read, move or write a
  path outside pi's config directory, `~/.agents/skills`, a package's directory or
  Spinner's home is a bug. So is an add that runs a file of the skill, or follows a link
  that leaves the skill. So is a file's text from outside the skill, or through a link.
  An override that deletes the skill it replaces is a bug: that skill moves to
  `removed-skills`.

## Pictures an agent takes

A picture that an agent takes with `screenshot` can show personal data of a signed-in dev
app. Spinner keeps it in the session directory on your machine and uploads it nowhere; the
agent's model provider receives it, as it receives everything an agent reads.

## Not a boundary

Spinner does not protect against these, and a report about one is not a vulnerability:

- **A skill from the internet is instructions and scripts for an agent.** The Skills page
  shows a skill's `SKILL.md` and every file with its size before an add, marks the scripts,
  shows the text of each file you click, and pins the copy to one commit. It counts the
  scripts you opened and does not make you open them. It does not judge the scripts or the
  instructions, and it shows no file that is not text and only the first 256 KiB of a file. A skill can tell an agent to run its scripts, to read your files
  or to send them somewhere, and the agent has your rights. Read a skill as you read code,
  and add it only from an author you trust. A pi package can also carry extensions, which
  are code that runs inside pi: the page installs one only after you say you know that.
- **Agents run with your rights.** An agent is a `pi` process started by the daemon. It
  can read and change any file that you can, and run any command. The worktree is where
  it works, not a sandbox. The rules that stop a lead from a push or a merge are a guard
  in the agent's tools, not a boundary.
- **Plugins run with the daemon's rights.** A plugin is code in the daemon and in the page.
  Read a plugin before you add it.
- **A project's AWS profile is not a wall between accounts.** The AWS plugin starts a
  project's agents with that project's profile only and refuses the `aws` commands that
  name another, but an agent runs as your macOS user and can reach any profile whose
  sign-in is live. Sign out of the work profile while agents of a personal project run,
  and the reverse ([plugins/aws/README.md](plugins/aws/README.md), "The limit").
- **The gate is not a login.** A process on your machine can call the daemon's API.
- **An approval is not proof that a person answered.** A plugin can ask you to approve
  something, and the daemon takes one answer, once, through two routes. Those routes are
  behind the gate like every route, and an agent runs as your user. The pi extension
  refuses an agent's `bash` command that names one of them, which stops a mistake and a
  misled agent. It does not stop a script file, an interpreter, or a process that sets out
  to call the route. What limits such a process is what your credentials may do: for the
  AWS plugin, the rights of the project's profile.
- **A stack runs what its `spinner.yaml` says.** A project's spec starts containers and
  host commands as you.
- **An app sees the account you enter for it.** A project's `login` block names where the
  values are typed for you. The app's own pages, and so the code of the session's
  worktree, see them, as they do when you type them.
