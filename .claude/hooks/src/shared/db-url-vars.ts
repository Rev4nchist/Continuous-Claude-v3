/**
 * Database URL variables, first match wins.
 *
 * Its own module so that a hook can read the list without the pg package.
 * There is no baked-in default: a credential in source is a leak, and a
 * silent fallback hides an install that never exported the variable.
 */
export const DB_URL_VARS = ['CONTINUOUS_CLAUDE_DB_URL', 'DATABASE_URL', 'OPC_POSTGRES_URL'] as const;
