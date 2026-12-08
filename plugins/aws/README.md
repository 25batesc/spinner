# The AWS plugin

`@spinner/plugin-aws` ties a project to one AWS CLI profile of this Mac. Spinner checks
the machine, and the project's agents reach AWS through that profile only. A change to the
cloud is a plan of the project's infrastructure file. You read the plan and approve it, and
then Spinner applies it. It is a plugin ([docs/PLUGINS.md](../../docs/PLUGINS.md)), and it
ships switched off. Switch it on in Settings › Integrations.

**Three steps are built.** Step 1 binds a project to a profile. Step 2 is plan and apply
over CloudFormation change sets. Step 3 shows what matters for the project in the account,
in a session's Services panel, and changes nothing. See "Not built yet" for the rest.

**No command of this plugin was run against a real AWS account.** Every test uses a
stand-in `aws`. The option names and the template rules were read in AWS's public
documentation; "What was checked against AWS's documentation" lists the pages and what
stays from memory. Try a first plan on an unprotected environment in an account of your own.
What the plugin knows of `aws login` is the exception: it was seen on the operator's Mac on
2026-12-06, with AWS CLI 2.43.3. "A sign-in that ended" says what was seen.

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
that moment, the kind of its sign-in, a region, and the time. With an agents' profile it
holds that one's name, identity and kind too. It is in the plugin's store,
`<home>/plugins/aws/state.json`, a file only your user can read. The same document holds
the last 20 plans, what was last read of each environment, the last answer of "What
is live" for at most 8 projects, and the pins of each project. It states its version (`2`).
A store that step 1 wrote (version `1`) loads as it is, and the next write stores version
`2`. A store of a later version is left alone, with a sentence that says so.

The kind of a sign-in is `kind` in the store: `sso`, `login` or `other`. Before 2026-12-06
the store held `sso: true` or `sso: false` instead, and the version was `2` then too. Such
a store still loads. `sso: true` reads as `sso`. `sso: false` may be a profile of `aws
login`, which that Spinner did not know. It reads as `other` until the next account check
of the profile. That check looks the kind up once and writes it. The version stays `2`:
an older Spinner reads a store with `kind` as it read one without `sso`.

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
   stores the binding only when the account is still the one on the button. A profile
   whose sign-in ended shows one sentence and `Sign in again` instead; see "A sign-in that
   ended".
3. **Bound.** One head line and a table of two rows; see "The bound section".

Every screen that acts shows the profile and the account id.

### The bound section

The head line reads `AWS`, the account id and the region, each once. `Change region`
opens the confirm step of the bound profile, where the region is a field. It waits while
the sign-in is not live.

The table says who uses which profile.

| Who | Profile | Signed in as | Sign-in |
| --- | --- | --- | --- |
| `Spinner`, `plans and applies` | the project's profile | who it is | the state of its sign-in |
| `Agents`, `read only` | the agents' profile | who it is | the state of its sign-in |

- **Spinner** uses the first profile for a plan, an apply and every read of the section.
  It changes AWS only through a plan you approve.
- **Agents** use the second profile, and AWS lets it only read. Without a second profile
  the row reads `the same profile as Spinner` and `an agent can change what this profile
  can change`, with the button `Add a read-only profile`. With one, the row has `Change`
  and `Remove`. `Remove` takes the agents' profile away at once: it changes nothing in AWS.
- **Signed in as** is the identity in plain words. The full ARN is the title of the cell.

  | The ARN ends with | It reads |
  | --- | --- |
  | `assumed-role/AWSReservedSSO_<Set>_<id>/<user>` (IAM Identity Center) | `<Set> as <user>` |
  | `assumed-role/<role>/<session>` | `role <role>` |
  | `user/<name>` | `IAM user <name>` |
  | `root` | `root user` |
  | anything else | the ARN as it is |

- **Sign-in** is `Signed in`, or what is wrong, in the row of the profile it is about. A
  sign-in that ended has its sentence and `Sign in again` there.

Under the table one sentence says what each side may do. With an agents' profile:
`Spinner changes AWS only through a plan you approve. Agents read with <profile>, which
you added as read-only: what it may do is set in AWS.` Spinner cannot check what a
profile's role allows, so the sentence does not claim it. Without one: `Spinner changes AWS only through a plan you approve. Agents
use the same profile: only Spinner's guard keeps them to reading.` A second sentence says
`No other profile of this Mac is used for <project>.`

`Change profile` chooses another profile for Spinner the same way as the first. `Unbind`
removes the binding after one more press that names the profile and the account.

One more line shows only while it is true: `<n> agents of this project started before
this change. They keep the old profile until the daemon restarts.` It counts the agents of
the project's sessions that run now and started before the binding's time. The plugin
compares the start the base records for each agent, to the second, with that time. A
bind, a change of the profile or the region, and adding or removing the agents' profile
each move the time: each changes what an agent is started with.

### The root user

When the identity's ARN is `arn:aws:iam::<account>:root`, the confirm step and the bound
section say so: `This is the account's root user. It can do everything in the account, and
so can an agent of this project unless you add a read-only profile for agents.` With a
read-only profile for agents the sentence ends after `account`. Nothing is blocked and
there is no extra click: you decide. The list of bound projects in Settings names who each
profile is in the same plain words, so such a binding reads `root user` there. An IAM user
and an assumed role get no such sentence.

### A read-only profile for agents

With one profile, an agent's `aws` can change what that profile can change. The guard
below refuses it, but a guard is not a boundary. `Add a read-only profile` in the row
`Agents` names a second profile for the project's agents. AWS then enforces the limit.

- It must be in the same account. Another account is refused with both ids shown.
- Spinner cannot see what a profile may do. Choose one whose role only reads. The confirm
  button names the role: `Agents read with <profile> (<Set> as <user>)`.
- The row `Agents` and the sentence under the table say which case holds.

## The account check

Wherever the plugin is about to use a profile, it first asks AWS who the profile is. It
compares the account with the one you confirmed. One function does this
(`daemon/account.ts`): the section, the check lines, the confirm of a bind, the agents'
profile, the plan, the apply, the live read of the environments and "What is live" all
call it.

A profile that answers with another account is refused: `The profile <name> is now in
account <b>. This project was bound to <a>.` The project's agents then get no AWS until
you bind it again. The check runs when the section or the check of the machine is read,
and before every plan, every apply and every live read of the environments. It does not
run at each start of an agent: a start must not wait for the network. A check that knows
the project's region passes `--region` beside `--profile`.

## This machine

A bound project has these lines in `This machine` and in `spinner project check`:

| Line | It is ok when |
|---|---|
| `aws.block` | shown only when the `aws:` block of the project file has a problem; the base adds it |
| `aws.cli` | `aws --version` answers |
| `aws.profile` | the profile is in `aws configure list-profiles` |
| `aws.sign-in` | `sts get-caller-identity` answers for the profile |
| `aws.account` | the account it answers is the bound one |
| `aws.agents-profile`, `aws.agents-sign-in`, `aws.agents-account` | the same, for the agents' profile |

An ended sign-in of kind `sso` or `login` has a fix on its line. The next section says
what it runs.

A project that is not bound has one line, `aws.binding`: `not bound`. It is not a failure.

## A sign-in that ended

A sign-in ends by itself. The plugin does not know when: it learns it when AWS refuses a
call. How long a sign-in of `aws login` lasts is not known to the plugin.

**The kinds.** The plugin reads three settings of a profile with `aws configure get`.

| Kind | The profile names | The repair |
|---|---|---|
| `sso` | `sso_session` or `sso_start_url` (IAM Identity Center) | `aws sso login --profile <name>` |
| `login` | `login_session` (made with `aws login`) | `aws login --profile <name> --region <region>` |
| `other` | neither | none: a help sentence |

**The button.** Where a sign-in of kind `sso` or `login` has ended, the section says `The
sign-in of <profile> has ended.` and has one button, `Sign in again`. It is there in the
choose step, before the project is bound, and in the bound section, for the project's
profile and for the agents' profile. The line `aws.sign-in` of `This machine` has the same
repair as its fix. The repair runs as a job. The CLI opens the sign-in page in your
browser. The section shows the job's log while it runs, each line as the CLI printed it.
One line is the sign-in URL, for when the browser did not open. That URL holds a state and
a PKCE code challenge and no token. When the command ends well, the plugin asks AWS again
who the profile is. In the choose step the confirm step then follows by itself.

- The job waits at most 25 minutes for the browser.
- One repair runs per project at a time.
- Before a binding exists the repair is `POST /projects/<name>/aws/sign-in` with the
  profile's name. It takes only a name that `aws configure list-profiles` lists.
- The plugin never runs `aws login --remote`. That flow asks for a code in a terminal.
- A kind `other` has no button. The section shows the CLI's own line and says that Spinner
  has no button for the profile. It does not guess how the profile was made.

**The region of `aws login`.** The command needs a region and does not save it to the
profile. Without one it asks in a terminal, which a job does not have. So every run names
one, and the job's log says which and why:

1. the region of the project's binding;
2. else the profile's own region;
3. else `aws.region` of the project file;
4. else `us-east-1`.

**A plan or an apply never signs in by itself.** One that meets an ended sign-in fails
with the same sentence and points to the button.

Seen on the operator's Mac on 2026-12-06 (AWS CLI 2.43.3), and written into the stand-in:

- A profile made with `aws login` holds `login_session = <the ARN of who signed in>`.
- An ended sign-in answers `aws: [ERROR]: Your session has expired. Please reauthenticate
  using 'aws login'.`
- `aws login` without a region, run where it cannot ask, ends with `aws: [ERROR]: [Errno
  22] Invalid argument`. With `--region` it runs, and the region is not saved.
- It prints that it opens the browser, then the URL, waits, and ends with `Updated
  profile <name> to use <ARN> credentials.`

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

An agent of a bound project also reads five prompt lines. The profile and the region are
set. AWS is read-only for the agent. It must never print or read a secret's value. The
fourth line: ``A change to AWS is an edit of the project's infrastructure file, then the
`aws_plan` tool. Nothing applies without the operator.`` The fifth line names this file
and the example beside it by their paths on your machine, so that an agent you tell to
"set up the database" reads there how the `aws:` block and the infrastructure file are
written. The first four lines are 403 characters for the profile `personal` in
`us-east-1`; the fifth adds about 110 and the length of the path. Settings shows them,
with their size, under the plugin's row. An agent of another session gets no line.

An agent that already runs keeps the variables, the lines and the tools it started with.
After you switch the plugin on, bind a profile or change one, restart the daemon: each
agent then starts again with what holds now.

**A start fails when the variables cannot be set.** The plugin marks its hook as required
(docs/PLUGINS.md, `agent_env_required`). When the hook throws, or the base refuses its
answer, the agent does not start. The failed start says one sentence: `The AWS plugin
could not set the variables of <agent> (<reason>), so the agent was not started.` The
operator, asked on 2026-12-04: "ok lets refuse to start in this case". Without the
variables an agent would have the daemon's own AWS environment.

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
| Every other `aws` command, the CloudFormation verbs that change among them (`create-change-set`, `execute-change-set`, `delete-change-set`, `deploy`, `create-stack`, `update-stack`, `delete-stack`, `set-stack-policy`, …) | ``A change to AWS is an edit of the project's infrastructure file, then the `aws_plan` tool. Nothing applies without the operator.`` |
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

One more limit: an agent's extension gets the guard's trigger with the session's view. An
agent that never got a view has no guard.

## The `aws:` block of the project file

The block is the plugin's own top-level key of `spinner.yaml`. It holds names and bounds
only. It never holds an account id, an ARN, a profile name or a secret: the file is
shared, and those belong to one machine or one account. A block that holds a 12-digit
number or `arn:aws` is refused.

| Key | Bounds and default | Meaning |
|---|---|---|
| `region` | Optional. A region name, as `us-east-1`. | The bind form offers it when the profile has no region. The binding's region wins on a machine. |
| `prefix` | Optional. `^[a-z][a-z0-9-]{0,19}$`. Default: the project's name. A project whose name is not a prefix must state one. | The cloud stack's name is `<prefix>-<environment>`. |
| `environments` | Optional. 1 to 8 names, each `^[a-z][a-z0-9-]{0,15}$`, each with `protected: true` or `false`. Default: one environment `prod`, protected. An environment is protected unless it says `false`. | The hosted copies of the project. |
| `template` | `repo` (a key of `repos`) and `path` (inside the repo, no `..`, ends in `.yaml`, `.yml` or `.json`). Needed for a plan. | The infrastructure file: one CloudFormation template for every environment. Spinner passes the environment's name as the parameter `Environment`. |
| `tags` | Optional. At most 8. A key has at most 64 characters, a value 128. A key does not start with `aws:` or `spinner:`. | Tags of the cloud stack. Spinner adds `spinner:project` and `spinner:environment`. |
| `resources` | Optional. 1 to 32 resource types or prefixes of types. Default: `AWS::RDS::`, `AWS::EC2::SecurityGroup`, `AWS::EC2::Subnet`, `AWS::EC2::VPC`, `AWS::DynamoDB::Table`, `AWS::S3::Bucket`. | The allow-list. A template with another type is refused before AWS is asked. An entry is a prefix: `AWS::EC2::SecurityGroup` also allows `AWS::EC2::SecurityGroupIngress`. |
| `data` | Optional. 1 to 32 resource types. Default: `AWS::RDS::DBInstance`, `AWS::RDS::DBCluster`, `AWS::DynamoDB::Table`, `AWS::S3::Bucket`, `AWS::EFS::FileSystem`. | The types treated as data. See "The rule for data". |

A block that breaks a bound is flagged, and the project loads: it stays in the project
list, opens, starts sessions, and its agents get the same variables as before. The
sentence names the key and the line. It shows at the top of the project's page and of
this section, and as the line `aws.block` of `This machine` and `spinner project check`.
Until the block is corrected, `Plan`, the agents' tool and the live read of the
environments are refused with the problems in the sentence. The binding is the machine's,
not the block's: you can still bind and unbind. While the plugin is off, and in a Spinner
without it, the block is carried and not checked. Export keeps the block as it is.

The whole project file of "arena":

```yaml
name: arena
base: main
repos:
  server: { path: ~/code/arena-server }
services: {}
aws:
  region: us-east-1
  prefix: arena
  environments:
    staging: { protected: false }
    prod: { protected: true }
  template: { repo: server, path: infra/arena.yaml }
  tags: { team: games }
  resources:
    - "AWS::RDS::"
    - "AWS::EC2::SecurityGroup"
    - "AWS::EC2::Subnet"
    - "AWS::EC2::VPC"
  data:
    - "AWS::RDS::DBInstance"
```

## "Set up the production database for real"

This is the road from the bind to the approved apply. `examples/postgres.yaml` is the
infrastructure file it uses: a small private PostgreSQL. **The example was never run
against AWS.**

1. **Bind.** On arena's page, `AWS` › `Bind a profile` › `personal`. Read the account id.
   Press `Use account 111122223333 for arena`.
2. **The block.** Add the `aws:` block above to arena's `spinner.yaml`. The section then
   lists `staging` and `prod`, each with `none yet`.
3. **The infrastructure file.** Tell the lead: "set up the production database for real".
   The lead copies the example to `infra/arena.yaml` in its worktree and edits it.
4. **A plan for staging.** The lead calls `aws_plan` with `staging`. Spinner reads the
   file from the lead's worktree, checks it, and asks AWS for a change set. The lead gets
   the list of adds. Nothing changed.
5. **You approve.** The session's chat shows a `Needs you` box, and its row is marked.
   `Review` opens the approval: the project, the environment, the profile and the account
   id; each resource with `add`; the exact commands. Press `I read it. Apply`.
6. **The apply.** A job executes the change set and follows the cloud stack. Each resource
   that completes is a step. A new database takes 10 to 20 minutes. The environment then
   reads `ok`, with its outputs: the host, the port, the name of the secret.
7. **Merge.** The pull request with `infra/arena.yaml` merges into `main` by Spinner's
   normal road.
8. **A plan for prod.** Press `Plan prod with personal (111122223333)` on the page, or let
   an agent call `aws_plan` with `prod`. A protected environment is planned from `main` as
   the remote has it. The approval asks you to type `prod`. Then the apply runs as before.

The password never passes through Spinner. `ManageMasterUserPassword` has RDS make it and
keep it in AWS Secrets Manager. The output `DbSecretArn` is the name of that secret.

## A plan

A plan is one CloudFormation change set: the exact changes AWS would make. It is a job.
The operator starts it with `Plan` on the page, or an agent with `aws_plan`. The job's
six steps:

1. The account check, as everywhere.
2. Read the template (below).
3. Check the template against the project's rules (below). A refusal ends the plan here,
   and AWS was asked nothing.
4. `aws cloudformation validate-template`.
5. `aws cloudformation create-change-set`, type `CREATE` for a cloud stack that does not
   exist yet, else `UPDATE`. The change set's name is `spinner-<plan id>`. Its parameters
   are `Environment=<environment>`. No `--capabilities` is passed, so AWS refuses a
   template that creates IAM resources. No `--role-arn` is passed: the project's profile
   does the work.
6. `describe-change-set`, until AWS has computed it: at most 60 looks, 5 seconds apart.
   Each change becomes an item: the logical id, the type, `add`, `change` or `remove`, and
   if a change replaces the resource (`true`, `false`, `conditional`).

Every command names `--profile` and `--region` explicitly, and runs with none of the
daemon's `AWS_*` variables.

A plan without changes says so, and its change set is deleted. A plan with more than 150
changes is refused. A plan that changes something asks you (below).

### Where the template is read from

| Environment | Asked by | Read from |
|---|---|---|
| protected | anyone | The repo's base branch as the remote has it now: the plugin fetches the branch, then reads the file with `git show` at the commit of `origin/<base>`. A local commit that was not pushed or not merged is refused. A session's worktree is never read. |
| unprotected | the operator, on the page | The repo's base branch as this Mac has it. |
| unprotected | an agent, with `aws_plan` | That session's worktree, as the file is on disk, committed or not. |

**A protected plan fetches first.** Before it resolves the commit, the plan runs

```sh
git fetch --no-tags --no-recurse-submodules origin +refs/heads/<base>:refs/remotes/origin/<base>
```

in the project's clone. It updates the remote-tracking ref of that one branch and nothing
else: no file of the working tree, not the index, no local branch. Git asks for no
credential (`GIT_TERMINAL_PROMPT=0`); it is handed `SSH_AUTH_SOCK`, so a key your agent
holds works. The fetch may take 30 seconds. The plan's job shows the command and, after
it, `fetched: origin/<base> is at <commit>`. If the fetch fails, the plan is refused with
the reason: the Mac is offline, the repo has no `origin`, the remote wants a password, or
the 30 seconds passed. A protected plan needs to know what is on the remote now. So a
commit that was pushed a minute ago is planned, also when this Mac's branch is behind.
An unprotected environment fetches nothing.

The plan records the repo, the commit, the path, the source, the SHA-256 of the text, and
the time of the fetch.

### The template's rules

A template is refused before AWS is asked when:

- it is larger than 51,200 bytes, which is CloudFormation's limit for a request;
- it is not YAML or JSON, has no `Resources`, or has no `Environment` parameter;
- a resource type starts with no entry of `aws.resources`;
- a resource whose type is in `aws.data` lacks `DeletionPolicy` or `UpdateReplacePolicy`
  of `Retain` or `Snapshot` (`Snapshot` only for a type that supports snapshots);
- a database lacks its deletion protection: `DeletionProtection: true` on
  `AWS::RDS::DBInstance` and `AWS::RDS::DBCluster`, `DeletionProtectionEnabled: true` on
  `AWS::DynamoDB::Table`. It must be the literal `true`, not a reference;
- a database breaks one of the four rules of the table below.

An instance of a cluster (`DBClusterIdentifier`) is not asked for the property: the
cluster carries it.

The four rules of a database, for `AWS::RDS::DBInstance` and `AWS::RDS::DBCluster`. Each
sentence names the logical id and says what to write. The refusal lists every broken rule
of the template at once.

| Rule | What passes | An instance | A cluster | An instance of a cluster |
|---|---|---|---|---|
| Backups | `BackupRetentionPeriod`: a literal number from 1 to 35 | asked | asked | not asked: the cluster carries it |
| Encryption | `StorageEncrypted: true`, the literal | asked | asked | not asked: the cluster carries it |
| No public access | `PubliclyAccessible: false`, the literal | asked | asked, unless `Engine` is a literal that starts with `aurora` and the property is absent; `true` is refused always | asked |
| No password in the file | no `MasterUserPassword`; or one dynamic reference to a secret (`{{resolve:secretsmanager:…}}`, `{{resolve:ssm-secure:…}}`), also inside `!Sub` or `!Join`; or `!Ref` to a parameter with `NoEcho: true` and no `Default`. `ManageMasterUserPassword: true` needs no password at all | asked | asked | asked |

Three things decided, and why:

- **An absent value is refused, for all three properties.** AWS's page gives
  `BackupRetentionPeriod` a default of 1 day. The rule still asks for the number: it
  holds only what the file says, and you said a database without backups is refused.
  `StorageEncrypted` is off by default. For `PubliclyAccessible`, the page says the
  default depends on the VPC and the subnet group, and a cluster without a subnet group
  defaults to public. So an absent value can end as public.
- **A value given through a function is refused, for all three, with one exception.**
  `!Ref`, `!FindInMap` and the like are not evaluated here. A rule that `!Ref` of a
  parameter whose default is the bad value passes would not be a rule.
- **`!If` with two literal branches passes when both branches pass.** The condition is
  not evaluated, so the rule asks both values. One file can then keep
  `BackupRetentionPeriod: !If [IsProd, 14, 1]`. A branch that is a function,
  `AWS::NoValue` or another `!If` is refused.
- **A database made from a snapshot or from another database does not pass.** AWS's
  pages say not to write `StorageEncrypted` for one: it inherits the value, and the file
  does not show what it inherits. A read replica and a restore are made outside Spinner.

The short forms (`!Ref`, `!Sub`) and the long forms (`Ref:`, `Fn::Sub:`) read the same.

## The rule for data

**A plan that removes or replaces a `data` resource is refused by Spinner at once, in
every environment.** The sentence names each resource and says: such a change is made
outside Spinner with the operator's own tools. The change set is deleted. A `conditional`
replacement counts as replaced. Nothing waits for you.

**This rule is the mechanism that stands in for a role.** The exploration planned three
IAM roles per environment. The role that runs CloudFormation could then not delete a
database, and AWS would refuse. The decision is one profile per project, so that role does
not exist. Spinner's plan and apply use the project's profile as it is. What AWS would have
refused, Spinner refuses, in its own code. That stops a mistake in a plan. It does not stop
a process that calls AWS without Spinner. See "What one profile cannot protect".

## The approval

Every plan that changes something waits for you. The base draws the approval, as it draws
every plugin's (docs/PLUGINS.md, "An approval").

- **The title** names the project, the environment, the profile and the account id.
- **The summary** counts adds, changes, replacements and removals. It names the cloud
  stack, the region, the file, the commit and who asked.
- **The items** are the plan's, one line each: `add`, `change`, `replace` or `remove`.
- **The commands** are the exact `aws cloudformation execute-change-set …` line, then the
  two commands that follow the cloud stack.
- **A protected environment** asks you to type the environment's name.
- **It expires** after 24 hours.

It shows on the project's page. When an agent asked, it also shows in that session's chat
as a `Needs you` box, and the session's row is marked. It is there after a daemon restart.

Refused or expired: the change set is deleted, and the session is told.

### A new plan replaces one that waits

A plan asked for an environment whose plan waits for your answer takes its place. So an
agent can change the file and plan again without you refusing each plan in between. The
order:

1. The new plan passes everything that needs nothing made in AWS: the account check, the
   fetch, the template's rules, `validate-template`, the cloud stack's state. A plan
   refused there changes nothing: the old plan still waits, with its change set.
2. The old approval is withdrawn, with the reason `replaced by plan p-<n>`. From then on
   an approve or a refuse of it is answered 409 with that reason, and nothing runs.
3. The old change set is deleted. If AWS does not delete it, the new plan fails and makes
   no change set.
4. The old plan is marked `replaced`, and the new change set is made.

So you never hold an approval whose change set is gone, and an environment never has two
change sets. If AWS refuses the new plan after step 3, the old plan stays replaced and
nothing waits: plan again. If you answer the old approval before step 2, your answer
stands and the new plan is refused.

Where the old approval was, one line says `Replaced by plan p-<n>` until the new approval
is there. The environment's line names the newest plan. The agents' tool answers which
plan it replaced.

A plan that is being made, was approved or is being applied is not replaced: a second
plan for its environment is refused until it ends. Another environment is not held.

## The apply

The apply is a job. Only the answer `approved` starts it. An agent's tool cannot. Before
the one call that changes the cloud, it checks again:

1. The account. A profile that now answers another account is refused with both ids. An
   ended sign-in is refused too. `execute-change-set` did not run.
2. The change set. It must still exist, have the recorded id, and be `AVAILABLE`.
3. The template. The text Spinner kept must have the recorded hash.

When check 2 or 3 fails, the change set is deleted. When check 1 fails, it is left: the
account that holds it could not be reached.

Then `aws cloudformation execute-change-set --change-set-name <the change set's ARN>`.
The record says `applying` before the call. The job follows the cloud stack with
`describe-stack-events` and `describe-stacks`, every 5 seconds:

- each resource of the plan that completes is one step, `step 2 of 5: Db CREATE_COMPLETE`;
- the other events are lines of the job's log, and the last 30 are kept for the page;
- the cloud stack has settled when its own event says so.

**Bounds.** The job follows the cloud stack for at most 90 minutes. Past that the job
ends, and AWS goes on. `Refresh` on the page then reads where the cloud stack stands.

**A failure.** A create or an update that fails rolls back in AWS. The record gets the
failing resources' reasons from the events, at most 10. A resource that was only
cancelled is left out. A cloud stack in `ROLLBACK_COMPLETE` takes no further change, and
Spinner deletes no cloud stack: the next plan says so, and you delete it with your tools.

**A daemon restart.** The apply goes on in AWS. After the restart the plugin looks at
every plan it recorded as `applying`. A job follows the cloud stack to its end and
finishes the record. It never executes a second time. A plan that was approved and not
yet executed starts its apply, when the base still holds its approval as approved. A plan
that was being made is ended, and its change set is deleted.

**The outputs** are shown as they are, at most 30, each value cut to 512 characters. A
value whose key or value looks like a secret is never stored or shown. The rule:

- by its key: it holds `password`, `passwd`, `secret`, `token`, `credential`, `private`,
  `apikey` or `accesskey`, unless it ends in `Arn`, `Name` or `Id`;
- by its value: an AWS access key id, the first line of a PEM block, or an address with a
  user and a password before the `@`.

The page shows such an output's key and `hidden: it looks like a secret`.

## For agents

One tool, `aws_plan`, for the lead and for workers:

| Parameter | Meaning |
|---|---|
| `environment` | The environment's name. |
| `reason` | Why, in one sentence. You read it with the plan. |

It starts the plan job and waits for the plan, at most 90 seconds. It answers the counts
and the list of changes, or the refusal. It says that the operator must approve, and
which waiting plan it replaced, if it did. It cannot apply. Its name, description and parameters are 374 characters of prompt text.
Settings shows that size under the plugin's row, with the prompt lines.

There is no second tool. The answer carries the plan. An agent reads the cloud with its
shell's `aws`: `describe-stacks`, `describe-stack-events` and the like pass the guard.

## The page

Under the binding, `Environments` lists each environment of the block:

- its name, `protected` when it is, and the cloud stack's name;
- the cloud stack's state in plain words: `none yet`, `in progress`, `ok` or `failed`, with
  CloudFormation's own status and the time it was read;
- a plan that waits, with `Review`, which brings you to the approval on the same page;
- an apply that runs, with the cloud stack's last events;
- the last apply: the plan, the time, the commit and who asked, and why it failed;
- the outputs;
- `Plan <environment> with <profile> (<account id>)`.

The page shows the plugin's last record first, with its time. It reads AWS live only when
you open the section or press `Refresh`: the account check, then one `describe-stacks`
per environment. Nothing is read on a timer.

## What is live

The operator, 2026-12-07, after he asked his session's lead whether his website was
already hosted in AWS:

> maybe in services if a project is connected to aws we can view what is live and the
> state of the aws instances and servers and db?

A session's Services panel has a group `AWS` under the session's own services, when the
session's project is bound. A session without a stack has it too. A session of a project
that is not bound, and a session with no project, show nothing of AWS there: the bind is
on the project's page.

The first build listed everything of 14 kinds in the account. The operator saw it on
2026-12-07:

> i only want it to show critical or relevant stuff. i dont want to show a bloated page of
> all stuff in the aws account

So the group shows by default only what matters for the project, and reads only that.
Relevant is what Spinner made for the project and what you pinned. Critical is a relevant
thing whose state is not its good one. With no pin, no cloud stack and nothing wrong, the
group is the head, one quiet row per environment and one closed line.

**It only shows.** The group has no start, no stop and no delete. A change goes through a
plan. Its controls are `Refresh`, the rows and the line that open, the pin of a row, and
`Sign in again` when the sign-in has ended.

**The head** is one line: `AWS`, the profile, the account id, the region, `read 2 min
ago`, `Refresh`. Every line of AWS data stands under it.

**Needs a look** is there only when it holds something. It lists each environment and each
pinned thing whose state is not its good one: failed, stopped, not all running, in
progress, could not be read. Each is one row with the state's mark. A thing listed here
is not listed again below.

**Environments** has one row per environment of the `aws:` block: its name, `protected`
when it is, the cloud stack's state in plain words with CloudFormation's own status, and
the count of the stack's resources, as `5 resources`. A click on the row opens the
resources in place. They are closed at each visit. A resource is a row of its type in
plain words (`database`, `security group`, `network`, `subnet`, `bucket`, `table`,
`server`; the type's own name otherwise), its state, and the logical id with the physical
id. An environment without a cloud stack is one quiet row, `no cloud stack yet`. A block
with a problem lists no environment here; the project's page says the problem.

**Pinned** lists the things of the account you pinned for this project: the distribution
of your website, a database made by hand, a server. A row is the name, the kind in one
word, the state and one detail, with `Unpin`. A pinned thing that is gone from the account
stays as a row `not found`, with `Unpin`.

- A pin is a kind, the thing's id and its name. It holds no secret.
- Pins are kept per project and per machine, in the plugin's store beside the binding. No
  project file carries them: another person's account has other things.
- A project has at most 24 pins.
- Only a thing that the last read of the whole account listed can be pinned, so a made-up
  id pins nothing. A resource of one of the project's own cloud stacks takes no pin: it
  shows under its environment.
- The pins leave when the project is unbound or bound to another account.

**Everything else in this account** is one closed line at the foot. It has no count
before it was read. Opening it reads the whole account and lists it in place, by kind, so
that a thing made outside Spinner can be found and pinned. Each row has `Pin`, or `Unpin`
when it is pinned. A resource of one of the project's own cloud stacks is left out here.
The first line says where: `in us-east-1; S3, CloudFront and Route 53 are global`. A kind
with something is a small heading with its count and rows of a name, a state and one
detail. The kinds with nothing are one folded line, `nothing in: 6 kinds`. A list folds at
8 rows with `n more`. Closing the line draws nothing of it and asks nothing more. It is
closed at each visit.

| Kind | Command | A row |
|---|---|---|
| CloudFormation stacks | `cloudformation describe-stacks` | name, status. The project's own stacks are read by name, with `cloudformation list-stack-resources` |
| EC2 instances | `ec2 describe-instances` | the `Name` tag or the id, the state, the type, the public address or DNS name |
| RDS databases | `rds describe-db-instances` | identifier, status, engine and version, class, the endpoint's address |
| RDS clusters | `rds describe-db-clusters` | identifier, status, engine and version, the endpoint |
| ECS services | `ecs list-clusters`, then `ecs list-services` and `ecs describe-services` per cluster | name, status (`not all running` with the mark of a state to look at when fewer tasks run than the service wants), running count of desired count, the cluster |
| Lambda functions | `lambda list-functions` | name, runtime, the day of the last change |
| Lightsail instances | `lightsail get-instances` | name, state, bundle, blueprint |
| Lightsail databases | `lightsail get-relational-databases` | name, state, bundle, blueprint |
| Elastic Beanstalk environments | `elasticbeanstalk describe-environments` | name, status, health, the CNAME |
| App Runner services | `apprunner list-services` | name, status, the service URL |
| Amplify apps | `amplify list-apps` | name, the default domain |
| S3 buckets (global) | `s3api list-buckets` | name, the day it was made |
| CloudFront distributions (global) | `cloudfront list-distributions` | the domain name, `deployed` or `disabled`, the aliases |
| Route 53 hosted zones (global) | `route53 list-hosted-zones` | the zone's name, the count of records |

Adding a kind is one entry of the table in `daemon/kinds.ts`.

**A state** is plain words: `running`, `stopped`, `available`, `deploying`, `failed`. The
good state has no mark. A thing that is stopped or switched off has the mark without a
colour, one AWS works on has the mark that turns, and a failure has the failure's mark. A
word of AWS the plugin does not know is shown as it is, with the mark of a warning.

**One region.** The regional kinds are read in the region of the project's binding and in
no other. A resource in another region does not show, and the group has no region switch.
S3, CloudFront and Route 53 have no region.

**The reads follow the view.** You do not pay for a list you do not look at.

| Route | What it reads |
|---|---|
| `GET /projects/<name>/aws/live` | the default read: the environments and the pinned things |
| `GET /projects/<name>/aws/live/all` | the default read and the whole account |
| `POST /projects/<name>/aws/live/refresh` | `Refresh`; with `{ "all": true }` the whole account too |
| `POST /projects/<name>/aws/pins` with `{ "kind", "id" }` | pins a thing; asks AWS nothing |
| `DELETE /projects/<name>/aws/pins/<kind>/<id>` | unpins it; asks AWS nothing |

Each answers the default view; a project that is not bound answers `{ "bound": false }`
and runs no command. The group asks for the whole account only while `Everything else` is
open: when you open it, on `Refresh`, and at the re-read every 60 seconds.

Every read starts with the account check, as everywhere. A profile that answers another
account is refused with both ids, and nothing is read. An ended sign-in shows the sentence
and `Sign in again`, the same repair as on the project's page; nothing is read either.

The default read then runs:

1. Per environment, `cloudformation describe-stacks --stack-name <prefix>-<environment>`.
2. For a cloud stack that changed since its resources were read, or that is not settled
   well, `cloudformation list-stack-resources`. The stack's status and the time of its
   last change say so (`StackStatus`, `LastUpdatedTime`, `CreationTime`). A stack that is
   `…_COMPLETE` as it was at the last read keeps the resources of that read, and its row
   opens without a call. A stack that is in progress or failed is read at every read,
   because one of its resources is not ok.
3. One command per kind that holds a pin. The command asks for the pinned ids alone where
   it can: `ec2 describe-instances --filters Name=instance-id,Values=<ids>`, `rds
   describe-db-instances --filters Name=db-instance-id,Values=<ids>`, `rds
   describe-db-clusters --filters Name=db-cluster-id,Values=<ids>`, and `elasticbeanstalk
   describe-environments --environment-names <names>`. Every other kind has no such
   option and runs its list command. ECS runs its three steps.

The whole-account read runs one `describe-stacks` per environment, as above, and one
command per kind; ECS takes one, and two per cluster.

| Read | Calls of `aws` |
|---|---|
| default, no pin, two environments | 3: the account and two `describe-stacks`; one more the first time a stack is seen |
| default, three pins of two kinds, two environments | 5: the same and one per kind |
| the whole account, two environments, one ECS cluster | 19: the account, two `describe-stacks`, 14 kinds, 2 more for ECS |
| the whole account, at most | 41: the account, two per environment for 8, 14 kinds, 10 more for ECS |

The bounds:

- Every call is one `aws` process with `--profile`, `--region`, `--no-cli-pager` and
  `--output json`, and with none of the daemon's `AWS_*` variables.
- At most 4 calls run at once for a project.
- A call may take 15 seconds. One that takes longer is stopped, and its row or its kind
  says so.
- A list is read to 50 entries (`--max-items 50`). App Runner's command has
  `--max-results`, at most 20. ECS is read for 5 clusters and 10 services of each. A kind
  with more says `50 or more`.
- A kind that fails is its heading with `could not read: <reason>`: access denied, the
  time bound, or the CLI's own last line. The other kinds show all the same. A pinned
  thing whose kind fails says the reason in its row, under `Needs a look`.
- An answer is kept with its time. A second ask within 30 seconds answers the kept one. A
  `Refresh` reads again, but not more often than once in 10 seconds. A bind or an unbind
  drops what was kept.
- The group reads when the Services panel shows it and on `Refresh`. While it is in sight
  it asks again every 60 seconds at most, for what is on screen. While the panel is
  hidden it asks nothing.
- The store keeps the last default answer of at most 8 projects, each only while it is
  under 64 KiB of JSON, and the pins. The whole account's answer is held in memory only.
  After a restart of the daemon a pin needs the account read again.

**What is never shown or kept.** No tag's value, with one exception: an EC2 instance's
`Name` tag is its name. No other tag is read. RDS answers the master user's name and the
ARN of its secret; neither is read. No answer of these commands holds a password. A name,
an id or a detail that looks like a secret by the rule of the outputs (an access key id,
a PEM block's first line, an address with a user and a password) is replaced by `hidden:
it looks like a secret`. An endpoint's address is not a secret and is shown.

**Agents** get nothing new: no tool and no prompt line. An agent reads the same things
itself with its shell's `aws`: `aws ec2 describe-instances`, `aws rds
describe-db-instances` and the like pass the guard.

## What one profile cannot protect, and what Spinner holds instead

With one profile, an agent's shell and Spinner's apply have the same rights in AWS.

| The exploration's protection | With one profile | What Spinner holds instead |
|---|---|---|
| Agents hold a read-only role. | Gone, unless you add the optional agents' profile. Then AWS enforces it. | The guard refuses every `aws` command that is not a read. A guard is not a boundary. |
| Only CloudFormation's own role can create or change a resource. | Gone. The profile can call any service it has rights for. | Spinner changes the cloud in one place: `execute-change-set`, after your approval. |
| That role cannot delete or replace a database. | Gone. | The rule for data, and the template's rules: deletion protection and the two policies. RDS's own deletion protection then holds against any caller that does not switch it off first. |
| A stack policy and termination protection, set by a role agents cannot use. | Not set. Any caller with the profile could lift them. | Nothing. |
| An approval cannot be given by an agent. | It never could: an agent runs as you and can call the daemon. | The approval's routes are refused in an agent's shell by the extension's guard. See SECURITY.md. |
| A permissions boundary on roles a template creates. | Not needed yet: no `--capabilities` is passed, so a template cannot create IAM resources. | AWS's own refusal. |

What bounds a determined process is what the profile itself may do. For a personal
account, give the project a profile with fewer rights than your admin sign-in. For agents,
add the read-only profile.

## Settings

The plugin's row says if the CLI was found and how many projects are bound. Under it is
what the plugin added to the last agent: names, never a value, the prompt lines with
their size, and the tool with its size. Then comes each bound project with its profile
and account id.

## Not built yet

- Migrations of the database's schema.
- Backup and restore.
- Tear down: Spinner deletes no cloud stack and no change set but its own.
- Cost, and the spend warning.
- Drift.
- Health.
- An action in "What is live": start, stop, delete. A change goes through a plan.
- "What is live" in another region than the binding's, and a region switch.
- A tunnel to the database.
- The game server.

## What was checked against AWS's documentation

Read on 2026-12-04. No real `aws` ran.

In the AWS CLI user guide for version 2:

| Fact | Page |
|---|---|
| Environment variables take precedence over every profile source. | "Configuring settings for the AWS CLI", section "Configuration and credentials precedence" |
| `AWS_ACCESS_KEY_ID` overrides the profile's key. `AWS_PROFILE` names the profile. `AWS_REGION` overrides `AWS_DEFAULT_REGION` and the profile's region. | "Environment variables to configure the AWS CLI" |
| `AWS_CONFIG_FILE` and `AWS_SHARED_CREDENTIALS_FILE` are the locations of the two files; the defaults are `~/.aws/config` and `~/.aws/credentials`. `AWS_EC2_METADATA_DISABLED` stops requests to IMDS. | the same page |
| `aws configure list-profiles`, `aws configure get`, `sso_session`, `sso_start_url`. | "Configuration and credential file settings" |
| `aws sso login --profile <name>` opens the browser and caches the sign-in. | "Configuring IAM Identity Center authentication with the AWS CLI" |

In the AWS CLI command reference, `cloudformation`:

| Fact | Page |
|---|---|
| `--stack-name`, `--change-set-name`, `--change-set-type` (`CREATE`, `UPDATE`, `IMPORT`), `--template-body` (at most 51,200 bytes), `--parameters`, `--tags`, `--description`, `--capabilities`, `--role-arn`. A change set's name has letters, digits and hyphens and starts with a letter. A `CREATE` change set makes a stack in `REVIEW_IN_PROGRESS`. The output is `Id` and `StackId`. | `create-change-set` |
| `Status` (`CREATE_PENDING`, `CREATE_IN_PROGRESS`, `CREATE_COMPLETE`, `FAILED`, …), `StatusReason`, `ExecutionStatus` (`AVAILABLE`, `OBSOLETE`, …), `Changes[].ResourceChange` with `Action` (`Add`, `Modify`, `Remove`, `Import`, `Dynamic`, `SyncWithActual`), `LogicalResourceId`, `ResourceType`, `Replacement` (`True`, `False`, `Conditional`). | `describe-change-set` |
| `--change-set-name` takes the name or the ARN; `--stack-name` is optional. | `execute-change-set`, `delete-change-set` |
| `--template-body`. | `validate-template` |
| `StackStatus` and its values, `Outputs[].OutputKey` and `OutputValue`. | `describe-stacks` |
| The events come newest first. `EventId`, `Timestamp`, `LogicalResourceId`, `ResourceType`, `ResourceStatus`, `ResourceStatusReason`. | `describe-stack-events` |
| The waiter polls every 30 seconds and gives up after 120 checks. So the plugin does not use `wait`: it looks itself, with its own bounds. | `wait change-set-create-complete` |

In the CloudFormation Template Reference and User Guide:

| Fact | Page |
|---|---|
| `Retain` works for any resource. `Snapshot` works for the listed types, `AWS::RDS::DBInstance` and `AWS::RDS::DBCluster` among them. `RetainExceptOnCreate` exists for `DeletionPolicy` only. | "DeletionPolicy attribute" |
| `Delete`, `Retain`, `Snapshot`. | "UpdateReplacePolicy attribute" |
| `DeletionProtection`, `ManageMasterUserPassword`, `PubliclyAccessible`, `BackupRetentionPeriod` (0 disables backups), `StorageEncrypted`, `AllocatedStorage` (a string), `MaxAllocatedStorage`, `DBName`, `MasterUsername`, `MultiAZ`, `DBSubnetGroupName`, `VPCSecurityGroups`, `CopyTagsToSnapshot`; the return values `Endpoint.Address`, `Endpoint.Port`, `MasterUserSecret.SecretArn`. | `AWS::RDS::DBInstance` |
| `DeletionProtection`. `BackupRetentionPeriod`: "Default: 1", "Must be a value from 1 to 35". `StorageEncrypted`: not to be specified with `SourceDBClusterIdentifier` or an encrypted `SnapshotIdentifier`, which it inherits from. `PubliclyAccessible`: "Valid for Cluster Type: Multi-AZ DB clusters only"; "If DBSubnetGroup isn't specified, PubliclyAccessible defaults to true." `MasterUserPassword`, `ManageMasterUserPassword`. Read on 2026-12-05. | `AWS::RDS::DBCluster` |
| On an instance, read on 2026-12-05. `BackupRetentionPeriod`: "Setting this parameter to 0 disables automated backups", "Default: 1", "Must be a value from 0 to 35", and for Aurora "Not applicable. The retention period for automated backups is managed by the DB cluster." `StorageEncrypted`: "By default, it isn't encrypted"; inherited with `SourceDBInstanceIdentifier` and `DBSnapshotIdentifier`; for Aurora "Not applicable. The encryption for DB instances is managed by the DB cluster." `PubliclyAccessible`: "The default behavior value depends on your VPC setup and the database subnet group." `ManageMasterUserPassword`: not together with `MasterUserPassword`. | `AWS::RDS::DBInstance` |
| The form of a dynamic reference, `{{resolve:service-name:reference-key}}`. | CloudFormation User Guide, "Get values stored in other services using dynamic references" |
| `DeletionProtectionEnabled`. | `AWS::DynamoDB::Table` |
| `DBSubnetGroupDescription`, `SubnetIds`. | `AWS::RDS::DBSubnetGroup` |
| `GroupDescription`, `VpcId`; the advice to write a rule between two groups as its own resource. | `AWS::EC2::SecurityGroup` |
| `GroupId`, `IpProtocol`, `FromPort`, `ToPort`, `SourceSecurityGroupId`. | `AWS::EC2::SecurityGroupIngress` |
| `CidrBlock`, `EnableDnsSupport`, `EnableDnsHostnames`. | `AWS::EC2::VPC` |
| `VpcId`, `CidrBlock`, `AvailabilityZone`, `MapPublicIpOnLaunch`. | `AWS::EC2::Subnet` |
| The form of `!Select` with `!GetAZs`. | `Fn::GetAZs` |
| A template body in a request has at most 51,200 bytes. | "Understand CloudFormation quotas" |
| RDS can manage the master user password in Secrets Manager. | Amazon RDS User Guide, "Password management with Amazon RDS and AWS Secrets Manager" |

In the AWS CLI command reference, version 2.43.3, read on 2026-12-07 for "What is live"
at `https://docs.aws.amazon.com/cli/latest/reference/<service>/<command>.html`. For each
command: its name, that it takes `--max-items` (or what it takes instead), and the fields
of the section "Output" that the plugin reads.

| Page | The fields read |
|---|---|
| `cloudformation/describe-stacks` | `Stacks[]`: `StackName`, `StackStatus`, `CreationTime`, `LastUpdatedTime` ("only be returned if the stack has been updated at least once"); `--stack-name`, `--max-items` |
| `cloudformation/list-stack-resources` | `StackResourceSummaries[]`: `LogicalResourceId`, `PhysicalResourceId`, `ResourceType`, `ResourceStatus`; `--max-items` |
| `ec2/describe-instances` | `Reservations[].Instances[]`: `InstanceId`, `InstanceType`, `State.Name`, `PublicIpAddress`, `PublicDnsName`, `Tags[]` with `Key` and `Value`; `--max-items`; `--filters` with the name `instance-id`, shorthand `Name=string,Values=string,string` |
| `rds/describe-db-instances` | `DBInstances[]`: `DBInstanceIdentifier`, `DBInstanceStatus`, `Engine`, `EngineVersion`, `DBInstanceClass`, `Endpoint.Address`; `--max-items`; `--filters` with the name `db-instance-id`. The page also lists `MasterUsername` and `MasterUserSecret`, which are not read, and no password |
| `rds/describe-db-clusters` | `DBClusters[]`: `DBClusterIdentifier`, `Status`, `Engine`, `EngineVersion`, `Endpoint` (a string); `--max-items`; `--filters` with the name `db-cluster-id` |
| `ecs/list-clusters` | `clusterArns[]`; `--max-items` |
| `ecs/list-services` | `serviceArns[]`; `--cluster`, `--max-items` |
| `ecs/describe-services` | `services[]`: `serviceName`, `serviceArn`, `status`, `runningCount`, `desiredCount`; `--cluster`, `--services` ("up to 10 services"); not paginated |
| `lambda/list-functions` | `Functions[]`: `FunctionName`, `Runtime`, `LastModified` (a string in ISO 8601); `--max-items` |
| `lightsail/get-instances` | `instances[]`: `name`, `state.name`, `bundleId`, `blueprintId`; `nextPageToken`; `--max-items` |
| `lightsail/get-relational-databases` | `relationalDatabases[]`: `name`, `state` (a string), `relationalDatabaseBundleId`, `relationalDatabaseBlueprintId`; `--max-items` |
| `elasticbeanstalk/describe-environments` | `Environments[]`: `EnvironmentName`, `Status`, `Health` (`Green`, `Yellow`, `Red`, `Grey`), `CNAME`; `--max-items`; `--environment-names` |
| `apprunner/list-services` | `ServiceSummaryList[]`: `ServiceName`, `ServiceArn`, `ServiceUrl`, `Status`; `NextToken`; not paginated by the CLI, `--max-results` from 1 to 20 |
| `amplify/list-apps` | `apps[]`: `appId`, `name`, `defaultDomain`; `--max-items` |
| `s3api/list-buckets` | `Buckets[]`: `Name`, `CreationDate`; `--max-items` |
| `cloudfront/list-distributions` | `DistributionList.Items[]`: `Id`, `DomainName`, `Aliases.Items[]`, `Status`, `Enabled`; `--max-items` |
| `route53/list-hosted-zones` | `HostedZones[]`: `Id`, `Name`, `ResourceRecordSetCount`; `--max-items` |

Every one of these pages lists `--profile`, `--region`, `--output` and `--no-cli-pager`
among the global options.

From memory, and not checked against a real `aws`:

- For the pins: that a filter on ids, and Elastic Beanstalk's `--environment-names`,
  answer the things that exist and no error for one that is gone; that EC2's
  `--instance-ids` fails the whole call for one id that is gone, which is why the filter
  is used; and that CloudFormation changes a resource's status only while its stack
  changes, so that the stack's status and `LastUpdatedTime` tell whether the resources
  must be read again.
- For "What is live": that a call with `--max-items` answers `NextToken` at the top when
  it left entries out; that the commands of CloudFront, Route 53 and S3's bucket list run
  with any `--region` of the profile's partition; AWS's words for a state (`running`,
  `available`, `ACTIVE`, `Deployed`, `InProgress`); what CloudFormation gives as the
  physical id of each resource type, by which a resource of an own stack is left out of
  the kinds; the CLI's words for a refused call (`AccessDenied`,
  `UnauthorizedOperation`); that `cloudfront list-distributions` answers no `Items` for
  an account without a distribution; and how large these answers are for an account with
  many resources. One call may print 4 MiB.

- The CLI's words for an ended sign-in of Identity Center and of keys. The sentence of
  `aws login` was seen. One pattern knows them all (`sign_in_ended` in `daemon/cli.ts`). A
  message it does not know reads as `Could not check`, with the CLI's own last line and
  without the button.
- What the sign-in URL of `aws login` holds besides its host and path, and whether the CLI
  prints its lines while it waits or only when it ends. If it holds them back, the log
  shows the URL late.
- The CLI's message when both files are empty.
- That `configure export-credentials` prints credentials, and which `get-*` operations
  answer a secret. The list is a pattern on the name.
- The CLI's words for a cloud stack or a change set that does not exist (`does not exist`,
  `ChangeSetNotFound`). A message the plugin does not know reads as a failure.
- The status reason of a change set without changes (`didn't contain changes`). One the
  plugin does not know reads as a refusal by AWS, with AWS's sentence.
- That a `file://` value of `--template-body` is read from the file by the CLI.
- That a cloud stack in `ROLLBACK_COMPLETE` takes no update, and that the cloud stack's
  own events carry its name as the logical id.
- That an executed change set starts with the cloud stack's own `…_IN_PROGRESS` event.
- In the example: the instance class `db.t4g.micro`, that RDS needs subnets in two
  Availability Zones, and that the example creates a working database at all.
- The service names of a dynamic reference to a secret, `secretsmanager` and
  `ssm-secure`; that `NoEcho` hides a parameter's value; that the engines of an Aurora
  cluster are named `aurora-…`; and that an Aurora cluster does not take
  `PubliclyAccessible`. The page of the cluster says only which type it is valid for.
- That `git fetch` with an explicit refspec writes the remote-tracking ref and
  `FETCH_HEAD` and nothing else. The tests compare the branch, the index and the files.

## Tests

No test calls AWS. `test/fake-aws.ts` is a stand-in for the `aws` command. A test puts it
first on the plugin's `PATH`. It answers from a scenario file: two accounts, an ended
sign-in of each kind, a refusal. Its `login` prints what the real one printed, ends as the
real one without a region, and refuses `--remote`. It records each call with its arguments
and the `AWS_*` variables it saw. So the tests assert that no call ran without `--profile`
and that no call for one project named another project's profile, and that no call held
`--remote`. The agent's variables are read from the fake pi's own process. The other error
texts of the stand-in are written from memory, not recorded.

`test/fake-cloudformation.ts` is the stand-in's CloudFormation. It keeps cloud stacks and
change sets in a file. It computes a change set from the template's text, as AWS does: a
new resource is `Add`, a missing one `Remove`, a changed one `Modify`. The scenario says
which change replaces a resource, which resource fails, the outputs, a change set AWS
refuses to make or to delete, and a wait before it is made. An executed
change set plays out over the following `describe-stacks` calls. The tests assert from the
call record: every call named `--profile` and `--region`; nothing but the plan's own calls
ran before an approval; `execute-change-set` ran once, and only after `approved`.

```sh
pnpm --filter @spinner/plugin-aws test
```

`test/fake-live.ts` is the stand-in's account for "What is live". The scenario says which
account the profile sees (`full`, `every` kind, or `empty`), which cloud stacks exist
with their resources and the time of their last change, which commands AWS refuses, which
fail with a message, and which hang. It can also give a thing another state and take a
thing out of the account, and it answers a command that asks for ids with those alone. Each answer has the fields of the command's page, and a few the plugin must not
show: an instance's other tags, a database's master user and the ARN of its secret. The
stand-in also records when each call started and ended. The tests assert from the
records: every read named `--profile` and `--region`; the guard's own rule for an agent's
shell lets every recorded call run, so none changes anything; at most 4 ran at once; no
tag's value, no master user and no secret is in an answer or in the store. They also
assert the calls of each read: the default read with no pin, with a stack, with three
pins of two kinds and with a stack that failed, and that no kind is read before the whole
account is asked for. The clock of the 30 and 10 second bounds is the test's own.

`fixture/index.ts` is the plugin on the UI's fixture server. For "What is live" it answers
a cloud stack of Spinner's own and the pins made in the page, and for the whole account
one small account, the same at every ask: an instance that runs and one that is stopped,
a database AWS works on, and a kind that could not be read. `POST
/projects/<name>/aws/fixture/scenario` with `{ "scenario": "expired" }` switches the
fixture's machine: `ready`, `no-cli`, `expired`, `mismatch`. `POST
/projects/<name>/aws/fixture/cloud` with `{ "cloud": "applying" }` switches the project's
cloud: `none`, `waiting`, `waiting-prod`, `applying`, `ok`, `failed`, `refused`.
