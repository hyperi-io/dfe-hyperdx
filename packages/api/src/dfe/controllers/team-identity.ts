// Whose ClickHouse connection a team holds.

/**
 * The ClickHouse users a team's connections sign in as, other than the one the
 * team is named after. A team that has any is given nothing over them.
 */
export function foreignUsers(
  held: { username?: string }[],
  identity: string,
): (string | undefined)[] {
  return held
    .map(({ username }) => username)
    .filter(username => username !== identity);
}
