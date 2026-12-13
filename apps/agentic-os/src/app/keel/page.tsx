import { KeelConsole } from '@/components/keel/KeelConsole';
import { getMissionControlSnapshot } from '@/server/queries/mission-control';
import { parseSessionId } from '@/server/queries/session-detail';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'KEEL / Session control' };

export default async function KeelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = parseSessionId((await searchParams).session);
  const snapshot = await getMissionControlSnapshot(session);
  return <KeelConsole initial={snapshot} initialSession={session} />;
}
