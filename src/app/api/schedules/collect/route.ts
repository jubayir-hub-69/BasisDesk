import { handleSchedule } from '@vercel/schedules';
import { runScheduledCollectorCycle } from '@/lib/server/background-collector';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export const POST = handleSchedule(async (metadata) => {
  await runScheduledCollectorCycle({
    executionId: metadata.executionId,
    scheduledAt: metadata.scheduledAt,
  });
});
