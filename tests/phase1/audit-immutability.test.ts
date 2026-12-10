import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/prisma';
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as createGroupPost } from '@/app/api/groups/route';
import { POST as addGuestPost } from '@/app/api/groups/[groupId]/guests/route';
import { GET as auditLogsGet } from '@/app/api/groups/[groupId]/audit-logs/route';
import { extractSessionCookie, isDatabaseAvailable, makeJsonRequest, resetDb } from '../helpers/db';

const dbUp = await isDatabaseAvailable();

describe.skipIf(!dbUp)('Phase 1: Case #20 Silent Tampering — Append-Only audit_logs Trigger', () => {
  beforeEach(async () => {
    await resetDb();
  });

  it('records audit logs on group/guest creation and blocks UPDATE and DELETE at PostgreSQL level', async () => {
    const regRes = await registerPost(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Auditor',
        email: 'auditor@example.com',
        password: 'Password1234!',
      }),
    );
    const cookie = extractSessionCookie(regRes);

    const groupRes = await createGroupPost(
      makeJsonRequest(
        'http://localhost:3000/api/groups',
        'POST',
        { name: 'Audit Test Group' },
        { cookie },
      ),
    );
    const { group } = await groupRes.json();

    await addGuestPost(
      makeJsonRequest(
        `http://localhost:3000/api/groups/${group.id}/guests`,
        'POST',
        { displayName: 'Guest A' },
        { cookie },
      ),
      { params: Promise.resolve({ groupId: group.id }) },
    );

    const logsRes = await auditLogsGet(
      new Request(`http://localhost:3000/api/groups/${group.id}/audit-logs`, { headers: { cookie } }),
      { params: Promise.resolve({ groupId: group.id }) },
    );
    expect(logsRes.status).toBe(200);
    const { auditLogs } = await logsRes.json();
    expect(auditLogs.length).toBe(2);
    expect(auditLogs.map((l: { action: string }) => l.action)).toEqual([
      'GUEST_ADDED',
      'GROUP_CREATED',
    ]);

    const targetId = auditLogs[0].id as string;

    await expect(
      prisma.$executeRawUnsafe(
        `UPDATE "audit_logs" SET "action" = 'TAMPERED' WHERE "id" = $1::uuid`,
        targetId,
      ),
    ).rejects.toThrow(/append-only/i);

    await expect(
      prisma.$executeRawUnsafe(`DELETE FROM "audit_logs" WHERE "id" = $1::uuid`, targetId),
    ).rejects.toThrow(/append-only/i);
  });
});
