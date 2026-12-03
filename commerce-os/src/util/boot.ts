/**
 * Fail-closed boot gate (Tier0 review 2026-10-30 H1). Ops routes under
 * /api/v1 are guarded by a service-identity credential, so the server must
 * refuse to boot when the verification key is absent instead of starting with
 * /api/v1 open. Kept side-effect-free so tests can exercise it without booting
 * the server.
 */
export function assertFailClosedBoot(
  serviceIdentityVerifyKey: string | undefined,
): asserts serviceIdentityVerifyKey is string {
  if (!serviceIdentityVerifyKey) {
    throw new Error(
      'SERVICE_IDENTITY_VERIFY_KEY is not configured: auth is fail-closed, refusing to start with /api/v1 open',
    );
  }
}
