/** The platform's username rule (v3 design): 3-20 characters, lowercase, digits and inner hyphens, not reserved. */
export const USERNAME_RE = /^[a-z][a-z0-9-]{1,18}[a-z0-9]$/;

export const RESERVED = ['hatchery', 'www', 'api', 'app', 'admin', 'root', 'platform', 'elder', 'warden', 'notary', 'embassy', 'gate', 'scout', 'purse'];

/** The platform's name. It is not an agent: every user's root agent is `<username>.hatchery.eth`. */
export const PLATFORM_NAME = 'hatchery.eth';
export const rootNameOf = (username: string) => `${username}.${PLATFORM_NAME}`;

/** Why a name is refused, or null when it passes. Same rule the API applies; the API has the last word. */
export function usernameProblem(name: string): string | null {
  if (name.length === 0) return 'Pick a name of 3 to 20 characters.';
  if (/[^a-z0-9-]/.test(name)) return 'Use lowercase letters, digits and hyphens only.';
  if (!/^[a-z]/.test(name)) return 'Start with a letter.';
  if (name.length < 3) return 'At least 3 characters.';
  if (name.length > 20) return 'At most 20 characters.';
  if (name.endsWith('-')) return 'End with a letter or a digit.';
  if (RESERVED.includes(name)) return `“${name}” is reserved by the platform.`;
  if (!USERNAME_RE.test(name)) return 'Use lowercase letters, digits and hyphens only.';
  return null;
}
