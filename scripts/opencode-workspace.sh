#!/usr/bin/env bash
# Creates the opencode workspace again: the demo-repo/ code as a git repo on the
# branch of PR #42. Its project configuration contains the fake GitHub App MCP server.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="${1:-$root/.opencode-workspace/acme-widgets}"
mcp_url="${MCP_SERVER_URL:-http://127.0.0.1:3000/mcp}"

# Delete the old automations. Their session remembers the earlier fix. The
# agent trusts that memory more than the new checkout.
if [ -d "$dest" ]; then
  opencode api GET /api/experimental/automation -H "x-opencode-directory:$dest" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const a of JSON.parse(s||"{\"data\":[]}").data)console.log(a.id)})' |
    while read -r id; do
      opencode api DELETE "/api/experimental/automation/$id" -H "x-opencode-directory:$dest" >/dev/null
      echo "deleted automation $id" >&2
    done
fi

rm -rf "$dest"
mkdir -p "$dest"
cp -r "$root/demo-repo/." "$dest/"
cd "$dest"

git init -q -b retry-budget
git add -A
git -c user.name=octo-dev -c user.email=octo-dev@example.com commit -q -m "Add retry budget to the HTTP client"

opencode mcp add fake-github --url "$mcp_url" >/dev/null

echo "$dest"
