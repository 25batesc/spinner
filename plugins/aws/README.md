# The AWS plugin

`@spinner/plugin-aws` ties a project to one AWS CLI profile of this Mac. Spinner checks
the machine, and the project's agents reach AWS through that profile only. It is a plugin
([docs/PLUGINS.md](../../docs/PLUGINS.md)), and it ships switched off. Switch it on in
Settings › Integrations.

**This is the first step.** Nothing in it creates or changes a cloud resource. The plan,
the apply and the database are not built yet. See "Not built yet".

## Why a profile per project

The operator, 2026-12-04:

> since people use aws for work on the same computer, we will need to be very careful and
> clear with how aws is being access and make sure we are only accessing the account
> authorized in the spinner app.

> ok wait - we can tie each project to a profile, that way i can use my work profile for
> my work projects and my personal profile for my personal work, that is a better solution.

So a work project uses the work profile, and a personal project uses the personal one.
Two projects can use two accounts. A project with no binding gets no AWS access.

## What Spinner keeps

A binding is the profile's name, the 12-digit account id you confirmed, the identity at
that moment, a region, and the time. With an agents' profile it holds that one's name and
identity too. It is in the plugin's store, `<home>/plugins/aws/state.json`, a file only
your user can read. The document states its version (`1`).

- **Spinner stores no AWS credential.** The sign-in stays with the AWS CLI. The section
  has no field for a key.
- **The binding is per machine.** It is in no project file and in no export. A coworker
  binds a profile of his own.

## Bind a project

Open the project's page. The section `AWS` has one of three faces.

1. **The CLI is not installed.** One line, and how to install it. Restart Spinner after.
2. **Not bound.** Press `Bind a profile`. Spinner lists the profiles that
   `aws configure list-profiles` prints. Choose one. Spinner runs
   `aws sts get-caller-identity --profile <name> --output json` and shows the profile, the
   account id and the identity. It shows the region of the profile, which you can change.
   Nothing is bound yet. Press `Use account <id> for <project>`. Spinner asks AWS again and
   stores the binding only when the account is still the one on the button.
3. **Bound.** The profile, the account id, the identity, the region and the state of the
   sign-in. `Change` chooses another profile the same way. `Unbind` removes the binding
   after one more press that names the profile and the account.

Every screen that acts shows the profile and the account id.

### A read-only profile for agents

With one profile, an agent's `aws` can change what that profile can change. The guard
below refuses it, but a guard is not a boundary. `Add a read-only profile for agents`
names a second profile for the project's agents. AWS then enforces the limit.

- It must be in the same account. Another account is refused with both ids shown.
- Spinner cannot see what a profile may do. Choose one whose role only reads.
- The section says which case holds: `Agents use <profile> (read-only).` or `Agents use
  the same profile as Spinner: what they may change is what this profile may change.`

## The account check

Wherever the plugin is about to use a profile, it first asks AWS who the profile is. It
compares the account with the one you confirmed. One function does this
(`daemon/account.ts`): the section, the check lines, the confirm of a bind and the
agents' profile all call it.

A profile that answers with another account is refused: `The profile <name> is now in
account <b>. This project was bound to <a>.` The project's agents then get no AWS until
you bind it again. The check runs when the section or the check of the machine is read.
It does not run at each start of an agent: a start must not wait for the network.

## This machine

A bound project has these lines in `This machine` and in `spinner project check`:

| Line | It is ok when |
|---|---|
| `aws.cli` | `aws --version` answers |
| `aws.profile` | the profile is in `aws configure list-profiles` |
| `aws.sign-in` | `sts get-caller-identity` answers for the profile |
| `aws.account` | the account it answers is the bound one |
| `aws.agents-profile`, `aws.agents-sign-in`, `aws.agents-account` | the same, for the agents' profile |

An ended sign-in of an IAM Identity Center profile has a fix: `aws sso login --profile
<name>`. It runs as a job and opens the sign-in page in your browser. The plugin reads
`sso_session` and `sso_start_url` with `aws configure get` to know such a profile. Another
kind of profile has a help sentence and no fix.

A project that is not bound has one line, `aws.binding`: `not bound`. It is not a failure.

## What an agent gets

The plugin sets the variables at each start of an agent, from the daemon's own
environment. This holds for the lead and each worker, and for a resume and a restore.

| Case | The agent's `AWS_*` variables |
|---|---|
| The project is bound | Every inherited `AWS_*` variable is removed. `AWS_PROFILE` is the project's profile. `AWS_REGION` and `AWS_DEFAULT_REGION` are the region. |
| Bound, with an agents' profile | The same, and `AWS_PROFILE` is the agents' profile. |
| Not bound, and a session with no project | Every inherited `AWS_*` variable is removed. `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` name one empty file, `<home>/plugins/aws/empty-config`. `AWS_EC2_METADATA_DISABLED` is `true`. So `aws` finds no profile and no `[default]`. |
| The plugin is off | Nothing changes. The agent has what the daemon has. |

- The removal matters. A key in the daemon's environment would win over a profile.
- The daemon removes at most 64 names for one plugin. The names that carry a credential
  go first.
- `AWS_CA_BUNDLE` and other `AWS_*` settings of your shell are removed too. Put such a
  setting in the profile.
- **The Terminal panel's shell is your own shell.** The plugin does not touch it. It has
  the variables your daemon has.

An agent of a bound project also reads four prompt lines. The profile and the region are
set. AWS is read-only for the agent. It must never print or read a secret's value. A
change goes through a plan you approve. The lines are 397 characters for the profile
`personal` in `us-east-1`. Settings shows them, with their size, under the plugin's row. An agent of
another session gets no line.

## The guard

The pi extension asks the plugin about each `bash` command of an agent that holds the
word `aws` or an `AWS_` name. Other commands pay nothing.

| The command | Verdict |
|---|---|
| A read: `describe-*`, `list-*`, `get-*`, `lookup-*`, `filter-*`, `wait`, `tail`, `help`, `s3 ls`, `sts get-caller-identity` | runs |
| `aws configure list`, `list-profiles`, `get <setting>`; `aws --version` | runs |
| A command that only mentions AWS: `echo "aws s3 rm"`, `grep aws`, `echo $AWS_PROFILE` | runs |
| Any other `aws configure`, and `export-credentials` | refused by name |
| `aws configure get` of a setting whose name holds `secret` or `token` | refused by name |
| `aws sso …` | refused by name |
| `secretsmanager get-secret-value`, and a `get-*` that answers a token, a password or credentials | refused by name |
| `ssm get-parameter*` with `--with-decryption`; `ssm start-session` | refused by name |
| `--profile <name>` that is not the profile this project's agents use | refused by name |
| A command that sets, exports or unsets an `AWS_*` variable | refused by name |
| Every other `aws` command | `A change to AWS goes through a plan the operator approves. That step is not built yet: say what you would change and stop.` |
| In a project that is not bound: every `aws` command that needs credentials | `This project is not bound to an AWS profile. The operator binds one on the project's page.` |

The guard reads `;`, `&&`, `|`, a newline, quotes, `$( … )` and backticks. It follows
`bash -c "…"`, `sh -c "…"` and `eval`. It looks past `env`, `sudo`, `xargs`, `timeout`
and the like in front of `aws`.

### The limit

**The guard stops a mistake and a misled agent. It is not a boundary.** An agent runs as
the same macOS user as you. The guard reads the command line of the `bash` tool and
nothing else. These pass it:

- a script file that calls `aws`, or that sets `AWS_PROFILE` inside itself;
- an SDK: Python with boto3, Node with the AWS SDK, Terraform, the CDK;
- an alias, a shell function, a symlink or a copy of `aws` under another name;
- a command line put together at run time: `a=aws; $a s3 rm …`, `$(echo aws) …`, base64;
- `python -m awscli`;
- a file an agent writes with its `write` tool and runs later.

An agent that passes it can use any profile of this Mac whose sign-in is live. So:

- **Sign out of the work profile while agents of a personal project run, and the
  reverse.** `aws sso logout` ends an Identity Center sign-in.
- Give the project a read-only profile for its agents. Then AWS, not Spinner, says no.
- A hard wall on one Mac needs a second macOS user or a sandbox for agents. That is not
  built.

Two more limits of this step:

- If the plugin's hook fails at a start, the agent starts with the daemon's environment.
  The plugin's row in Settings says so. This is the seam's rule.
- An agent's extension gets the guard's trigger with the session's view. An agent that
  never got a view has no guard.

## Settings

The plugin's row says if the CLI was found and how many projects are bound. Under it is
what the plugin added to the last agent: names, never a value, and the prompt lines. Then
comes each bound project with its profile and account id.

## Not built yet

- A plan and its approval. Every change to AWS is to go through an infrastructure file
  and a plan you approve.
- The apply, and Spinner's own jobs with the project's profile.
- The database, its secret and its migrations.
- A block in `spinner.yaml`, a tool for agents, a notice to a session.

## What was checked against AWS's documentation

Read on 2026-12-04, in the AWS CLI user guide for version 2:

| Fact | Page |
|---|---|
| Environment variables take precedence over every profile source. | "Configuring settings for the AWS CLI", section "Configuration and credentials precedence" |
| `AWS_ACCESS_KEY_ID` overrides the profile's key. `AWS_PROFILE` names the profile. `AWS_REGION` overrides `AWS_DEFAULT_REGION` and the profile's region. | "Environment variables to configure the AWS CLI" |
| `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` are the locations of the two files; the defaults are `~/.aws/config` and `~/.aws/credentials`. `AWS_EC2_METADATA_DISABLED` stops requests to IMDS. | the same page |
| `aws configure list-profiles`, `aws configure get`, `sso_session`, `sso_start_url`. | "Configuration and credential file settings" |
| `aws sso login --profile <name>` opens the browser and caches the sign-in. | "Configuring IAM Identity Center authentication with the AWS CLI" |

From memory, and not checked against a real `aws`:

- The CLI's exact words for an ended sign-in. The plugin shows the CLI's own last line
  either way. A message it does not know reads as `Could not check`, without the fix.
- The CLI's message when both files are empty.
- That `configure export-credentials` prints credentials, and which `get-*` operations
  answer a secret. The list is a pattern on the name.

## Tests

No test calls AWS. `test/fake-aws.ts` is a stand-in for the `aws` command. A test puts it
first on the plugin's `PATH`. It answers from a scenario file: two accounts, an ended
sign-in, a refusal. It records each call with its arguments and the `AWS_*` variables it
saw. So the tests assert that no call ran without `--profile` and that no call for one
project named another project's profile. The agent's variables are read from the fake
pi's own process. The error texts of the stand-in are written from memory, not recorded.

```sh
pnpm --filter @spinner/plugin-aws test
```

`fixture/index.ts` is the plugin on the UI's fixture server. `POST
/projects/<name>/aws/fixture/scenario` with `{ "scenario": "expired" }` switches the
fixture's machine: `ready`, `no-cli`, `expired`, `mismatch`.
