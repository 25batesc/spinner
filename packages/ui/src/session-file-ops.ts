// The browser's writes: move, rename, trash, and a drop from the desktop. The reader does
// not call these; the browser parent does, and reports the note back.
import { useEffect, useState } from "react";

import {
    UPLOAD_BYTES_MAX,
    type SessionFileEntry,
    type SessionFileMoved,
} from "@spinner/protocol";

import {
    DROP_FILES_MAX,
    pathAfterMove,
    restoreNote,
    spareName,
    trashNote,
    UNDO_OFFER_MS,
} from "./file-browser.ts";
import {
    createSessionFolder,
    downloadSessionFile,
    moveSessionFiles,
    putSessionFile,
    renameSessionFile,
    revealSessionFile,
    trashSessionFiles,
    untrashSessionFiles,
} from "./remote.ts";
import { ALL_COMMENTS } from "./SessionFileTree.tsx";
import { folderOf } from "./session-files.ts";

export interface FileNote {
    text: string;
    bad: boolean;
    /** How long a quiet note stays. Absent uses the view's short timer. */
    shownMs?: number;
}

export interface SessionFileOpsArgs {
    dir: string;
    root: string | undefined;
    entries: readonly SessionFileEntry[] | undefined;
    picked: string | null;
    setPicked: (path: string) => void;
    bump: () => void;
    setSelected: (paths: string[]) => void;
    setAnchor: (path: string | null) => void;
    setNote: (note: FileNote | null) => void;
    setNoteReveal: (path: string | null) => void;
    /** Scrolls the selected row into view after a restore. */
    bumpScroll: () => void;
}

export interface SessionFileOps {
    onMove: (from: string[], folder: string) => void;
    onRename: (path: string, name: string) => void;
    onNewFolder: (path: string) => void;
    onTrash: (paths: string[]) => void;
    onReveal: (path: string) => void;
    onDownload: (path: string) => void;
    onCopy: (path: string) => void;
    onDropFiles: (folder: string, files: File[]) => void;
    /** Puts the last trash back. Absent when that offer has ended. */
    onUndo?: (() => void) | undefined;
    forgetUndo: () => void;
}

function reason(failure: unknown): string {
    return failure instanceof Error ? failure.message : String(failure);
}

function absolutePath(root: string | undefined, path: string): string {
    if (root === undefined || root === "") {
        return path;
    }
    return path === "" ? root : `${root}/${path}`;
}

async function fileBase64(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = "";
    const step = 0x8000;
    for (let index = 0; index < bytes.length; index += step) {
        binary += String.fromCharCode(...bytes.subarray(index, index + step));
    }
    return btoa(binary);
}

async function dropFiles(
    dir: string,
    folder: string,
    files: File[],
    entries: readonly SessionFileEntry[],
    say: (text: string, bad: boolean) => void,
): Promise<boolean> {
    if (files.length > DROP_FILES_MAX) {
        say(`A drop can add at most ${DROP_FILES_MAX} files`, true);
        return false;
    }
    const taken = new Set(entries
        .filter((entry) => folderOf(entry.path) === folder)
        .map((entry) => entry.path.slice(entry.path.lastIndexOf("/") + 1)));
    const problems: string[] = [];
    let wrote = 0;
    for (const file of files) {
        if (file.size > UPLOAD_BYTES_MAX) {
            problems.push(`${file.name} is larger than 10 MB`);
            continue;
        }
        const name = spareName(file.name, taken);
        taken.add(name);
        try {
            await putSessionFile(dir, folder, name, await fileBase64(file));
            wrote += 1;
        } catch (failure) {
            problems.push(reason(failure));
        }
    }
    if (problems.length > 0) {
        say(problems[0] ?? "The drop failed", true);
    } else {
        say(`Added ${wrote} ${wrote === 1 ? "file" : "files"}`, false);
    }
    return wrote > 0;
}

function reversed(pairs: readonly SessionFileMoved[]): SessionFileMoved[] {
    return pairs.map((item) => ({ from: item.to, to: item.from }));
}

export function useSessionFileOps(args: SessionFileOpsArgs): SessionFileOps {
    const {
        dir, root, entries, picked, setPicked, bump, bumpScroll,
        setSelected, setAnchor, setNote, setNoteReveal,
    } = args;
    const [undo, setUndo] = useState<SessionFileMoved[] | null>(null);
    const forgetUndo = () => setUndo(null);
    useEffect(() => {
        setUndo(null);
    }, [dir]);
    useEffect(() => {
        if (undo === null) {
            return;
        }
        const timer = window.setTimeout(() => {
            setUndo(null);
            setNoteReveal(null);
            setNote(null);
        }, UNDO_OFFER_MS);
        return () => window.clearTimeout(timer);
    }, [undo, setNote, setNoteReveal]);
    const fail = (failure: unknown) => {
        setNoteReveal(null);
        setNote({ text: reason(failure), bad: true });
    };
    const filed = (moved: SessionFileMoved[]) => {
        setSelected(moved.map((item) => item.to));
        setAnchor(moved[0]?.to ?? null);
        if (picked !== null && picked !== ALL_COMMENTS) {
            const next = pathAfterMove(picked, moved);
            if (next !== null) {
                setPicked(next);
            }
        }
        bump();
    };
    const act = <Value,>(work: Promise<Value>, done: (value: Value) => string) => {
        forgetUndo();
        work.then(
            (value) => setNote({ text: done(value), bad: false }),
            (failure: unknown) => setNote({ text: reason(failure), bad: true }),
        );
    };
    const onUndo = undo === null ? undefined : () => {
        const pairs = undo;
        setUndo(null);
        untrashSessionFiles(dir, reversed(pairs)).then(
            (body) => {
                filed(body.restored);
                setNoteReveal(null);
                setNote({ text: restoreNote(body.restored.length), bad: false });
                bumpScroll();
            },
            fail,
        );
    };
    return {
        forgetUndo,
        onUndo,
        onMove: (from, folder) => {
            forgetUndo();
            moveSessionFiles(dir, from, folder).then(
                (body) => {
                    filed(body.moved);
                    setNoteReveal(null);
                    setNote({ text: `Moved ${body.moved.length} items`, bad: false });
                },
                fail,
            );
        },
        onRename: (path, name) => {
            forgetUndo();
            renameSessionFile(dir, path, name).then(
                (body) => filed([{ from: path, to: body.path }]),
                fail,
            );
        },
        onNewFolder: (path) => {
            forgetUndo();
            createSessionFolder(dir, path).then(
                (body) => {
                    setSelected([body.path]);
                    setAnchor(body.path);
                    bump();
                },
                fail,
            );
        },
        onTrash: (paths) => {
            forgetUndo();
            trashSessionFiles(dir, paths).then(
                (body) => {
                    if (picked !== null && picked !== ALL_COMMENTS) {
                        const next = pathAfterMove(picked, body.trashed);
                        if (next !== null) {
                            setPicked(next);
                        }
                    }
                    bump();
                    setUndo(body.trashed);
                    setNoteReveal(body.trashed[0]?.to ?? null);
                    setNote({
                        text: trashNote(body.trashed.length),
                        bad: false,
                        shownMs: UNDO_OFFER_MS,
                    });
                },
                fail,
            );
        },
        onReveal: (path) => act(revealSessionFile(dir, path), () => "shown"),
        onDownload: (path) => act(downloadSessionFile(dir, path), (saved) => `saved to ${saved}`),
        onCopy: (path) => act(
            navigator.clipboard.writeText(absolutePath(root, path)),
            () => "path copied",
        ),
        onDropFiles: (folder, files) => {
            forgetUndo();
            void dropFiles(dir, folder, files, entries ?? [], (text, bad) => {
                setNoteReveal(null);
                setNote({ text, bad });
            }).then((wrote) => {
                if (wrote) {
                    bump();
                }
            });
        },
    };
}
