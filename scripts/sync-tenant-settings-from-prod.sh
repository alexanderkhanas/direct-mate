#!/bin/bash
# Copy one store's SETTINGS from prod into the local DB, so the simulator can run against what the store has today.
#
#   ./scripts/sync-tenant-settings-from-prod.sh <slug> [--replace]
#
# Copied: the tenants row, tenant_settings and store_configs (agent profile, flow_config, notes, fixed lines, operating
# mode, tone and examples). Nothing else: no conversations, contacts, backgrounds, leads, team facts, catalog, users or
# connections. Prod is only read.
#
# Switched off locally, so nothing a local run does can reach the store's people: the Telegram chats in handoff_config
# are removed (the local API may hold our bot's token) and the Direct permissions are nulled (no live turn passes the
# gate without them, and the reminders worker skips the store).
#
# The local copy is deleted first (CASCADE: the previous run's test conversations go with it), so re-run it before every
# simulator run: the store keeps editing its settings. A local tenant with this slug that is not an earlier copy (another
# id) is left alone unless --replace is passed.
#
# For a store whose catalog the simulator needs, see sync-showcase-from-prod.sh.

set -euo pipefail

SLUG="${1:-}"
REPLACE="${2:-}"
if [ -z "$SLUG" ]; then
  echo "Usage: $0 <slug> [--replace]"
  exit 1
fi

PROD_HOST="root@204.168.202.53"
PROD_PG_CONTAINER="production-postgres-1"
LOCAL_PG_CONTAINER="docker-postgres-1"
SSH_KEY="$HOME/.ssh/directmate_hetzner"

prod_query() {
  ssh -i "$SSH_KEY" -o BatchMode=yes "$PROD_HOST" \
    "docker exec $PROD_PG_CONTAINER psql -U postgres -d directmate -At -c \"$1\""
}

local_psql() {
  docker exec -i "$LOCAL_PG_CONTAINER" psql -U postgres -d directmate "$@"
}

local_query() {
  local_psql -At -c "$1"
}

# The slug is used inside SQL: only the characters slugs are made of.
if ! [[ "$SLUG" =~ ^[a-z0-9-]+$ ]]; then
  echo "ERROR: '$SLUG' is not a slug"
  exit 1
fi

TENANT_ID=$(prod_query "SELECT id FROM tenants WHERE slug = '$SLUG'")
if [ -z "$TENANT_ID" ]; then
  echo "ERROR: tenant '$SLUG' not found in prod"
  exit 1
fi
echo "Prod tenant: $SLUG ($TENANT_ID)"

LOCAL_ID=$(local_query "SELECT id FROM tenants WHERE slug = '$SLUG'")
if [ -n "$LOCAL_ID" ] && [ "$LOCAL_ID" != "$TENANT_ID" ] && [ "$REPLACE" != "--replace" ]; then
  echo "ERROR: the local '$SLUG' ($LOCAL_ID) is not a copy of prod's. Pass --replace to delete it and copy prod's."
  exit 1
fi

echo "Deleting the local copy (cascade)..."
local_psql -c "DELETE FROM tenants WHERE slug = '$SLUG' OR id = '$TENANT_ID';" > /dev/null

# Only columns present in both databases (they migrate at different times), named on each side.
COLUMNS_SQL="SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name ="

copy_rows() {
  local table=$1
  local where=$2
  local prod_cols local_cols cols
  prod_cols=$(prod_query "$COLUMNS_SQL '$table'" | sort)
  local_cols=$(local_query "$COLUMNS_SQL '$table'" | sort)
  cols=$(comm -12 <(echo "$local_cols") <(echo "$prod_cols") | paste -sd, -)
  printf "  %-18s " "$table"
  ssh -i "$SSH_KEY" -o BatchMode=yes "$PROD_HOST" \
    "docker exec $PROD_PG_CONTAINER psql -U postgres -d directmate -c \"COPY (SELECT $cols FROM $table WHERE $where) TO STDOUT;\"" \
    | local_psql -c "COPY $table ($cols) FROM STDIN;"
}

echo "Copying settings from prod..."
copy_rows tenants "id = '$TENANT_ID'"
copy_rows tenant_settings "tenant_id = '$TENANT_ID'"
copy_rows store_configs "tenant_id = '$TENANT_ID'"

echo "Switching off what could reach the store's people..."
local_psql -c "UPDATE store_configs SET handoff_config = COALESCE(handoff_config, '{}'::jsonb) - 'telegramChatIds' - 'telegramChatId' WHERE tenant_id = '$TENANT_ID';" > /dev/null
local_psql -c "UPDATE tenant_settings SET direct_read_allowed_at = NULL, direct_reply_allowed_at = NULL WHERE tenant_id = '$TENANT_ID';" > /dev/null

# The settings the agent reads, fingerprinted on both sides: equal means the local copy is what prod has now.
FINGERPRINT="SELECT md5(COALESCE(sc.flow_config::text, '')) || ' ' || md5(COALESCE(sc.knowledge_doc, '')) || ' ' || md5(COALESCE(sc.brand_config::text, '')) || ' ' || COALESCE(sc.operating_mode, '') FROM store_configs sc WHERE sc.tenant_id = '$TENANT_ID'"
PROD_PRINT=$(prod_query "$FINGERPRINT")
LOCAL_PRINT=$(local_query "$FINGERPRINT")
CHATS=$(local_query "SELECT COALESCE(jsonb_array_length(handoff_config -> 'telegramChatIds'), 0) FROM store_configs WHERE tenant_id = '$TENANT_ID'")
PERMISSIONS=$(local_query "SELECT count(*) FROM tenant_settings WHERE tenant_id = '$TENANT_ID' AND (direct_read_allowed_at IS NOT NULL OR direct_reply_allowed_at IS NOT NULL)")

echo
echo "flow_config · notes · fixed lines · mode"
echo "  prod:  $PROD_PRINT"
echo "  local: $LOCAL_PRINT"
if [ "$PROD_PRINT" != "$LOCAL_PRINT" ]; then
  echo "ERROR: the local copy differs from prod"
  exit 1
fi
if [ "$CHATS" != "0" ] || [ "$PERMISSIONS" != "0" ]; then
  echo "ERROR: Telegram chats ($CHATS) or Direct permissions ($PERMISSIONS) left on the local copy"
  exit 1
fi
echo "Identical. No Telegram chats, no Direct permissions locally."
echo "Restart the local API if it caches this store's settings, then run the simulator."
