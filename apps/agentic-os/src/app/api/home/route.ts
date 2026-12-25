import { NextResponse } from 'next/server';

import { LISTED_IDS_MESSAGE, ListedIdsUnavailable } from '@/lib/snapshot-mask';
import { getHomeView } from '@/server/queries/home';

/**
 * What waits for Dave now, and one line for each section of the app (card app-home-page). GET only: any other method answers 405.
 *
 * A source that was not read never fails the answer: `groups`, `sections` and `problems` say so. Only two things give a 503, each with one fixed text that
 * holds no path and no message of an error: the list of the listed ids cannot be used, or the list could not be made.
 */
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function GET() {
  try {
    return answer(await getHomeView());
  } catch (error) {
    if (error instanceof ListedIdsUnavailable) return answer({ error: LISTED_IDS_MESSAGE, code: 'ids' }, 503);
    // The class of the error only: a message can hold a query or a path.
    console.error(`/api/home was not made: ${error instanceof Error ? error.constructor.name : 'unknown'}`);
    return answer({ error: 'the item list of Home could not be made', code: 'failed' }, 503);
  }
}
