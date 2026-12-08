import { oidcConfig } from "./oidc";

/**
 * The sign-in methods that work now for the users of an org: passkeys, and accounts of the
 * configured OIDC provider. The organiser overview asks for two, so that one lost phone does not
 * lock the organisers out. Same rules as the account page: while the group gate governs a user,
 * their passkeys do not sign in; an account of another issuer does not sign in. While OIDC is
 * off, the query does not touch the OIDC tables, so it works without migration 0004.
 */
export async function orgSignInCount(env: Env, orgId: string): Promise<number> {
  const oidc = oidcConfig(env);
  // `groupGoverned`, for every user of the org at once.
  const governed =
    oidc !== null && oidc.allowedGroups !== null
      ? `AND NOT (u.role <> 'admin' AND EXISTS (
           SELECT 1 FROM oidc_identities g WHERE g.user_id = u.id))`
      : "";
  const passkeys = `SELECT COUNT(*) FROM passkey_credentials p JOIN users u ON u.id = p.user_id
    WHERE u.org_id = ?1 ${governed}`;
  const accounts = `SELECT COUNT(*) FROM oidc_identities i JOIN users u ON u.id = i.user_id
    WHERE u.org_id = ?1 AND rtrim(i.issuer, '/') = ?2`;
  const statement = oidc
    ? env.DB.prepare(`SELECT (${passkeys}) + (${accounts}) AS n`).bind(orgId, oidc.issuer)
    : env.DB.prepare(`SELECT (${passkeys}) AS n`).bind(orgId);
  const row = await statement.first<{ n: number }>();
  return row?.n ?? 0;
}
