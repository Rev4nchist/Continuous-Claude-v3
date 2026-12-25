import type { Metadata, Viewport } from 'next';

import { HomePage } from '@/components/home/HomePage';
import type { HomeView } from '@/lib/home-types';
import { LISTED_IDS_MESSAGE, ListedIdsUnavailable } from '@/lib/snapshot-mask';
import { getHomeView } from '@/server/queries/home';

/**
 * The Home page (card app-home-page, step 3): what needs Dave now, and one line for each section of the app.
 *
 * The first paint holds the real list, read on the server. When there is no list the page shows the same fixed text as GET /api/home, in a red box: an
 * empty page would look calm. The client part asks again every 5 seconds, so the page repairs itself.
 */
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Home, Agentic OS' };
export const viewport: Viewport = { colorScheme: 'dark', themeColor: '#0f1419', viewportFit: 'cover' };

/** The only call of the list on this page. The two fixed texts are the ones of src/app/api/home/route.ts. */
async function readList(): Promise<{ view: HomeView | null; failure: string | null }> {
  try {
    return { view: await getHomeView(), failure: null };
  } catch (error) {
    if (error instanceof ListedIdsUnavailable) return { view: null, failure: LISTED_IDS_MESSAGE };
    // The class of the error only: a message can hold a query or a path.
    console.error(`/home has no list: ${error instanceof Error ? error.constructor.name : 'unknown'}`);
    return { view: null, failure: 'the item list of Home could not be made' };
  }
}

export default async function Home() {
  const { view, failure } = await readList();
  return <HomePage initial={view} failure={failure} />;
}
