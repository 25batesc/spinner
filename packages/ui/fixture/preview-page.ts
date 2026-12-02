// The page that stands in for a service of a session's stack. A host that starts with
// `api.` answers as an API would, with JSON; any other host shows one order of a shop.
// Both name the host, so a look at a preview pane says which service it shows.

const ORDER_LINES = [
    ["Enamel mug, blue", "2", "$28.00"],
    ["Canvas tote", "1", "$19.00"],
    ["Shipping", "", "$6.50"],
];

const STYLE = [
    "body{font:15px/1.5 -apple-system,system-ui,sans-serif;margin:0;color:#1c1c1c;",
    "background:#f6f5f2}",
    "header{background:#fff;border-bottom:1px solid #e3e1dc;padding:12px 28px;",
    "display:flex;gap:24px;align-items:baseline}",
    "header b{font-size:17px}header span{color:#777}",
    "main{max-width:620px;margin:28px;background:#fff;border:1px solid #e3e1dc;",
    "border-radius:8px;padding:22px 26px}",
    "h1{font-size:20px;margin:0 0 2px}p.meta{color:#777;margin:0 0 16px}",
    "table{width:100%;border-collapse:collapse}td{padding:7px 0;",
    "border-top:1px solid #eeece7}td:last-child{text-align:right}",
    "tr.total td{font-weight:600}",
    "button{font:inherit;margin-top:18px;padding:7px 14px;border-radius:6px;",
    "border:1px solid #b8b5ad;background:#fff}",
    "footer{margin:0 28px;color:#999;font-size:12px}",
].join("");

function shopPage(host: string): string {
    const rows = ORDER_LINES
        .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
        .join("");
    return [
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Order 1042</title>",
        `<style>${STYLE}</style></head>`,
        "<body><header><b>Webshop</b><span>Orders</span><span>Customers</span></header>",
        "<main><h1>Order 1042</h1><p class=\"meta\">Paid on 28 November · Delivered</p>",
        `<table>${rows}<tr class="total"><td>Total</td><td></td><td>$81.50</td></tr></table>`,
        "<button>Refund this order</button></main>",
        `<footer>Fixture preview · ${host}</footer></body></html>`,
    ].join("");
}

function apiPage(host: string): string {
    const body = {
        service: host,
        refunds: [
            { id: "rf_118", order: 1042, amount: 81.5, reason: "damaged", state: "pending" },
            { id: "rf_117", order: 1038, amount: 19, reason: "changed_mind", state: "paid" },
        ],
    };
    return `<pre>${JSON.stringify(body, null, 2)}</pre>`;
}

/** The stand-in page for `host`, which the caller has cleared of markup. */
export function previewPage(host: string): string {
    return host.startsWith("api.") ? apiPage(host) : shopPage(host);
}
