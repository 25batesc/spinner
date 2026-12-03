// The sample web page: one HTML page that lists the items from the API and says which
// session it runs in. The page is rendered on the server from the internal API URL, so a
// plain `curl` through the proxy shows the data without a browser. `/login` is a small
// sign-in form that sets a cookie, so the spec's `login` block has a live form to fill
// (docs/STACK_SPEC.md, "Signing in to previews"). Any email signs in; the password is
// `sample`. Nothing is stored.
import { createServer } from "node:http";

const port = Number.parseInt(process.env.PORT ?? "8080", 10);
const session_id = process.env.SESSION_ID ?? "unknown";
const api_url = process.env.API_URL ?? "http://api:3000";
const public_api_url = process.env.PUBLIC_API_URL ?? api_url;

const PASSWORD = "sample";
const COOKIE = "sample_user";
/** A form body is an email and a password; anything longer is not this form. */
const FORM_BYTES_MAX = 4096;

/** The email the cookie carries, or null when the request is not signed in. */
function signed_in_as(request) {
    const cookies = (request.headers.cookie ?? "").split(";").map((part) => part.trim());
    const mine = cookies.find((part) => part.startsWith(`${COOKIE}=`));
    return mine === undefined ? null : decodeURIComponent(mine.slice(COOKIE.length + 1));
}

function login_page(message) {
    return `<!doctype html>
<title>sample · sign in</title>
<h1>Sign in to the sample</h1>
${message === null ? "" : `<p class="error">${escape_html(message)}</p>`}
<form method="post" action="/login">
<p><label>Email <input type="email" name="email" autocomplete="username"></label></p>
<p><label>Password <input type="password" name="password"></label></p>
<p><button type="submit">Sign in</button></p>
</form>
<p>Any email signs in; the password is <code>${PASSWORD}</code>.</p>
`;
}

function send_html(response, status, html, headers = {}) {
    response.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
    response.end(html);
}

function redirect(response, to, headers = {}) {
    response.writeHead(303, { location: to, ...headers });
    response.end();
}

function read_form(request) {
    return new Promise((resolve) => {
        let text = "";
        request.setEncoding("utf8");
        request.on("data", (chunk) => {
            if (text.length <= FORM_BYTES_MAX) {
                text += chunk;
            }
        });
        request.on("end", () => resolve(parse_form(text.slice(0, FORM_BYTES_MAX))));
    });
}

/** `a=1&b=2` as a mapping, each part decoded as a form sends it. */
function parse_form(text) {
    const fields = {};
    for (const part of text.split("&")) {
        const [key, value = ""] = part.split("=");
        fields[decodeURIComponent(key)] = decodeURIComponent(value.replaceAll("+", " "));
    }
    return fields;
}

/** `/login` and `/logout`. Returns true when the request was one of them. */
async function handle_login(request, response, path) {
    if (path === "/logout") {
        redirect(response, "/login", { "set-cookie": `${COOKIE}=; Path=/; Max-Age=0` });
        return true;
    }
    if (path !== "/login") {
        return false;
    }
    if (request.method !== "POST") {
        // A signed-in visitor has no use for the form: the app leaves its login page.
        if (signed_in_as(request) !== null) {
            redirect(response, "/");
        } else {
            send_html(response, 200, login_page(null));
        }
        return true;
    }
    const form = await read_form(request);
    const email = form.email ?? "";
    if (email === "" || form.password !== PASSWORD) {
        send_html(response, 401, login_page("That email and password do not sign in."));
        return true;
    }
    const cookie = `${COOKIE}=${encodeURIComponent(email)}; Path=/; HttpOnly; SameSite=Lax`;
    redirect(response, "/", { "set-cookie": cookie });
    return true;
}

const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://sample").pathname;
    if (await handle_login(request, response, path)) {
        return;
    }
    const user = signed_in_as(request);
    const who =
        user === null
            ? '<p class="who">Not signed in. <a href="/login">Sign in</a></p>'
            : `<p class="who">Signed in as ${escape_html(user)}. ` +
              '<a href="/logout">Sign out</a></p>';
    let items = [];
    let problem = null;
    try {
        const reply = await fetch(`${api_url}/items`);
        const body = await reply.json();
        items = body.items ?? [];
    } catch (error) {
        problem = error instanceof Error ? error.message : String(error);
    }
    const rows = items.map((item) => `<li>${item.id}. ${escape_html(item.name)}</li>`);
    const body =
        problem === null
            ? `<ul>\n${rows.join("\n")}\n</ul>`
            : `<p class="error">API error: ${escape_html(problem)}</p>`;
    const html = `<!doctype html>
<title>sample · ${session_id}</title>
<h1>sample stack, session ${session_id}</h1>
${who}
<p>API: <a href="${public_api_url}/items">${public_api_url}/items</a></p>
${body}
`;
    const status = problem === null ? 200 : 502;
    response.writeHead(status, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
});

const HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

function escape_html(text) {
    return String(text).replace(/[&<>"]/g, (char) => HTML_ESCAPES[char]);
}

server.listen(port, "0.0.0.0", () => {
    console.log(`sample web for ${session_id} listening on ${port}`);
});
