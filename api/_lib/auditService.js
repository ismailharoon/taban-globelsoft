// Immutable audit log writer for full operational accountability & recovery
export async function logAudit(
  db,
  { actor = null, action, resourceType, resourceId = '', summary = '', before = null, after = null }
) {
  try {
    const nowMs = Date.now();
    await db.collection('audit_logs').insertOne({
      createdAtMs: nowMs,
      createdAt: new Date(nowMs).toISOString(),
      actorLoginID: actor?.LoginID || 'SYSTEM',
      actorRole: actor?.Role || actor?.AccountType || 'SYSTEM',
      actorSubCompanyID: actor?.SubCompanyID || 'ADMIN',
      action,
      resourceType,
      resourceId: String(resourceId || ''),
      summary,
      before,
      after
    });
  } catch (err) {
    console.warn('Audit log warning:', err.message);
  }
}
