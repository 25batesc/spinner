// The terminal routes use the daemon-wide gate. This file re-exports it so a terminal
// caller and the HTTP gate stay one implementation.
export {
    CORS_ALLOW_HEADERS,
    CORS_ALLOW_METHODS,
    EXTRA_ORIGINS_MAX,
    UI_ORIGINS_ENV,
    daemon_origin,
    extra_origins,
    gate_request,
    gate_terminal,
    host_allowed,
    is_terminal_http,
    origin_allowed,
    terminal_socket_path,
    type GateInput,
    type GateResult,
} from "../gate.js";
