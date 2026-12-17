// The preload: puts `window.spinnerDesktop` on the page through `contextBridge` and nothing
// else. The page never sees an Electron API; every call is an IPC invoke the main process
// validates. The file is CommonJS because a sandboxed preload cannot load ESM; the channel
// names repeat `ipc.ts` and `ipc.test.ts` keeps them equal.
// A sandboxed preload is CommonJS; `verbatimModuleSyntax` allows only this import form here.
// eslint-disable-next-line @typescript-eslint/no-require-imports
import electron = require("electron");
import type {
    DaemonStatus,
    PaneEvent,
    PaneName,
    PreviewEvent,
    PreviewKey,
    PreviewPoint,
    PreviewRect,
    SpinnerDesktop,
    ZoomDirection,
} from "@spinner/protocol";

const { contextBridge, ipcRenderer } = electron;

const IPC = {
    previews_set: "previews:set",
    previews_show: "previews:show",
    previews_hide: "previews:hide",
    previews_reload: "previews:reload",
    previews_open_external: "previews:openExternal",
    previews_devtools: "previews:devtools",
    previews_pop_out: "previews:popOut",
    previews_dock_back: "previews:dockBack",
    previews_navigate: "previews:navigate",
    previews_back: "previews:back",
    previews_forward: "previews:forward",
    previews_zoom: "previews:zoom",
    previews_find: "previews:find",
    previews_clear_storage: "previews:clearStorage",
    previews_capture: "previews:capture",
    previews_inspect: "previews:inspect",
    previews_event: "previews:event",
    panes_pop_out: "panes:popOut",
    panes_dock_back: "panes:dockBack",
    panes_list: "panes:list",
    panes_event: "panes:event",
    daemon_status: "daemon:status",
    daemon_event: "daemon:event",
    sessions_focus: "sessions:focus",
    text_menu: "menu:text",
} as const;

/** `ipcRenderer.on` listeners get the event first; the page's listener wants the payload only. */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: T) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => {
        ipcRenderer.removeListener(channel, wrapped);
    };
}

const bridge: SpinnerDesktop = {
    textMenu: ({ selected, code, reply }) =>
        ipcRenderer.invoke(IPC.text_menu, selected, code, reply),
    previews: {
        set: (key: PreviewKey, url: string, rect: PreviewRect) =>
            ipcRenderer.invoke(IPC.previews_set, key, url, rect),
        show: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_show, key),
        hide: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_hide, key),
        reload: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_reload, key),
        openExternal: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_open_external, key),
        devtools: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_devtools, key),
        popOut: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_pop_out, key),
        dockBack: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_dock_back, key),
        navigate: (key: PreviewKey, url: string) =>
            ipcRenderer.invoke(IPC.previews_navigate, key, url),
        back: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_back, key),
        forward: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_forward, key),
        zoom: (key: PreviewKey, direction: ZoomDirection) =>
            ipcRenderer.invoke(IPC.previews_zoom, key, direction),
        find: (key: PreviewKey, text: string | null) =>
            ipcRenderer.invoke(IPC.previews_find, key, text),
        clearStorage: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_clear_storage, key),
        capture: (key: PreviewKey) => ipcRenderer.invoke(IPC.previews_capture, key),
        inspect: (key: PreviewKey, point: PreviewPoint) =>
            ipcRenderer.invoke(IPC.previews_inspect, key, point),
        subscribe: (listener: (event: PreviewEvent) => void) =>
            subscribe(IPC.previews_event, listener),
    },
    panes: {
        popOut: (pane: PaneName, session: string) =>
            ipcRenderer.invoke(IPC.panes_pop_out, pane, session),
        dockBack: (pane: PaneName, session: string) =>
            ipcRenderer.invoke(IPC.panes_dock_back, pane, session),
        list: () => ipcRenderer.invoke(IPC.panes_list),
        subscribe: (listener: (event: PaneEvent) => void) =>
            subscribe(IPC.panes_event, listener),
    },
    daemon: {
        status: () => ipcRenderer.invoke(IPC.daemon_status),
        subscribe: (listener: (status: DaemonStatus) => void) =>
            subscribe(IPC.daemon_event, listener),
    },
    sessions: {
        subscribeFocus: (listener: (session: string) => void) =>
            subscribe(IPC.sessions_focus, listener),
    },
    files: {
        pathOf: (file: File) => electron.webUtils.getPathForFile(file),
    },
};

contextBridge.exposeInMainWorld("spinnerDesktop", bridge);
