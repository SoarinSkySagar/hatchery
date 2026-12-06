# ENSv2 on Sepolia: spike notes (Task 3, in progress)

Source: https://docs.ens.domains/ens-deployments (Sepolia ENSv2 table); ABIs in
github.com/ensdomains/contracts-v2 at commit 07e55a05 under contracts/deployments/sepolia/.

| Contract | Address |
|---|---|
| RootRegistry | 0xb458d6a3a77919449d03e7a6903c26827c1ec43f |
| ETHRegistry | 0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4 |
| ETHRegistrar | 0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3 |
| UniversalResolverV2 | 0x24e1d8e068620b647ca097f961a61055f4f42d72 |
| UpgradableUniversalResolverProxy | 0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe |
| UserRegistryImpl | 0x9bd8a88719068d09ecee662f36c0e3856708366a |
| PermissionedResolverImpl | 0x115eb53f0c60696633855f90b138178fb40b2b2c |
| VerifiableFactory | 0xda70306c98e97ece36f997a21368e53298572991 |
| MockUSDC (registration fee token, free mint) | 0x240b0316df57887dbbe58b586508b19e633a14aa |

## hatchery.eth (verified on-chain)
- ETHRegistry.findOwner("hatchery") = 0x77Be51127025b4247d48CEd62Dedde357315F79c (matches SEPOLIA_ROOT_KEY)
- expiry 1827880512 (about Dec 2027)
- resolver = 0xb597a48f4CA6a95c9C025E0DC01F7Fa1B8603131; subregistry = none yet
- viem getEnsAddress("hatchery.eth") works against Sepolia (resolves to 0x77Be...)

## Open (still to do for Task 3)
- Subnames need a subregistry for hatchery.eth (UserRegistry via VerifiableFactory, then
  ETHRegistry.setSubregistry), then registry.register(label, owner, registry, resolver, roles, expiry).
- Records are set on the resolver (PermissionedResolver), including coinType 2147483944.

## Task 3 result (verified, smoke-ens passes)
- hatchery.eth subregistry deployed: 0x0AEE0e0c584E9a47CeD251846a004A92EEa17A99 (UserRegistry proxy via VerifiableFactory.deployProxy(UserRegistryImpl, salt, initialize([{account, roleBitmap}]))), attached with ETHRegistry.setSubregistry(tokenId, registry).
- Subname: registry.register(label, owner, subregistry=0x0, resolver, roleBitmap, expiry). Expiry must not exceed the parent's.
- Records: PermissionedResolver (0xb597...) setText/setAddress(dnsEncodedName, ...). DNS name encoding via viem/ens packetToBytes. Root roles on that resolver already include all setters for 0x77Be...
- Removal: registry.unregister(tokenId). GOTCHA: records stay on the resolver, and an unregistered name falls back to the parent's resolver, so it keeps resolving the old text. removeSubname(name, clearTextKeys) blanks them first.
- GOTCHA: public RPC can lag a block behind; poll after writes before asserting on reads.
- Deeper names (team.hatchery.eth -> agent.team.hatchery.eth) auto-create a child registry per parent in createSubname (untested beyond depth 1).

## ENS writer (2026-12-06, from the ABIs; NOT yet verified live)
- Records: PermissionedResolverImpl has `multicall(bytes[])`; the adapter sends every setText/setAddress of a name as
  ONE multicall (records are keyed by name, so they need not wait for the registration).
- No registry call creates a name and sets its records together: a name is `register` + resolver `multicall`
  (2 txs); the first child of a name adds `VerifiableFactory.deployProxy` + `setSubregistry` (2 more).
- Permissions are EnhancedAccessControl: `roles(resource, account)`, `ROOT_RESOURCE()` (covers every name of the
  contract), one role per nybble of the low 128 bits, its admin role 128 bits higher. `grantRootRoles(roleBitmap,
  account)` on a registry (UserRegistryImpl) or on the PermissionedResolver grants contract-wide roles; the resolver's
  `grantRoles` is `pure` (disabled). `setApprovalForAll` is ERC-1155 transfer approval only, not registry rights.
- scripts/ens-writer-setup.ts grants the writer, from the platform wallet, the regular roles whose admin the platform
  holds (`roles(ROOT_RESOURCE, platform)`) on hatchery.eth's registry (0x0AEE...), every user/agent registry and the
  resolver (0xb597...), then simulates a `register` and a `multicall` from the writer's address.
- Registries the writer deploys are initialized with ROLES_ALL for the writer AND the platform wallet (co-admin).
- To verify live: that `register` by a root-role holder does not also require holding the roles it hands the owner
  (`--with-admin` grants the admin roles too if it does); that the resolver's setters accept contract-wide (root)
  roles for every name; that 0x77Be holds the admin roles on resolver 0xb597 (the script prints CANNOT otherwise).

## Task 5: ERC-8004 identity (verified, smoke-erc8004 passes)
- Sepolia IdentityRegistry: 0x8004A818BFB912233c491871b3d84c89A494BD9e (from github.com/erc-8004/erc-8004-contracts README); ABI in engine/abi/IdentityRegistry.json.
- `register(string agentURI)` mints an ERC-721; agentId comes from the `Registered(agentId, agentURI, owner)` event.
- ENSIP-25 key: `agent-registration[0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e][<agentId>]` = "1", set as a text record via the ENS adapter.
- GOTCHA: public Sepolia RPC returns stale nonces between calls ("nonce too low"). Both adapters use viem's shared `nonceManager`.
- Identities are permanent NFTs; smoke runs leave a few (e.g. ids 11533, 11534) behind. Harmless on testnet.
