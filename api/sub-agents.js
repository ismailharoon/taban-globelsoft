import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import { requireLiveAuth, requireLiveAdmin } from './_lib/jwtService.js';
import {
  listSubAgents,
  listCreditTransactions,
  createSubAgentAtomic,
  updateSubAgentAtomic,
  topUpSubAgentAtomic,
  deleteSubAgentAtomic,
  manageSubAgentUserAtomic
} from './_services/agentService.js';
import { emitWalletRealtime } from './_lib/realtimeService.js';

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    if (req.method === 'GET') {
      const actor = await requireLiveAuth(db, req, res);
      if (!actor) return;
      const resource = String(req.query?.resource || 'agents').toLowerCase();
      if (resource === 'ledger') {
        const transactions = await listCreditTransactions(db, actor, req.query || {});
        return sendJson(res, 200, { ok: true, count: transactions.length, transactions });
      }
      const subAgents = await listSubAgents(db, actor);
      return sendJson(res, 200, { ok: true, count: subAgents.length, subAgents });
    }

    if (req.method === 'POST') {
      const actor = await requireLiveAdmin(db, req, res, 'subAgents');
      if (!actor) return;
      const body = parseJsonBody(req);
      const action = String(body.action || 'create').toLowerCase();

      if (action === 'create') {
        const subAgent = await createSubAgentAtomic(db, actor, body.subAgent || body);
        return sendJson(res, 201, { ok: true, subAgent });
      }
      if (action === 'update') {
        const subAgent = await updateSubAgentAtomic(
          db,
          actor,
          body.subCompanyId,
          body.patch || body.subAgent || {}
        );
        return sendJson(res, 200, { ok: true, subAgent });
      }
      if (action === 'topup') {
        const result = await topUpSubAgentAtomic(db, actor, body.subCompanyId, body);
        if (result.subAgent) {
          await emitWalletRealtime(result.subAgent.SubCompanyID, result.subAgent, result.transaction || null);
        }
        return sendJson(res, 200, { ok: true, ...result });
      }
      if (action === 'delete') {
        const result = await deleteSubAgentAtomic(db, actor, body.subCompanyId);
        return sendJson(res, 200, { ok: true, ...result });
      }
      if (action === 'create-user' || action === 'update-user' || action === 'delete-user') {
        const op = action.replace('-user', '');
        const subAgent = await manageSubAgentUserAtomic(
          db,
          actor,
          body.subCompanyId,
          op,
          body.user || {},
          body.userId || ''
        );
        return sendJson(res, 200, { ok: true, subAgent });
      }

      return sendJson(res, 400, { ok: false, error: `Unknown sub-agent action: ${action}` });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      error: err.message || 'Sub-Agent service error.'
    });
  }
}
