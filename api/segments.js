import { getDatabase, setApiHeaders, parseJsonBody, sendJson } from './_lib/mongo.js';
import { requireLiveAuth, requireLiveAdmin } from './_lib/jwtService.js';
import {
  listSegmentsWithInventory,
  createSegmentAtomic,
  updateSegmentAtomic,
  deleteSegmentAtomic
} from './_services/segmentService.js';
import { emitSegmentRealtime } from './_lib/realtimeService.js';

export default async function handler(req, res) {
  setApiHeaders(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  try {
    const db = await getDatabase();

    if (req.method === 'GET') {
      const actor = await requireLiveAuth(db, req, res);
      if (!actor) return;
      const segments = await listSegmentsWithInventory(db);
      return sendJson(res, 200, { ok: true, count: segments.length, segments });
    }

    if (req.method === 'POST') {
      const actor = await requireLiveAdmin(db, req, res, 'segments');
      if (!actor) return;
      const body = parseJsonBody(req);
      const action = String(body.action || 'create').toLowerCase();

      if (action === 'create') {
        const segment = await createSegmentAtomic(db, actor, body.segment || body);
        await emitSegmentRealtime('segment-updated', segment);
        return sendJson(res, 201, { ok: true, segment });
      }
      if (action === 'update') {
        const segment = await updateSegmentAtomic(db, actor, body.segmentId, body.patch || body.segment || {});
        await emitSegmentRealtime('segment-updated', segment);
        return sendJson(res, 200, { ok: true, segment });
      }
      if (action === 'delete') {
        const result = await deleteSegmentAtomic(db, actor, body.segmentId);
        await emitSegmentRealtime('segment-deleted', result);
        return sendJson(res, 200, { ok: true, ...result });
      }
      return sendJson(res, 400, { ok: false, error: `Unknown segment action: ${action}` });
    }

    return sendJson(res, 405, { ok: false, error: 'Method not allowed.' });
  } catch (err) {
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      error: err.message || 'Segment service error.'
    });
  }
}
