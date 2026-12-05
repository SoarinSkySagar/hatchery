import '../src/net/ipv4'; // must load first: fast IPv4-only DNS (see the file)
import { readEnv } from '../src/env';
import { topUpHbar } from '../src/hedera/accounts';
import { createOperator } from '../src/hedera/client';

/** usage: tsx scripts/topup.ts <accountId> [min=8] [target=15]: sends the root's HBAR to a trader account that is short of fee HBAR. */
const env = readEnv();
const c = createOperator(env.HEDERA_OPERATOR_ID!, env.HEDERA_OPERATOR_KEY!).client;
console.log('added', await topUpHbar(c, process.argv[2]!, Number(process.argv[3] ?? 8), Number(process.argv[4] ?? 15)), 'HBAR');
c.close();
