#!/usr/bin/env bash
# Mint a local-dev commerce-os credential for operator scripts. The key must
# match the SERVICE_IDENTITY_VERIFY_KEY used by the running commerce-os.
#
# Production credentials rotate from model-hub; this helper only removes the
# old static COMMERCE_API_TOKEN from local verification scripts.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEY="${SERVICE_IDENTITY_VERIFY_KEY:-local-dev-verify-key-that-is-32-chars}"

SERVICE_IDENTITY_SIGNING_KEY="$KEY" \
  node "$ROOT_DIR/scripts/mint-service-credential.mjs" \
    --service ops-console \
    --audience commerce-os \
    --scope commerce-os:channel-accounts:read \
    --scope commerce-os:channel-accounts:write \
    --scope commerce-os:products:read \
    --scope commerce-os:products:write \
    --scope commerce-os:orders:read \
    --scope commerce-os:inventory:write \
    --scope commerce-os:refunds:read \
    --scope commerce-os:refunds:write \
    --scope commerce-os:content:read \
    --scope commerce-os:dashboard:read \
    --scope commerce-os:storefront:write
