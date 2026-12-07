# Identity RS256 preparation for dev

This PR pins tc-core-library-js 4.0.0-rc.4 at commit `c7c8fab502b7152dd06b1ce46cdb703e0e13b357`. It requires explicit issuer policies and retains verified-email and identity-denylist enforcement.

The dev manifest binds `/config/tc-ai-api/appvar/JWT_ISSUER_POLICIES` as an ECS secret. Its three RSA issuer policies preserve the AI browser and machine audiences and add Identity. The checked-in JSON mirrors that parameter.

Coordinate the deployment with the Identity signing switch. Verify the KMS key appears at the gateway JWKS endpoint before relying on Identity tokens. Moving a verifier to its RSA policy retires implicit HS256 for that issuer. Drain any remaining legacy access tokens or schedule a coordinated change window. Auth0 browser and machine tokens retain separate issuer and audience checks.

Publish the Identity public key first; then test fresh login, expiry/refresh, logout, cross-app access, human authorization, machine authorization, wrong-audience rejection and legacy-HMAC rejection. Remove AUTH_SECRET only from public-key-only API verifiers; keep separate keys for application proofs, cursors, and independent local-login tokens. Existing browser sessions continue to use Auth0; do not put Identity-issued tokens into the Accounts connector cookie without implementing an Identity-aware refresh flow.

Production is not changed. This dev policy intentionally does not trust the production Topcoder issuer. Do not merge this into production without its separately reviewed environment policy and key.
