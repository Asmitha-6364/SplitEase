import PDFDocument from 'pdfkit';
import { ExpenseStatus, MemberStatus, SettlementStatus } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { BadRequestError, NotFoundError } from '@/lib/errors';
import { requireGroupMember } from '@/lib/auth/guards';
import { computeMinimalSettlements } from '@/domain/settlement/minCashFlow';
import { getGroupBalances } from './expenseService';

const MAX_PDF_BYTES = 5 * 1024 * 1024; // 5 MiB safety cap

/**
 * Strips ASCII control characters and caps length to prevent layout abuse / injection in PDFs.
 */
export function sanitizePdfText(value: string | null | undefined, maxLen = 160): string {
  if (!value) return '';
  const cleaned = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

export function buildPdfFilename(groupName: string, now = new Date()): string {
  const slug = groupName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const datePart = now.toISOString().slice(0, 10);
  return `splitease-${slug || 'group'}-${datePart}.pdf`;
}

function formatInrPlain(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  return `${sign}INR ${(Math.abs(paise) / 100).toFixed(2)}`;
}

/**
 * Case #23: Exports a PDF summary strictly scoped to the requested groupId.
 * Contains: accepted expenses, net balances, minimal settlement plan,
 * confirmed settlements, disputed items separately, audit log, and non-custodial disclaimer.
 */
export async function generateGroupExportPdf(userId: string, groupId: string): Promise<{
  buffer: Buffer;
  filename: string;
}> {
  await requireGroupMember(userId, groupId, { allowLeftWithDues: true });

  const group = await prisma.group.findUnique({
    where: { id: groupId },
    select: { id: true, name: true, description: true, currency: true },
  });
  if (!group) {
    throw new NotFoundError('Group not found');
  }

  const balances = await getGroupBalances(userId, groupId);
  const plan = computeMinimalSettlements(
    balances.map((b) => ({ memberId: b.memberId, netBalancePaise: b.netBalancePaise })),
  );

  const [members, acceptedExpenses, disputedExpenses, confirmedSettlements, auditLogs] =
    await Promise.all([
      prisma.groupMember.findMany({
        where: { groupId, status: { not: MemberStatus.REMOVED } },
        select: { id: true, displayName: true, status: true },
      }),
      prisma.expense.findMany({
        where: { groupId, status: ExpenseStatus.ACCEPTED, deletedAt: null },
        orderBy: { expenseDate: 'desc' },
        take: 200,
        include: { payers: true },
      }),
      prisma.expense.findMany({
        where: { groupId, status: ExpenseStatus.DISPUTED, deletedAt: null },
        orderBy: { expenseDate: 'desc' },
        take: 50,
      }),
      prisma.settlement.findMany({
        where: { groupId, status: SettlementStatus.CONFIRMED },
        orderBy: { createdAt: 'desc' },
        take: 200,
      }),
      prisma.auditLog.findMany({
        where: { groupId },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { actorMember: { select: { displayName: true } } },
      }),
    ]);

  const memberNames = new Map(members.map((m) => [m.id, sanitizePdfText(m.displayName, 60)]));
  const nameOf = (id: string) => memberNames.get(id) ?? 'Former Member';

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ margin: 48, size: 'A4', compress: false });
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    doc.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_PDF_BYTES) {
        doc.destroy();
        reject(new BadRequestError('PDF_TOO_LARGE', 'Export PDF exceeds size cap'));
        return;
      }
      chunks.push(chunk);
    });
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fontSize(18).text(`SplitEase Group Statement: ${sanitizePdfText(group.name, 80)}`);
    doc.moveDown(0.3);
    doc
      .fontSize(9)
      .fillColor('#444444')
      .text(
        'Note: SplitEase suggests and tracks settlements for record-keeping only. It does not process payments.',
      );
    doc.text(`Generated: ${new Date().toISOString()}`);
    doc.fillColor('#000000');
    doc.moveDown();

    doc.fontSize(13).text('1. Net Balances');
    doc.fontSize(10);
    for (const b of balances) {
      const statusLabel = b.status === MemberStatus.LEFT_WITH_DUES ? ' [LEFT_WITH_DUES]' : '';
      doc.text(
        `- ${sanitizePdfText(b.displayName, 60)}${statusLabel}: ${formatInrPlain(b.netBalancePaise)} (Paid ${formatInrPlain(b.paidPaise)}, Share ${formatInrPlain(b.owedPaise)})`,
      );
    }
    doc.moveDown();

    doc.fontSize(13).text('2. Minimal Settlement Plan');
    doc.fontSize(10);
    if (plan.length === 0) {
      doc.text('All active and dues-owing balances are settled (INR 0.00 due).');
    } else {
      for (const t of plan) {
        doc.text(
          `- ${nameOf(t.fromMemberId)} -> ${nameOf(t.toMemberId)}: ${formatInrPlain(t.amountPaise)}`,
        );
      }
    }
    doc.moveDown();

    doc.fontSize(13).text('3. Accepted Expenses');
    doc.fontSize(10);
    if (acceptedExpenses.length === 0) {
      doc.text('No accepted expenses.');
    } else {
      for (const e of acceptedExpenses) {
        const payerList = e.payers
          .map((p) => `${nameOf(p.memberId)} (${formatInrPlain(Number(p.paidAmountPaise))})`)
          .join(', ');
        doc.text(
          `- ${e.expenseDate.toISOString().slice(0, 10)} | ${sanitizePdfText(e.title, 80)} | ${formatInrPlain(Number(e.totalAmountPaise))} | Payers: ${payerList}${e.notes ? ` | Note: ${sanitizePdfText(e.notes, 80)}` : ''}`,
        );
      }
    }
    doc.moveDown();

    if (disputedExpenses.length > 0) {
      doc.fontSize(13).text('Disputed Expenses (Excluded from Balances & Plan)');
      doc.fontSize(10);
      for (const d of disputedExpenses) {
        doc.text(
          `- ${d.expenseDate.toISOString().slice(0, 10)} | ${sanitizePdfText(d.title, 80)} | ${formatInrPlain(Number(d.totalAmountPaise))}`,
        );
      }
      doc.moveDown();
    }

    doc.fontSize(13).text('4. Confirmed Settlements');
    doc.fontSize(10);
    if (confirmedSettlements.length === 0) {
      doc.text('No confirmed settlements yet.');
    } else {
      for (const s of confirmedSettlements) {
        doc.text(
          `- ${s.createdAt.toISOString().slice(0, 10)} | ${nameOf(s.fromMemberId)} -> ${nameOf(s.toMemberId)}: ${formatInrPlain(Number(s.amountPaise))}${s.paymentNote ? ` (${sanitizePdfText(s.paymentNote, 60)})` : ''}`,
        );
      }
    }
    doc.moveDown();

    doc.fontSize(13).text('5. Audit Log');
    doc.fontSize(9);
    for (const log of auditLogs) {
      const actorName = sanitizePdfText(log.actorMember?.displayName ?? 'System', 50);
      doc.text(
        `- ${log.createdAt.toISOString()} | ${sanitizePdfText(log.action, 50)} | ${log.entityType} | by ${actorName}`,
      );
    }

    doc.end();
  });

  return {
    buffer,
    filename: buildPdfFilename(group.name),
  };
}
