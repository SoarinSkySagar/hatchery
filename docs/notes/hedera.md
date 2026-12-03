# Hedera primitives: verified on testnet (Task 4)

`pnpm -C engine tsx scripts/smoke-hedera.ts` passes all 8 checks.

- Child account key = KeyList threshold 1 of [childKey, parentKey]; the parent can sweep a child with only its own signature.
- Allowance: `approveHbarAllowance`; a draw above the remaining amount fails (AMOUNT_EXCEEDS_ALLOWANCE). The spender pays the draw fee, so traders need a few HBAR.
- Topics: a submit-key topic rejects the operator alone with INVALID_SIGNATURE; the operator pays, the key holder signs. `adminKey` allows `updateSubmitKey`.
- GOTCHA: consensus-node `AccountBalanceQuery` returns BUSY persistently on testnet. Balances come from the mirror node (`balanceTinybars` polls until two reads agree).
- GOTCHA: the mirror rejects `sequencenumber=gt:0`; omit the filter when starting from 0.
- Mirror lags consensus by ~2-5s: poll after writes before asserting.
