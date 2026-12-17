// `Accounts` on a project's page: the accounts the spec names, each entered once on this
// machine. The daemon never sends a value back, so an input is never filled from it: an
// entered account shows `Entered.` and nothing of what was typed.
import { useContext, useState, type FormEvent } from "react";

import type { ProjectAccountView } from "@spinner/protocol";

import { putSettings } from "./events-client.ts";
import { PluginSettings } from "./PluginSlots.tsx";
import { accountRequest, autoSignIn, isSecretField, withAutoSignIn } from "./preview-login.ts";
import { SettingRow } from "./SettingRow.tsx";
import {
    deleteProjectAccount, fetchProjectAccounts, putProjectAccount, useLoaded,
} from "./remote.ts";
import { daemonSentence } from "./session-cards.ts";
import "./project-share.css";

/** The section's element id: the check list's account lines scroll to it. */
export const ACCOUNTS_ID = "project-accounts";

export function ProjectAccounts({ name }: { name: string }) {
    const loaded = useLoaded(name, (signal) => fetchProjectAccounts(name, signal));
    // The answer of a save or a removal, which is newer than what the page loaded.
    const [changed, setChanged] = useState<ProjectAccountView[] | null>(null);
    const accounts = changed ?? loaded.value;
    if (accounts === undefined || accounts.length === 0) {
        // A project without `accounts` has no section; a failed read says so once.
        return loaded.error === null ? null : <p className="ps-fail">{loaded.error}</p>;
    }
    return (
        <section className="hub-section" id={ACCOUNTS_ID}>
            <h3 className="ui-label">Accounts</h3>
            <p className="pa-where muted">
                Spinner keeps these accounts on this Mac in <code>accounts/{name}.json</code>
                {" "}under your Spinner home. Only your user can read the file.
                The project file never contains the values.
            </p>
            <ul className="pa-list ui-group">
                {accounts.some((account) => account.services.length > 0) && (
                    <AutoSignInRow project={name} />
                )}
                {accounts.map((account) => (
                    <AccountRow
                        key={account.name}
                        project={name}
                        account={account}
                        onChanged={setChanged}
                    />
                ))}
            </ul>
        </section>
    );
}

function AutoSignInRow({ project }: { project: string }) {
    const settings = useContext(PluginSettings);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    if (settings === null) {
        return null;
    }
    const on = autoSignIn(settings, project);
    const toggle = () => {
        setSaving(true);
        setError(null);
        void putSettings(withAutoSignIn(settings, project, !on))
            .catch((failure: unknown) => setError(daemonSentence(failure)))
            .finally(() => setSaving(false));
    };
    return (
        <li>
            <SettingRow
                title="Auto sign-in"
                hint="Use saved accounts when opening previews for this project."
                switchRow
            >
                <span className="set-switch">
                    <button
                        type="button"
                        className="ui-toggle"
                        aria-label="Auto sign-in"
                        aria-pressed={on}
                        disabled={saving}
                        onClick={toggle}
                    />
                    <span>{on ? "On" : "Off"}</span>
                </span>
            </SettingRow>
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
        </li>
    );
}

function AccountRow({ project, account, onChanged }: {
    project: string;
    account: ProjectAccountView;
    onChanged: (accounts: ProjectAccountView[]) => void;
}) {
    const [editing, setEditing] = useState(false);
    const [typed, setTyped] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const request = accountRequest(account.fields, typed);
    const settle = (work: Promise<ProjectAccountView[]>) => {
        setBusy(true);
        setError(null);
        work.then(
            (accounts) => {
                // What was typed leaves the page with the save.
                setTyped({});
                setEditing(false);
                onChanged(accounts);
            },
            (failure: unknown) => setError(daemonSentence(failure)),
        ).finally(() => setBusy(false));
    };
    const save = (event: FormEvent) => {
        event.preventDefault();
        if (request !== null) {
            settle(putProjectAccount(project, account.name, request));
        }
    };
    const used = account.services.length === 0
        ? "No service signs in with it."
        : `Signs in to ${account.services.join(", ")}.`;
    return (
        <li className="pa-row" data-account={account.name} data-entered={account.entered}>
            <p className="pa-label">
                <span className="pa-name">{account.label}</span>
                <span className="muted">{used}</span>
            </p>
            {account.entered && !editing ? (
                <p className="pa-entered">
                    <span role="status">Entered.</span>
                    <button type="button" className="ui-btn" onClick={() => setEditing(true)}>
                        Change
                    </button>
                    <button
                        type="button"
                        className="ui-btn"
                        disabled={busy}
                        onClick={() => settle(deleteProjectAccount(project, account.name))}
                    >
                        Remove
                    </button>
                </p>
            ) : (
                <form className="pa-form" onSubmit={save} aria-label={account.label}>
                    {account.fields.map((field) => (
                        <label key={field} className="pa-field">
                            <span>{field}</span>
                            <input
                                className="ui-input"
                                type={isSecretField(field) ? "password" : "text"}
                                name={`${account.name}-${field}`}
                                autoComplete="off"
                                spellCheck={false}
                                value={typed[field] ?? ""}
                                onChange={(event) => {
                                    setTyped((old) => ({ ...old, [field]: event.target.value }));
                                }}
                            />
                        </label>
                    ))}
                    <div className="pa-actions">
                        <button
                            type="submit"
                            className="ui-btn ui-btn-primary"
                            disabled={busy || request === null}
                        >
                            Save
                        </button>
                        {account.entered && (
                            <button
                                type="button"
                                className="ui-btn"
                                onClick={() => {
                                    setTyped({});
                                    setEditing(false);
                                }}
                            >
                                Cancel
                            </button>
                        )}
                    </div>
                </form>
            )}
            {error !== null && <p className="ps-fail" role="alert">{error}</p>}
        </li>
    );
}
