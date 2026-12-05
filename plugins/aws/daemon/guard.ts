// The `bash` guard of the AWS plugin: which `aws` commands an agent may run in its shell.
// The pi extension asks the daemon about a command that matches `GUARD_TRIGGER`, and the
// daemon asks `check_command` here.
//
// What it allows, for an agent of a bound project: an `aws` command whose operation reads
// (`describe-*`, `list-*`, `get-*`, `lookup-*`, `filter-*`, `wait`, `tail`, `help`,
// `s3 ls`, `sts get-caller-identity`), and `aws configure list`, `list-profiles` and `get`.
// What it refuses by name: any other `aws configure`, `aws sso`, a read that answers a
// secret (`secretsmanager get-secret-value`, `ssm get-parameter*` with `--with-decryption`,
// a `get-*` that mints a token, a password or credentials), `ssm start-session`,
// `export-credentials`, `--profile` with a name that is not the one agents of this project
// use, and a command that sets, exports or unsets an `AWS_*` variable. Every other `aws`
// command is a change, and is refused with the sentence that says where a change goes. In
// a project that is not bound, every `aws` command that needs credentials is refused.
//
// What passes it. This is a guard against a mistake and against an agent misled by text it
// read; it is not a boundary, and an agent runs as the same macOS user as the operator. It
// reads the command line of the `bash` tool and nothing else, so it does not see:
//   - a script file that calls `aws`, or one that sets `AWS_PROFILE` inside itself;
//   - an SDK: Python with boto3, Node with the AWS SDK, Terraform, the CDK;
//   - an alias, a shell function, a symlink or a copy of `aws` under another name;
//   - a command line put together at run time (`a=aws; $a s3 rm …`, `$(echo aws) …`,
//     base64, a here-string to an interpreter other than `bash -c`, `sh -c`, `eval`);
//   - `python -m awscli`, and the `write`/`edit` tools making a file that is run later.
// What bounds those is what the profile itself may do in AWS, which is why the project's
// page offers a read-only profile for agents.
import { CHANGE_REFUSAL } from "../protocol/aws.js";
import type { AgentAccess } from "./agent.js";

/**
 * The cheap pattern the extension tests every command with: the word `aws`, or any
 * `AWS_` name. A match costs one local round trip; `check_command` then reads the command
 * properly, so a command that only mentions `aws` in a string is asked about and allowed.
 */
export const GUARD_TRIGGER = "(^|[^\\w.-])aws([^\\w.-]|$)|AWS_";

/** Upper bound on simple commands read from one command line, nested ones among them. */
const COMMANDS_MAX = 200;
/** How deep `bash -c "…"` inside `bash -c "…"` is followed. */
const NESTING_MAX = 4;

/**
 * The simple commands of a shell command line, each as its words with the quotes taken
 * off. It splits at `;`, `&`, `|`, a newline and parentheses, and reads what `$( … )` and
 * backticks hold as commands of their own, also inside double quotes. It is not a shell:
 * it expands nothing.
 */
export function simple_commands(text: string): string[][] {
    const commands: string[][] = [];
    let words: string[] = [];
    let word: string | null = null;
    let mode: "plain" | "single" | "double" = "plain";
    /** The substitutions that are open: what closes each, and the mode to return to. */
    const open: { close: ")" | "`"; back: "plain" | "double" }[] = [];
    const end_word = (): void => {
        if (word !== null) {
            words.push(word);
            word = null;
        }
    };
    const end_command = (): void => {
        end_word();
        if (words.length > 0 && commands.length < COMMANDS_MAX) {
            commands.push(words);
        }
        words = [];
    };
    const substitute = (close: ")" | "`", back: "plain" | "double"): void => {
        end_command();
        open.push({ close, back });
        mode = "plain";
    };
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index] ?? "";
        const next = text[index + 1];
        if (mode === "single") {
            if (char === "'") {
                mode = "plain";
            } else {
                word = (word ?? "") + char;
            }
        } else if (char === "\\" && next !== undefined) {
            word = (word ?? "") + next;
            index += 1;
        } else if (char === "$" && next === "(") {
            substitute(")", mode);
            index += 1;
        } else if (char === "`" && open.at(-1)?.close !== "`") {
            substitute("`", mode);
        } else if (mode === "double") {
            if (char === '"') {
                mode = "plain";
            } else {
                word = (word ?? "") + char;
            }
        } else if (char === "'" || char === '"') {
            word ??= "";
            mode = char === "'" ? "single" : "double";
        } else if (char === "`" || (char === ")" && open.at(-1)?.close === ")")) {
            end_command();
            mode = open.pop()?.back ?? "plain";
        } else if (";&|()\n".includes(char)) {
            end_command();
        } else if (/\s/.test(char)) {
            end_word();
        } else {
            word = (word ?? "") + char;
        }
    }
    end_command();
    return commands;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const AWS_NAME = /^AWS_[A-Za-z0-9_]*(=|$)/;
/** Words that stand in front of the program they run. */
const PREFIX_WORDS: readonly string[] = [
    "env", "sudo", "command", "exec", "nohup", "time", "nice", "timeout", "xargs", "watch",
    "builtin", "{", "!", "if", "then", "else", "elif", "do", "while", "until",
];
/** Builtins that set, export or remove a variable. */
const VARIABLE_WORDS: readonly string[] = [
    "export", "unset", "declare", "typeset", "readonly", "local", "set", "env",
];
const SHELLS: readonly string[] = ["bash", "sh", "zsh", "dash", "ksh"];

function is_aws(word: string): boolean {
    return word === "aws" || word.endsWith("/aws");
}

/** The index of the program a simple command runs, past assignments and prefix words. */
function program_index(words: readonly string[]): number {
    let index = 0;
    while (index < words.length) {
        const word = words[index] ?? "";
        const skipped = ASSIGNMENT.test(word) || PREFIX_WORDS.includes(word) ||
            word.startsWith("-") || /^\d+[smhd]?$/.test(word);
        if (!skipped) {
            break;
        }
        // `env -u NAME` and `xargs -I NAME`: the option's value is not the program.
        index += word === "-u" || word === "-I" || word === "-n" ? 2 : 1;
    }
    return index;
}

/** The `AWS_*` variable a simple command sets, exports or removes; null for none. */
function variable_changed(words: readonly string[]): string | null {
    const program = program_index(words);
    const assigned = words.slice(0, program).find((word) => AWS_NAME.test(word));
    if (assigned !== undefined) {
        return assigned.split("=")[0] ?? assigned;
    }
    if (!VARIABLE_WORDS.includes(words[0] ?? "")) {
        return null;
    }
    const named = words.slice(1).find((word) => AWS_NAME.test(word));
    return named === undefined ? null : (named.split("=")[0] ?? named);
}

/** Options of `aws` itself that take a value, so the value is not read as the service. */
const VALUE_OPTIONS: readonly string[] = [
    "--profile", "--region", "--output", "--query", "--endpoint-url", "--color",
    "--ca-bundle", "--cli-read-timeout", "--cli-connect-timeout", "--cli-binary-format",
];

interface AwsCall {
    service: string;
    operation: string;
    /** The third word, as `region` of `aws configure get region`. */
    target: string;
    /** Every `--profile` the command names. */
    profiles: string[];
    words: readonly string[];
}

/** An `aws` command line after the word `aws`: the service, the operation, the profiles. */
function aws_call(args: readonly string[]): AwsCall {
    const positional: string[] = [];
    const profiles: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index] ?? "";
        if (word.startsWith("--profile=")) {
            profiles.push(word.slice("--profile=".length));
        } else if (word === "--profile") {
            profiles.push(args[index + 1] ?? "");
            index += 1;
        } else if (VALUE_OPTIONS.includes(word)) {
            index += 1;
        } else if (!word.startsWith("-")) {
            positional.push(word);
        }
    }
    const [service = "", operation = "", target = ""] = positional;
    return { service, operation, target, profiles, words: args };
}

const READ_OPERATION = /^(describe|list|get|lookup|filter)-|^(wait|tail|help)$/;
/** A `get-*` that answers a secret: a secret's value, a token, a password, credentials. */
const SECRET_OPERATION = /^(batch-)?get-.*(secret-value|token|password|credential)/;
const CONFIGURE_READS: readonly string[] = ["list", "list-profiles", "get"];
/** Settings `aws configure get` would print in clear text. */
const SECRET_SETTING = /secret|token/i;

function refused(what: string, why: string): string {
    return `\`${what}\` is refused for agents: ${why}`;
}

/** True for a call that needs no credentials: the help, the version, a read of the config. */
function needs_no_credentials(call: AwsCall): boolean {
    return call.service === "" || call.service === "help" || call.operation === "help" ||
        (call.service === "configure" && CONFIGURE_READS.includes(call.operation));
}

/** The refusal of one `aws` call, or null when an agent may run it. */
function check_call(call: AwsCall, access: AgentAccess): string | null {
    const { service, operation } = call;
    const named = `aws ${service} ${operation}`.trim();
    if (call.words.includes("export-credentials")) {
        return refused("aws configure export-credentials", "it prints the credentials themselves.");
    }
    if (service === "configure" && operation === "get" && SECRET_SETTING.test(call.target)) {
        return refused(`${named} ${call.target}`, "it prints a secret.");
    }
    if (service === "configure" && !CONFIGURE_READS.includes(operation) && operation !== "help") {
        return refused(named, "the profiles of this machine are the operator's to change.");
    }
    if (!access.bound) {
        return needs_no_credentials(call) ? null : access.why;
    }
    const stranger = call.profiles.find((profile) => profile !== access.profile);
    if (stranger !== undefined) {
        return refused(
            `--profile ${stranger}`,
            `this project's agents use the profile ${access.profile}, which is set for you. ` +
                "Leave --profile out.",
        );
    }
    if (service === "sso") {
        return refused(named, "a sign-in is the operator's. If the sign-in ended, stop and " +
            "tell the operator.");
    }
    if (SECRET_OPERATION.test(operation)) {
        return refused(named, "it answers a secret's value. Never print or read one.");
    }
    if (service === "ssm" && operation.startsWith("get-parameter") &&
        call.words.includes("--with-decryption")) {
        return refused(`${named} --with-decryption`, "it answers a secret's value. Leave " +
            "--with-decryption out, or do not read it.");
    }
    if (service === "ssm" && operation === "start-session") {
        return refused(named, "a session on a machine is not a read.");
    }
    const read = needs_no_credentials(call) || READ_OPERATION.test(operation) ||
        (service === "s3" && operation === "ls");
    return read ? null : CHANGE_REFUSAL;
}

/**
 * The refusal of a `bash` command of an agent, or null when it may run. `access` is what
 * the session's agents may use of AWS now.
 */
export function check_command(command: string, access: AgentAccess, depth = 0): string | null {
    for (const words of simple_commands(command)) {
        const variable = variable_changed(words);
        if (variable !== null) {
            return refused(variable, "Spinner sets the AWS variables of this project's agents. " +
                "Do not set, export or unset one.");
        }
        const program = program_index(words);
        const name = words[program] ?? "";
        const args = words.slice(program + 1);
        if (is_aws(name)) {
            const refusal = check_call(aws_call(args), access);
            if (refusal !== null) {
                return refusal;
            }
        } else if (depth < NESTING_MAX && (name === "eval" || SHELLS.includes(name))) {
            // `bash -c "aws …"` and `eval "aws …"` run their words as a command line.
            const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
            const script = name === "eval" ? args.join(" ") : args[flag + 1];
            const inline = name === "eval" || flag !== -1;
            const refusal = inline && script !== undefined
                ? check_command(script, access, depth + 1)
                : null;
            if (refusal !== null) {
                return refusal;
            }
        }
    }
    return null;
}
