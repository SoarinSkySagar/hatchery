import { readFileSync } from 'node:fs';
import { loadDesk, type DeskSpec } from '../stack/desk';

/**
 * The desk templates users can start. Read relative to this file (src/platform/ in the source tree, dist/bundle/ when
 * compiled): both sit two levels under engine/, so ../../../templates is the repo's templates folder either way.
 */
export const DESK_TEMPLATES = ['hbar-desk', 'eth-desk'] as const;
export function loadDeskTemplate(name: (typeof DESK_TEMPLATES)[number]): DeskSpec {
  return loadDesk(readFileSync(new URL(`../../../templates/${name}.yaml`, import.meta.url), 'utf8'));
}
