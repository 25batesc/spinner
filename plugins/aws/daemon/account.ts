// The account check: the one function the plugin calls wherever it is about to use a
// profile for a project. It asks AWS who the profile is now and compares the account with
// the one the operator confirmed. A profile that someone edited to point at another
// account, or a name that now means another sign-in, is refused with both ids shown.
import { mismatch_sentence, type AwsIdentity, type AwsSignIn } from "../protocol/aws.js";
import { caller_identity, type RunAws } from "./cli.js";

/**
 * Where the sign-in of `bound.profile` stands against `bound.account`. Only `live` lets a
 * caller go on. It never throws.
 */
export async function check_account(
    run: RunAws,
    bound: Pick<AwsIdentity, "profile" | "account">,
    region = "",
): Promise<AwsSignIn> {
    const caller = await caller_identity(run, bound.profile, region);
    if (!caller.ok) {
        return caller.why === "expired"
            ? { state: "expired", detail: caller.detail }
            : { state: "unknown", detail: caller.detail };
    }
    if (caller.account !== bound.account) {
        const detail = mismatch_sentence(bound.profile, caller.account, bound.account);
        return { state: "mismatch", found: caller.account, detail };
    }
    return { state: "live", arn: caller.arn };
}
