/** The decorative initial of an account's login: the first character, upper-cased, or '?' for an empty login. */
export function initialOf(login: string): string {
  return login.trim().charAt(0).toLocaleUpperCase() || '?';
}
