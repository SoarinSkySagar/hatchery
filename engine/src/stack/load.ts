import { parse } from 'yaml';
import { defaultRegistry, type BlockRegistry } from '../blocks/registry';
import { Stack } from './schema';

export function loadStack(text: string, registry: BlockRegistry = defaultRegistry()): Stack {
  const stack = Stack.parse(parse(text));
  const u = registry.utilityBlock(stack.utility.block);
  if (!u) throw new Error(`unknown utility block "${stack.utility.block}"`);
  const t = registry.traderBlock(stack.trader.block);
  if (!t) throw new Error(`unknown trader block "${stack.trader.block}"`);
  u.params.parse(stack.utility.params);
  t.params.parse(stack.trader.params);
  return stack;
}
