import { ALL_ADMIN_PERMISSIONS, ensureAdminBootstrap } from '../_lib/mongo.js';
import {
  signJwt,
  verifyJwt,
  verifyPasswordServer,
  deriveDefaultTotpSecretServer,
  verifyTotpCodeServer,
  buildOtpAuthUriServer
} from '../_lib/jwtService.js';
import { logAudit } from '../_lib/auditService.js';

function toSafeUser(matchedUser, matchedAgent = null) {
  const isAgent = Boolean(matchedAgent);
  return {
    UserID: matchedUser.UserID || matchedUser.AdminID || `USR-${matchedUser.LoginID}`,
    LoginID: matchedUser.LoginID,
    FullName: matchedUser.FullName || matchedUser.LoginID,
    Email: matchedUser.Email || '',
    Phone: matchedUser.Phone || matchedUser.MobileNumber || '',
    Designation: matchedUser.Designation || (isAgent ? 'Sub Agent' : matchedUser.Role || 'Admin'),
    Role: isAgent ? 'Sub Agent' : matchedUser.Role || matchedUser.AccountType || 'Admin',
    AccountType: isAgent ? 'Sub Agent' : matchedUser.AccountType || matchedUser.Role || 'Admin',
    Permissions: isAgent
      ? null
      : matchedUser.Role === 'Master Admin'
      ? { ...ALL_ADMIN_PERMISSIONS }
      : { ...(matchedUser.Permissions || {}) },
    SubCompanyID: isAgent ? matchedAgent.SubCompanyID : 'ADMIN',
    SubCompanyName: isAgent ? matchedAgent.CompanyName : 'Bookly'
  };
}

async function findAccountByLogin(db, cleanLogin) {
  await ensureAdminBootstrap(db);

  // 1. Check Admin / Master Admin accounts
  const admins = await db.collection('admin_users').find({}).toArray();
  for (const adm of admins) {
    if (adm.LoginID && String(adm.LoginID).trim().toLowerCase() === cleanLogin) {
      return { kind: 'admin', record: adm, agent: null };
    }
  }

  // 2. Check Sub-Agent accounts (sub-users & primary agent login)
  const agents = await db.collection('sub_agents').find({}).toArray();
  for (const ag of agents) {
    for (const u of ag.Users || []) {
      if (u.LoginID && String(u.LoginID).trim().toLowerCase() === cleanLogin) {
        return { kind: 'agent_user', record: u, agent: ag };
      }
    }
    if (ag.LoginID && String(ag.LoginID).trim().toLowerCase() === cleanLogin) {
      return {
        kind: 'agent_primary',
        record: {
          UserID: `USR-${ag.SubCompanyID}`,
          LoginID: ag.LoginID,
          PassCode: ag.PassCode,
          FullName: ag.CompanyName,
          Email: ag.Email || '',
          Phone: ag.MobileNumber || ag.Phone || '',
          Designation: 'Sub Agent',
          AccountType: 'Sub Agent',
          AccountStatus: ag.AccountStatus || 'Enable',
          TwoFactorSecret: ag.TwoFactorSecret || '',
          TwoFactorEnrolled: Boolean(ag.TwoFactorEnrolled && !ag.Reset2FA),
          Reset2FA: Boolean(ag.Reset2FA)
        },
        agent: ag
      };
    }
  }
  return null;
}

export async function loginWithCredentials(db, { loginId, password, require2FA = false }) {
  if (!loginId || !password) {
    const err = new Error('Please enter both Login ID and Password.');
    err.statusCode = 400;
    throw err;
  }

  const cleanLogin = String(loginId).trim().toLowerCase();
  const found = await findAccountByLogin(db, cleanLogin);

  if (!found || !verifyPasswordServer(password, found.record.PassCode)) {
    const err = new Error('Invalid Login ID or Password.');
    err.statusCode = 401;
    throw err;
  }

  if (found.record.AccountStatus === 'Disable') {
    const err = new Error('This account has been disabled. Contact the administrator.');
    err.statusCode = 403;
    throw err;
  }
  if (found.agent && found.agent.AccountStatus === 'Disable') {
    const err = new Error('This partner agency account is disabled. Contact the administrator.');
    err.statusCode = 403;
    throw err;
  }

  const safeUser = toSafeUser(found.record, found.agent);
  const isEnrolled = Boolean(found.record.TwoFactorEnrolled && !found.record.Reset2FA);
  const activeSecret =
    found.record.TwoFactorSecret || deriveDefaultTotpSecretServer(found.record.LoginID);

  if (require2FA || isEnrolled) {
    const challengeToken = signJwt(
      {
        purpose: '2fa_pending',
        LoginID: safeUser.LoginID,
        SubCompanyID: safeUser.SubCompanyID,
        kind: found.kind,
        totpSecret: activeSecret
      },
      300 // 5 minutes to complete 2FA
    );
    return {
      status: '2fa_required',
      isEnrolled,
      manualKey: isEnrolled ? '' : activeSecret,
      otpAuthUri: isEnrolled ? '' : buildOtpAuthUriServer(safeUser.LoginID, activeSecret, 'Bookly'),
      challengeToken,
      user: safeUser
    };
  }

  const token = signJwt(safeUser);
  await logAudit(db, {
    actor: safeUser,
    action: 'AUTH_LOGIN',
    resourceType: 'session',
    resourceId: safeUser.LoginID,
    summary: `${safeUser.FullName} (${safeUser.Role}) signed in`
  });

  return {
    status: 'authenticated',
    token,
    user: safeUser
  };
}

export async function verify2FAAndIssueToken(db, { challengeToken, otp }) {
  if (!challengeToken) {
    const err = new Error('2FA challenge expired. Please sign in again.');
    err.statusCode = 401;
    throw err;
  }
  const challenge = verifyJwt(challengeToken);
  if (!challenge || challenge.purpose !== '2fa_pending') {
    const err = new Error('2FA challenge expired or invalid. Please sign in again.');
    err.statusCode = 401;
    throw err;
  }

  const cleanOtp = String(otp || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanOtp)) {
    const err = new Error('Please enter the 6-digit code from your Google Authenticator app.');
    err.statusCode = 400;
    throw err;
  }

  const cleanLogin = String(challenge.LoginID || '').trim().toLowerCase();
  const found = await findAccountByLogin(db, cleanLogin);
  if (!found) {
    const err = new Error('Account not found.');
    err.statusCode = 404;
    throw err;
  }

  const secretToVerify =
    found.record.TwoFactorSecret ||
    challenge.totpSecret ||
    deriveDefaultTotpSecretServer(found.record.LoginID);

  if (!verifyTotpCodeServer(secretToVerify, cleanOtp, 1)) {
    const err = new Error('Invalid or expired 6-digit code. Please check your Authenticator app.');
    err.statusCode = 401;
    throw err;
  }

  // Persist 2FA enrollment in MongoDB
  const nowMs = Date.now();
  if (found.kind === 'admin') {
    await db.collection('admin_users').updateOne(
      { _id: found.record.AdminID },
      {
        $set: {
          TwoFactorSecret: secretToVerify,
          TwoFactorEnrolled: true,
          Reset2FA: false,
          _updatedAtMs: nowMs
        }
      }
    );
  } else if (found.agent) {
    if (found.kind === 'agent_primary') {
      await db.collection('sub_agents').updateOne(
        { _id: found.agent.SubCompanyID },
        {
          $set: {
            TwoFactorSecret: secretToVerify,
            TwoFactorEnrolled: true,
            Reset2FA: false,
            _updatedAtMs: nowMs
          }
        }
      );
    } else {
      const updatedUsers = (found.agent.Users || []).map((u) =>
        u.LoginID && String(u.LoginID).trim().toLowerCase() === cleanLogin
          ? { ...u, TwoFactorSecret: secretToVerify, TwoFactorEnrolled: true, Reset2FA: false }
          : u
      );
      await db.collection('sub_agents').updateOne(
        { _id: found.agent.SubCompanyID },
        { $set: { Users: updatedUsers, _updatedAtMs: nowMs } }
      );
    }
  }

  const safeUser = toSafeUser(found.record, found.agent);
  const token = signJwt(safeUser);
  await logAudit(db, {
    actor: safeUser,
    action: 'AUTH_LOGIN_2FA',
    resourceType: 'session',
    resourceId: safeUser.LoginID,
    summary: `${safeUser.FullName} verified Google Authenticator 2FA and signed in`
  });

  return {
    status: 'authenticated',
    token,
    user: safeUser
  };
}

export async function getLiveSessionUser(db, claims) {
  if (!claims?.LoginID) return null;
  const found = await findAccountByLogin(db, String(claims.LoginID).trim().toLowerCase());
  if (!found) return null;
  if (found.record.AccountStatus === 'Disable') return null;
  if (found.agent && found.agent.AccountStatus === 'Disable') return null;
  return toSafeUser(found.record, found.agent);
}
