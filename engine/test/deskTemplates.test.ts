import { expect, test } from 'vitest';
import { DESK_TEMPLATES, loadDeskTemplate } from '../src/platform/templates';

test('both desk templates load from the repo templates folder', () => {
  for (const t of DESK_TEMPLATES) expect(loadDeskTemplate(t).desk).toBe(t);
});
