/**
 * The flag column comes with update 21. Until that is run in Supabase, the app
 * asks once, sees it is missing, and carries on without flags.
 */
let installed = true;
export const flagsInstalled = () => installed;

/** Runs a query that may use the flag column; if the column isn't there yet, runs it again without. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function withFlags<Q extends PromiseLike<any>>(query: (flags: boolean) => Q): Promise<Awaited<Q>> {
  const res = await query(installed);
  const { error } = res as { error: { message: string } | null };
  if (installed && error && /\bflag\b/.test(error.message)) {
    installed = false;
    return await query(false);
  }
  return res;
}
