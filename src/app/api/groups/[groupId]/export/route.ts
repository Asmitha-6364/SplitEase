import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/errors';
import { enforceRateLimit } from '@/lib/rateLimit';
import { requireUser } from '@/lib/auth/guards';
import { uuidSchema } from '@/lib/validation/phase1Schemas';
import { generateGroupExportPdf } from '@/services/pdfExportService';

export async function GET(
  req: Request,
  context: { params: Promise<{ groupId: string }> },
) {
  try {
    const user = await requireUser(req);
    const { groupId } = await context.params;
    const validGroupId = uuidSchema.parse(groupId);
    enforceRateLimit(`export:pdf:${user.id}`, 20, 60_000);

    const { buffer, filename } = await generateGroupExportPdf(user.id, validGroupId);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
