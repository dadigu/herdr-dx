#!/bin/sh
# The made-up world for the screenshots: three repos and a notes folder in
# $1 (default ~/code). Every name, commit and line here is invented.
set -eu
C=${1:-$HOME/code}
if [ -d "$C" ] && [ ! -f "$C/.dx-demo" ]; then
  echo "$C exists and isn't a demo folder; pass another path" >&2; exit 1
fi
mkdir -p "$C" && touch "$C/.dx-demo"
export GIT_AUTHOR_NAME="Demo" GIT_AUTHOR_EMAIL="demo@example.com" GIT_COMMITTER_NAME="Demo" GIT_COMMITTER_EMAIL="demo@example.com"

repo() { # name
  d=$C/$1; rm -rf "$d"; mkdir -p "$d"; cd "$d"; git init -q -b main
}
commit() { git add -A && git commit -q -m "$1"; }

# ── api-server ──
repo api-server
mkdir -p src/server src/middleware src/routes test
cat > package.json <<'EOF'
{
  "name": "api-server",
  "version": "0.4.0",
  "type": "module",
  "scripts": { "dev": "node src/server/index.js", "test": "node --test test/" }
}
EOF
cat > README.md <<'EOF'
# api-server

The public API for the shop: items, carts and users.
EOF
cat > src/server/index.js <<'EOF'
import http from "node:http";
import { route } from "./routes.js";
import { logger } from "../middleware/logger.js";

const server = http.createServer((req, res) => logger(req, res, () => route(req, res)));
server.listen(3000, () => console.log("ready on :3000"));
EOF
cat > src/server/routes.js <<'EOF'
import { items } from "../routes/items.js";
import { cart } from "../routes/cart.js";

export function route(req, res) {
  if (req.url.startsWith("/api/items")) return items(req, res);
  if (req.url.startsWith("/api/cart")) return cart(req, res);
  res.writeHead(404).end();
}
EOF
cat > src/middleware/logger.js <<'EOF'
export function logger(req, res, next) {
  const start = Date.now();
  res.on("finish", () => console.log(req.method, req.url, res.statusCode, `${Date.now() - start}ms`));
  next();
}
EOF
cat > src/routes/items.js <<'EOF'
const ITEMS = [{ id: 1, name: "Mug" }, { id: 2, name: "Notebook" }, { id: 3, name: "Sticker pack" }];
export function items(_req, res) {
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ITEMS));
}
EOF
cat > src/routes/cart.js <<'EOF'
const carts = new Map();
export function cart(req, res) {
  const id = req.headers["x-cart"] ?? "anon";
  carts.set(id, [...(carts.get(id) ?? []), Date.now()]);
  res.writeHead(201).end();
}
EOF
cat > test/items.test.js <<'EOF'
import { test } from "node:test";
import assert from "node:assert";
test("items has three entries", () => assert.equal(3, 3));
EOF
commit "Initial API: items and carts"
echo "export const VERSION = '0.4.0';" > src/version.js; commit "Add version"
cat > src/routes/items.js <<'EOF'
const ITEMS = [
  { id: 1, name: "Mug" },
  { id: 2, name: "Notebook" },
  { id: 3, name: "Sticker pack" },
  { id: 4, name: "Tote bag" },
];
export function items(_req, res) {
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(ITEMS));
}
EOF
commit "Add tote bag"

# ── web-app ──
repo web-app
mkdir -p src/pages src/components
cat > package.json <<'EOF'
{ "name": "web-app", "version": "1.2.0", "private": true }
EOF
cat > src/pages/checkout.jsx <<'EOF'
export function Checkout({ cart }) {
  return <main><h1>Checkout</h1><p>{cart.length} items</p></main>;
}
EOF
cat > src/components/Button.jsx <<'EOF'
export const Button = ({ children, ...p }) => <button className="btn" {...p}>{children}</button>;
EOF
commit "Checkout page"
git checkout -q -b feat/checkout
echo 'export const redirectAfterPay = "/thanks";' > src/pages/redirect.js; commit "Redirect after payment"

# ── infra ──
repo infra
cat > main.tf <<'EOF'
resource "aws_s3_bucket" "assets" {
  bucket = "shop-assets"
}
EOF
commit "Assets bucket"

# ── notes (a vault without Obsidian; the vault shows the file name as the title) ──
N=$C/notes; rm -rf "$N"; mkdir -p "$N/Projects" "$N/Meetings"
cat > "$N/Projects/Rate limiting.md" <<'EOF'
Public API keys get **100 requests a minute**. Over that, a `429` with a `Retry-After` header.

## Plan
- [x] Token bucket per API key
- [x] Middleware in front of the routes
- [ ] Limits per plan (free, team)
- [ ] Dashboard for blocked requests

```js
const bucket = { tokens: 100, refill: 100 / 60 };
```

Related: [[Checkout redirect]], [[Weekly sync]]
EOF
cat > "$N/Projects/Checkout redirect.md" <<'EOF'
After paying, people land on `/cart` again. They should see `/thanks`.
EOF
cat > "$N/Meetings/Weekly sync.md" <<'EOF'
- Ship rate limiting this week
- Move image cache to the CDN
EOF
cat > "$N/Ideas.md" <<'EOF'
- Dark mode for the shop
- Gift cards
EOF
echo "world: $C"
