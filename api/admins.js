import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import { requireLiveAuth, requireLiveMasterAdmin } from './_lib/jwtService.js';
import {
  listAdmins,
  createAdminAtomic,
  updateAdminAtomic,
  resetAdmin2FAAtomic,
  deleteAdminAtomic,
  changeOwnPasswordAtomic
} from './_services/adminService.js';

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    if (req.method === 'GET') {
      const actor = await requireLiveMasterAdmin(db, req, res);
      if (!actor) return;
      const admins = await listAdmins(db);
      return sendJson(res, 200, { ok: true, count: admins.length, admins });
    }

    if (req.method === 'POST') {
      const body = parseJsonBody(req);
      const action = String(body.action || 'create').toLowerCase();

      // Any authenticated user can change their own password
      if (action === 'change-own-password') {
        const actor = await requireLiveAuth(db, req, res);
        if (!actor) return;
        const result = await changeOwnPasswordAtomic(db, actor, body);
        return sendJson(res, 200, { ok: true, ...result });
      }

      // All other Admin governance actions require Master Admin
      const actor = await requireLiveMasterAdmin(db, req, res);
      if (!actor) return;

      if (action === 'create') {
        const admin = await createAdminAtomic(db, actor, body.admin || body);
        return sendJson(res, 201, { ok: true, admin });
      }
      if (action === 'update') {
        const admin = await updateAdminAtomic(db, actor, body.adminId, body.patch || body.admin || {});
        return sendJson(res, 200, { ok: true, admin });
      }
      if (action === 'reset-2fa') {
        const result = await resetAdmin2FAAtomic(db, actor, body.adminId);
        return sendJson(res, 200, { ok: true, ...result });
      }
      if (action === 'delete') {
        const result = await deleteAdminAtomic(db, actor, body.adminId);
        return sendJson(res, 200, { ok: true, ...result });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown admin action: ${action}` });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      error: err.message || 'Admin service error.'
    });
  }
}
