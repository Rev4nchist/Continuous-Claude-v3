import { ProgressView } from '@/components/fleet/ProgressView';
import { getProgressView } from '@/server/queries/progress';

/**
 * The Progress view (card agentic-os-progress-view): every project of the lane export with its lanes. Read on the server at each
 * request, no polling: the export changes a few times a day. The data comes masked for the listed ids (src/server/queries/progress.ts).
 */
export const dynamic = 'force-dynamic';

export default async function ProgressPage() {
  const { view, maskUnavailable } = await getProgressView();
  return <ProgressView view={view} maskUnavailable={maskUnavailable} />;
}
