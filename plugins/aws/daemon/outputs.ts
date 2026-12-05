// What a cloud stack's outputs become before the plugin stores or shows one. An output is
// a name and a value the template's author chose to publish: an endpoint, a port, the name
// of a secret. It is shown as it is. A template can also publish a secret by mistake, and
// a stored secret is one that leaks, so an output that looks like one is never kept: the
// record has its key and the word `hidden`, and the value stays in AWS.
//
// The rule. Hidden by its key: the key holds `password`, `passwd`, `secret`, `token`,
// `credential`, `private`, `apikey` or `accesskey` (any case, `_` and `-` ignored), unless
// it ends in `Arn`, `Name` or `Id`, which name a secret and are not one. Hidden by its
// value: it holds an AWS access key id (`AKIA…` or `ASIA…` and sixteen more characters), a
// PEM block's first line, or an address with a user and a password before the `@`.
import {
    OUTPUTS_MAX, OUTPUT_VALUE_CHARS_MAX, type AwsOutput,
} from "../protocol/plans.js";

const SECRET_KEY = /password|passwd|secret|token|credential|private|apikey|accesskey/i;
const NAMES_A_SECRET = /(arn|name|id)$/i;
const SECRET_VALUE = /\b(AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN [A-Z ]+-----|:\/\/[^/\s:@]+:[^/\s@]+@/;

/** True for an output whose key or value looks like a secret. */
export function looks_secret(key: string, value: string): boolean {
    const plain = key.replace(/[_-]/g, "");
    return (SECRET_KEY.test(plain) && !NAMES_A_SECRET.test(plain)) || SECRET_VALUE.test(value);
}

/** The outputs as the record keeps them: bounded, cut, and without a value that looks secret. */
export function shown_outputs(outputs: readonly { key: string; value: string }[]): AwsOutput[] {
    return outputs.slice(0, OUTPUTS_MAX).map(({ key, value }) => looks_secret(key, value)
        ? { key, value: "", hidden: true }
        : { key, value: value.slice(0, OUTPUT_VALUE_CHARS_MAX), hidden: false });
}
