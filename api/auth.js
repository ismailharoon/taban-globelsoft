import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import {
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
  extractToken,
  verifyJwt
} from './_lib/jwtService.js';
import { logAudit } from './_lib/auditService.js';
import {
  loginWithCredentials,
  verify2FAAndIssueToken,
  getLiveSessionUser
} from './_services/authService.js';

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    // GET /api/auth -> validate session cookie/token and return fresh safe user profile
    if (req.method === 'GET') {
      const claims = requireAuth(req, res);
      if (!claims) return;
      const liveUser = await getLiveSessionUser(db, claims);
      if (!liveUser) {
        clearAuthCookie(res);
        return sendJson(res, 401, { ok: false, error: 'Session is no longer valid.' });
      }
      return sendJson(res, 200, { ok: true, user: liveUser });
    }

    if (req.method === 'POST') {
      const body = parseJsonBody(req);
      const action = String(body.action || 'login').toLowerCase();

      if (action === 'login') {
        const result = await loginWithCredentials(db, {
          loginId: body.loginId,
          password: body.password,
          require2FA: Boolean(body.require2FA)
        });
        if (result.status === 'authenticated' && result.token) {
          setAuthCookie(res, result.token);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'verify-2fa') {
        const result = await verify2FAAndIssueToken(db, {
          challengeToken: body.challengeToken,
          otp: body.otp
        });
        if (result.token) {
          setAuthCookie(res, result.token);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }

      if (action === 'logout') {
        const claims = verifyJwt(extractToken(req));
        clearAuthCookie(res);
        if (claims && claims.purpose !== '2fa_pending') {
          await logAudit(db, {
            actor: claims,
            action: 'AUTH_LOGOUT',
            resourceType: 'session',
            resourceId: claims.LoginID,
            summary: `${claims.FullName || claims.LoginID} signed out`
          });
        }
        return sendJson(res, 200, { ok: true, message: 'Signed out successfully.' });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown auth action: ${action}` });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    const code = err.statusCode || 500;
    return sendJson(res, code, { ok: false, error: err.message || 'Authentication error.' });
  }
}
