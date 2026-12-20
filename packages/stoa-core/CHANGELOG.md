# Changelog

All notable changes to `@stoachain/stoa-core`.

This package was born from the v4.0.0 split of `@stoachain/ouronet-core`. Pre-v4 history of the chain-generic surfaces (signing, wallet, crypto, network failover, gas, guard, errors, observability, dalos, reads, pact-format) lives in the [`@stoachain/ouronet-core` CHANGELOG](https://github.com/StoaChain/stoa-js/blob/main/packages/ouronet-core/CHANGELOG.md) v0.x–v3.3.8 entries — every release of `@stoachain/ouronet-core` shipped that infrastructure baked into the same package.

## 4.6.0 — 2026-12-20

### The active network id — signing against a clone of the live chain

New, additive, and a drop-in: `getActiveNetworkId()`, `setActiveNetworkIdResolver()`,
`setActiveBaseUrlResolver()`, exported from `network/` and re-exported from `constants/` beside
`KADENA_NETWORK` itself. `rawCalibratedRead` now signs with the accessor.

`KADENA_NETWORK` remains the literal `"stoa"` and is unchanged. The resolver DEFAULTS to it, so
a consumer that never calls the setter behaves byte for byte as before.

**Why a literal cannot answer this.** A network name appears twice per call — in the URL path
segment and inside the SIGNED command — and both must match the node. The URL half can be moved
from outside (`setNodeConfig` moves the host); the signed half is baked in at signing time from
whatever constant the builder imported. So a consumer could point every request at a mocknet and
still sign all of them for mainnet.

**The failure is asymmetric, which is why it hid.** Chainweb does not enforce `networkId` on
`/local` and does enforce it on `/send`. Against Ouronet's Homunculus mocknet every READ worked
and only the WRITE failed — as a bare browser `Failed to fetch`, because the node refuses, node
failover moves to the next host, and that host is cross-origin HTTPS. Reported 2026-12-20.

**`setActiveBaseUrlResolver` is for the host half**, and exists because `setNodeConfig`'s
`"custom"` path is deliberately `https:`-only — a real guard against downgrading a user-chosen
node — and therefore cannot point at a plain-HTTP loopback mocknet. A falsy return DECLINES
rather than blanking the URL, so normal node2/node1 failover is untouched whenever the special
case does not apply.

This had been carried as a `patch-package` patch in a consuming app. A patch is version-pinned
by filename, so this package's own `4.4.0 → 4.5.0` bump would have stopped it applying silently.

### Peer dependency

- `@stoachain/kadena-stoic-legacy` `4.5.0` → **`4.6.0`** (the two release atomically).

## 4.5.0 — 2026-09-15

**MINOR — `createWalletPairFromDalosBitString`, the "stoic" SeedType, additive.** Atomic pair with `@stoachain/kadena-stoic-legacy@4.5.0`.

Adds a new derivation path on `KadenaWalletBuilder` for the Stoic Chainweb flow: `createWalletPairFromDalosBitString(bitString, index)` derives a Chainweb Ed25519 keypair + `k:` account name directly from an already-validated 1600-bit DALOS Genesis seed bitstring, via `@ouronet/dalos-crypto/chainweb`'s `generateFromBitStringAtIndex`. Unlike the mnemonic-based paths, there is no word count or checksum to validate — the bitstring's validity is the caller's responsibility (typically the DALOS Genesis registry, upstream of this call) — so this is kept as a sibling static method rather than folded into `createWalletPairFromMnemonic`, whose contract is specifically "validate + derive from a mnemonic string."

`SeedType` gains a new `"stoic"` member. `isValidMnemonic` gets an explicit `case "stoic": return false` rather than falling through to the BIP39 default branch, since a bitstring has nothing meaningful for that method to validate.

`@ouronet/dalos-crypto` dependency bumped `4.0.4` → `4.5.1` for the new `/chainweb` subpath. Return values (`publicKey`/`secretKey`) are hex-encoded to match the shape every other method on `KadenaWalletBuilder` already returns; `address` is additionally surfaced since it's the actual spendable account name this derivation exists to produce.

Verified against the frozen Go↔TypeScript DALOS test-vector corpus (determinism + index-independence).

No exports removed or changed shape; no behavior change to any existing method. `@stoachain/kadena-stoic-legacy@4.5.0` carries no code changes — bumped solely to hold the atomic-pair invariant.

**775 specs pass** (was 763; +12 from the new `wallet-builder-stoic.test.ts` frozen-corpus suite).

## 4.4.0 — 2026-09-07

**MINOR — Yin Engine live gas-price floor, additive.** Atomic pair with `@stoachain/kadena-stoic-legacy@4.4.0`.

StoaChain's minimum gas price moved from a fixed constant to a live-rising "Yin Engine" floor: starts at `GENESIS_MIN_GAS_ANU` (10,000 ANU) at genesis `2026-02-23T18:00:00Z` (unix `1771869600`), rises by 1 ANU every 3 hours (`GAS_PRICE_INTERVAL_S` = 10,800s), capped at `MAX_GAS_ANU` (400,000 ANU). Post-fork, chainweb-node rejects any signed transaction priced below the floor as of its own `creationTime`.

This formula had already been independently re-implemented four times across the ecosystem (OuronetUI, `@ouronet/ouronet-core`, `@ancientpantheon/khronoton-core`, and the AncientHoldings hub) before landing here as the single canonical source. `@stoachain/stoa-core` is a direct or transitive dependency of essentially every StoaChain consumer, so this is the one place everyone should get it from going forward.

New exports on `@stoachain/stoa-core/gas` (`src/gas/yinEngine.ts`, re-exported via `gas/index.ts`):
- `GENESIS_TIME_S`, `GENESIS_MIN_GAS_ANU`, `MAX_GAS_ANU`, `GAS_PRICE_INTERVAL_S` — the formula's constants.
- `minGasPriceAnu(creationTimeS)` — the floor (ANU) for a given `creationTime`. Clamps pre-genesis to `GENESIS_MIN_GAS_ANU`, is monotonically non-decreasing, and never exceeds `MAX_GAS_ANU`.
- `anuToStoaNumber(anu)` — precision-safe ANU→STOA `number` conversion for values going into a transaction's meta (chainweb hashes and validates it exactly). Builds the exact decimal string via `padStart` rather than doing plain float division (`anu / ANU_PER_STOA`, which the existing `anuToStoa` still does and remains correct for display purposes). Round-trips exactly across the full 10,000–400,000 ANU range.
- `stoaGasMeta(nowS?)` — the anti-race primitive: one clock read produces both `creationTime` and the `gasPrice` derived from that exact `creationTime`, so a tick-boundary crossing between two separate reads can't silently underprice a transaction.

`CodexSigningStrategy.execute()`'s `buildCtx` (in `src/signing/codexStrategy.ts`) now also carries `gasPrice` and `creationTime`, sourced from a single `stoaGasMeta()` call per `execute()` invocation — both the simulate build and the real build see the identical pair. This extends the same seam that already solves the equivalent problem for `gasLimit`. Purely additive to the `build` callback's context object: existing consumers that destructure only `{ gasLimit, capsKeyPub, guardPubs }` are unaffected.

No exports removed or changed shape. No behavior change to any existing function (`anuToStoa`, `GAS_PRICE_MIN_ANU`, `calculateAutoGasLimit`, etc. are all untouched). `@stoachain/kadena-stoic-legacy@4.4.0` carries no code changes — bumped solely to hold the atomic-pair invariant.

**763 specs pass** (was 737; +26 from the new Yin Engine test-vector suite plus the `CodexSigningStrategy` anti-race regression test).

## 4.3.7 — 2026-07-22

**PATCH — dependency rename, no functional change.** Atomic pair with `@stoachain/kadena-stoic-legacy@4.3.7`.

The DALOS cryptography dependency moved scope: `@stoachain/dalos-crypto@4.0.3` → **`@ouronet/dalos-crypto@4.0.4`**. Same code — 4.0.4 is 4.0.3 republished under the owning organisation's scope, with the Genesis 105-vector corpus byte-identical. The `./dalos` subpath re-exports exactly what it did before, so no import in this package's public surface changes shape.

This release exists so consumers stop pulling the deprecated `@stoachain/dalos-crypto` transitively. A published tarball's dependencies cannot be edited, so 4.3.6 would have kept resolving the old name forever — anyone on `@stoachain/stoa-core` should move to 4.3.7 before the old DALOS package is deprecated.

Part of the Phase-4 reorganisation, which also moved the Ouronet-level packages out to [`OuroborosNetwork/ouronet-libs`](https://github.com/OuroborosNetwork/ouronet-libs) as `@ouronet/ouronet-core` and `@ouronet/ouronet-codex`. This package and `@stoachain/kadena-stoic-legacy` remain the chain-level half and keep releasing from `StoaChain/stoa-js`.

**737 specs pass** (plus 18 skipped that are covered in ouronet-libs).

## 4.3.6 — 2026-06-11

**Fix — auto gas limit floor (`gas/gasUtils.ts`).** `calculateAutoGasLimit` now floors its result at the new exported `MIN_AUTO_GAS_LIMIT` (1,000) and uses graduated low-end multipliers (`<100 ×10`, `<200 ×5`, `<400 ×2.5`, `<500 ×2`, `<1000 ×1.5`); mid/high buckets unchanged.

A dirty-read (`/local`) under-reports the real on-chain cost of a *signed* tx — gas buy/redeem, signature verification, and the GAS_PAYER capability aren't all charged in a local read. A trivial contract call dirty-read at **8** gas but needed **105+** on-chain, so the old `calc(8) = 8×2.0 = 16` starved it (`Gas limit "16" exceeded: 105`). A multiplier on a near-zero estimate can't reach the real cost — the **floor is the load-bearing fix**. Gas *limit* is a ceiling (the fee is charged on gas *used*), so a generous floor costs nothing. The `0 → 0` "no sim data" sentinel is preserved.

Atomic-triplet bump — `@stoachain/kadena-stoic-legacy` + `@stoachain/ouronet-core` bumped 4.3.5 → 4.3.6 in lockstep per the cross-package version-pin invariant; those two are functionally identical to their 4.3.5 release (only stoa-core changed). **653 specs pass.**

## 4.3.5 — 2026-06-10

Atomic-triplet lockstep bump — `4.3.4 → 4.3.5` alongside `@stoachain/ouronet-core` (which carries the Smart Account deploy builder + keyset-ref-aware activation + T1 IGNIS-balance fix) and `@stoachain/kadena-stoic-legacy`, per the cross-package version-pin invariant. This package is functionally identical to its 4.3.4 release.

## 4.3.4 — 2026-06-08

Atomic-triplet lockstep bump — `4.3.3 → 4.3.4` alongside `@stoachain/ouronet-core` (which carries the UrStoa Collect-button hover fix) and `@stoachain/kadena-stoic-legacy`, per the cross-package version-pin invariant. This package is functionally identical to its 4.3.3 release.

## 4.3.3 — 2026-05-30

**PATCH — atomic-triplet alignment**. No code changes in THIS package; version bumped solely to maintain the atomic-triplet invariant enforced by `tests/v4-1-1-cross-package-version-pin.test.ts` (all 3 packages share the exact same version). The v4.3.3 release surface lives entirely in [`@stoachain/ouronet-core@4.3.3`](https://www.npmjs.com/package/@stoachain/ouronet-core) — additive StoicTag + governor-rotation builders/readers. The peer-dep pin on `@stoachain/kadena-stoic-legacy` was updated 4.3.2 → 4.3.3. Functionally identical to v4.3.2.

## 4.3.2 — 2026-05-30

**PATCH — atomic-triplet alignment**. No code changes in THIS package; version bumped solely to maintain the atomic-triplet invariant enforced by `tests/v4-1-1-cross-package-version-pin.test.ts` (all 3 packages share the exact same version). The v4.3.2 release surface lives entirely in [`@stoachain/ouronet-core@4.3.2`](https://www.npmjs.com/package/@stoachain/ouronet-core) — a frozen-keyset mutation fix in `resolveGuard` / `getKadenaAccountGuard`. The peer-dep pin on `@stoachain/kadena-stoic-legacy` was updated 4.3.1 → 4.3.2. Functionally identical to v4.3.1.

## 4.3.1 — 2026-05-27

**PATCH — ESM extensionless-relative-import fix** (atomic-triplet bump). Same bug pattern as [`@stoachain/ouronet-codex@0.2.1`](https://www.npmjs.com/package/@stoachain/ouronet-codex), discovered while smoke-testing the workspace in the wake of the AH-hub-reported codex packaging bug.

### The bug

`dist/**/*.js` re-exported from relative paths WITHOUT the `.js` extension — e.g. `dist/crypto/index.js:1` had `export { encryptString } from "./v1";`. Under Node 22+ strict ESM, this throws `ERR_MODULE_NOT_FOUND` at import-resolution. TypeScript with `moduleResolution: "bundler"` happily compiled extensionless imports; the emitted JS broke in real Node environments.

The bug didn't surface in production because all current consumers (OuronetUI via Vite, AH hub via Next.js) use bundler-based static imports — bundlers auto-resolve missing extensions. Only `await import('@stoachain/stoa-core/...')` from a strict ESM context (server-side dynamic imports) exposed it. No user was bitten; this is a preventive fix.

### The fix

29 source files updated, 57 imports rewritten. Per TypeScript's recommended ESM pattern (`.js`-suffix-in-source). `tsconfig` unchanged.

### Verification

- typecheck clean
- 653/653 specs pass (no regressions)
- Smoke test: `await import('@stoachain/stoa-core/crypto')` (and `/signing`, `/guard`, `/wallet`) succeed under Node 22+ strict ESM

### No API changes

Every v4.3.0 export keeps its signature. Atomic-triplet invariant preserved (test `v4-1-1-cross-package-version-pin.test.ts` continues to pass at 4.3.1).

## 4.3.0 — 2026-05-25

**MINOR — atomic-triplet bump aligned with `@stoachain/ouronet-core@4.3.0` additive surface (2 new account-rotation Pact builders).** No code changes in this package; version bumped solely to maintain the atomic-triplet invariant enforced by `tests/v4-1-1-cross-package-version-pin.test.ts` (all 3 packages share the same version) AND to keep peer-dep alignment (peer-dep on `@stoachain/kadena-stoic-legacy` bumped 4.2.2 → 4.3.0 in lockstep). Published from the same `v4.3.0` git tag.

### Compatibility

- Functionally identical to `4.2.2`. Consumers MAY pin to either version interchangeably.

## 4.2.2 — 2026-05-18

**PATCH — atomic-triplet bump aligned with `@stoachain/ouronet-core@4.2.2` additive surface.** No code changes in this package; version bumped solely to maintain the atomic-triplet invariant enforced by `tests/v4-1-1-cross-package-version-pin.test.ts` (all 3 packages share the same version) AND to keep peer-dep alignment (peer-dep on `@stoachain/kadena-stoic-legacy` bumped 4.2.1 → 4.2.2 in lockstep). Published from the same `v4.2.2` git tag.

### Compatibility

- Functionally identical to `4.2.1` and `4.2.0`. Consumers MAY pin to any of these versions interchangeably.

## 4.2.1 — 2026-05-16

**PATCH — atomic-triplet bump aligned with `@stoachain/ouronet-core@4.2.1` additive surface.** No code changes in this package; version bumped solely to maintain the atomic-triplet invariant enforced by `tests/v4-1-1-cross-package-version-pin.test.ts` (all 3 packages share the same version) AND to keep peer-dep alignment (peer-dep on `@stoachain/kadena-stoic-legacy` bumped 4.2.0 → 4.2.1 in lockstep). Published from the same `v4.2.1` git tag.

### Compatibility

- Functionally identical to `4.2.0`. Consumers MAY pin to either version interchangeably.

## 4.2.0 — 2026-05-09

**MINOR — architectural closures + atomic-triplet bump (atomic with `@stoachain/kadena-stoic-legacy@4.2.0` + `@stoachain/ouronet-core@4.2.0`).** Released 2026-05-09. Closes audit findings F-API-018 (readonly sweep) and F-TEST-002 (foreign-key fixture in universal-sign).

### Changed — audit closures

- **REQ-21 / F-API-018 — Readonly sweep across stoa-core public types.** Aggressive `readonly` modifier sweep across ~30 public type fields: `signing/types.ts` (`IKadenaKeypair`, `KeyResolver`, `PactClient`), `wallet/types.ts` (`BalanceResolver`-adjacent shapes), `guard/guardUtils.ts` (`GuardAnalysis`), `errors/transactionErrors.ts`, `signing/universalSign.ts` (`UniversalKeypair`), `signing/partialSig.ts`. TypeScript-only signal — no runtime change. Carry-forward snippet (Phase 5 T5.11): _"v4.2.0 — Aggressive readonly sweep across ~85 public type fields (F-API-018). All public-type object-property fields in stoa-core and ouronet-core now carry readonly. Consumer impact: TypeScript-only signal; immutable spread/struct-copy required for previously-in-place mutations. Zero runtime change."_

- **REQ-25 / REQ-26 / F-TEST-002 — Universal-sign foreign-key fixture.** New foreign-key (`seedType: "foreign"`) fixture coverage in `tests/universal-sign.test.ts` — 3 new it-blocks asserting the universal-sign pipeline handles foreign-keypairs correctly without falling back to the dalos default-primitive path.

### Test surface

- 1 new regression-lock test file: `tests/v4-2-0-readonly-invariant.test.ts` (~12-15 type-level assertions verifying the readonly modifiers compile to TS2540 errors when consumer code attempts in-place mutation).
- 3 new it-blocks in `tests/universal-sign.test.ts` covering the foreign-key fixture (F-TEST-002).
- Test count: ~640 (v4.1.1) → ~668 (v4.2.0).

### Version

- Atomic-triplet bump 4.1.1 → 4.2.0 alongside `@stoachain/kadena-stoic-legacy` and `@stoachain/ouronet-core`.
- `@stoachain/kadena-stoic-legacy` peer-dep aligned to `4.2.0`.
- `@scure/bip39` peer-dep stays at exact-pin `1.2.1`; `@noble/curves` at `1.9.7` (independent upstream-version pins, unrelated to the StoaChain triplet bump).

### Migration

- Consumer impact: TypeScript-only. Code that mutated public-type fields in place (e.g., `kp.publicKey = '...'`, `analysis.threshold = 5`) now produces TS2540 at compile time. Switch to immutable spread copy: `const updatedKp = { ...kp, publicKey: newPub };`. Emitted JavaScript is byte-identical to v4.1.1.
- See [`MIGRATION-v4.2.md`](https://github.com/StoaChain/stoa-js/blob/main/MIGRATION-v4.2.md) at the monorepo root for the full v4.1.x → v4.2.0 transition guide and [`INTEGRATION-GUIDE.md`](https://github.com/StoaChain/stoa-js/blob/main/INTEGRATION-GUIDE.md) for cold-start consumer onboarding.

## 4.1.1 — 2026-05-08

### Added — typed error classes (v4.1.1 audit closures)
- `MnemonicMismatchError` (`src/wallet/errors.ts`, REQ-09 / F-SEC-009): typed wrapping of mnemonic-validation throws in `KadenaWalletBuilder.createWalletPairFromMnemonic`. Message strings unchanged.
- `SmartAccountAuthError` (`src/signing/errors.ts`, REQ-11 / F-BUG-008): thrown by `CodexSigningStrategy.execute()` when a Σ-prefix smart-account guard is detected on either `keysetRef` or `keys[]` AND no satisfiable codex path exists.

### Changed — audit closures
- **REQ-07 (F-SEC-006):** `KadenaWallet` adds `toJSON()` and `[Symbol.for("nodejs.util.inspect.custom")]()` methods that omit `secret` (and `balanceResolver`) from JSON.stringify and console.log output. Direct `wallet.secret` access preserved.
- **REQ-13 (F-API-008):** `SeedType` declaration now lives in `src/wallet/types.ts` only. `ouronet-core/codex/seedTypeMigration.ts` re-exports from `@stoachain/stoa-core/wallet`.
- **REQ-14 (F-API-012):** `SigningError` constructor now forwards original error via ES2022 `super(message, { cause: originalError })`. 5-arg constructor signature unchanged.
- **REQ-15 (F-API-013):** `GuardAnalysis.firstSignableButUnsatisfied` is now required (drop `?:`). Producer always populates the field with a -1 sentinel when no signable-but-unsatisfied branch exists.

### Test surface
- 8 new v4-1-1-*.test.ts files: kadena-wallet-redaction, mnemonic-mismatch, sigma-prefix-guard, signing-error-cause, guard-analysis-required-fields, dalos-import-style, gas-limit-colors-public, dist-structure, esm-roundtrip, type-preservation, package-metadata, peer-dep-coverage.
- Test count: ~575 → ~640 specs.

### Documentation
- `GAS_LIMIT_COLORS` marked `@public` JSDoc. Removal deferred to v4.2.0.

### Version
- Atomic-triplet bump 4.1.0 → 4.1.1 alongside `@stoachain/kadena-stoic-legacy` and `@stoachain/ouronet-core`.
- `@stoachain/kadena-stoic-legacy` peer-dep aligned to `4.1.1`.
- `@scure/bip39` peer-dep stays at exact-pin `1.2.1` (post-v4.1.0 hotfix `49d69a3` alignment with kadena-stoic-legacy's vendored copy).

## 4.1.0 — 2026-05-07

**MINOR — sovereign supply-chain migration (atomic with `@stoachain/kadena-stoic-legacy@4.1.0` + `@stoachain/ouronet-core@4.1.0`).** Retargets every internal `@kadena/*` import in this package to the new sibling subpaths under [`@stoachain/kadena-stoic-legacy`](https://www.npmjs.com/package/@stoachain/kadena-stoic-legacy) — a sovereign vendoring of `@kadena/{client,cryptography-utils,types,hd-wallet}` under StoaChain stewardship.

### Why

Post-Kadena-LLC, the StoaChain ecosystem cannot accept supply-chain risk on unmaintained upstream npm packages. v4.0.0 pinned the four `@kadena/*` peer-deps to exact versions (no `^`) as prep work — v4.1.0 is the follow-through: drop the upstream peer-deps entirely, depend on the StoaChain-stewarded vendored sibling, lock the migration with a runtime regression test that fails if any `@kadena/*` literal sneaks back into source or built output.

### What changed

  - **15 src + 10 test imports retargeted.** All 25 internal `@kadena/*` imports across `src/{signing,wallet,reads,pact}/` and `tests/` rewired to `@stoachain/kadena-stoic-legacy/{client,cryptography-utils,types,hd-wallet,hd-wallet/chainweaver}`. Each retarget preserves the imported symbol set byte-identically (`Pact`, `createClient`, `hash`, `binToHex`, `ICommand`, `IUnsignedCommand`, `ChainId`, `kadenaSign`, etc.) — the vendored module re-exports the upstream surface verbatim.
  - **Peer-deps trimmed.** Four `@kadena/*` peer-dep declarations removed from `package.json`. Single `@stoachain/kadena-stoic-legacy: "4.1.0"` exact-pin added. `@noble/curves: "1.9.7"` and `@scure/bip39: "1.6.0"` unchanged.
  - **Public type surface unchanged.** `IKadenaKeypair`, `ICommand`, `IUnsignedCommand`, `ChainId`, `KeyPair`, `IKeyset`, etc. — every type exported through `@stoachain/stoa-core/{signing,wallet,reads,pact}` retains the same shape. Consumers who import via subpath see no breaking change. The atomic-release invariant means `@stoachain/ouronet-core@4.1.0` simultaneously rewires its 12 interactions imports.
  - **Regression-lock added.** `tests/v4-1-0-no-kadena-imports.test.ts` (66 specs) walks `dist/**/*.{js,d.ts,cjs,d.cts}` + `src/**/*.ts` and asserts no `@kadena/*` literal occurs in any import statement, type reference, or string. Fails the CI build if a future regression silently reintroduces an upstream `@kadena/*` dependency.

### Tests

**551/551 pass** (was 485 in v4.0.1; +66 from the new regression-lock).

### Migration

For consumers importing through subpath, **no migration required** — every public surface keeps its byte-identical shape. Consumers who happen to import `@kadena/*` types directly in their own code can continue to do so (those upstream packages still exist on npmjs.com for the foreseeable future) — but the StoaChain-recommended path is to import the vendored types from `@stoachain/kadena-stoic-legacy/types`. See [`MIGRATION-v4.1.md`](https://github.com/StoaChain/stoa-js/blob/main/MIGRATION-v4.1.md) at the monorepo root for the full upgrade map.

## 4.0.1 — 2026-05-06

**PATCH, cosmetic (published-metadata cleanup).** Strips the redundant `devDependencies` block from `package.json`. Pre-v4.0.1 the published manifest carried a `devDependencies` block that duplicated the `peerDependencies` entries verbatim — workspace-tooling cruft (npm 7+ peer-dep auto-install in dev mode makes the duplicate unnecessary, but the line shipped to npmjs.com anyway, where it appeared as "Dev Dependencies" on the package page next to the canonical "Peer Dependencies" section). v4.0.1 drops the dupes — the npmjs.com page now shows only `dependencies` (`@stoachain/dalos-crypto@4.0.3`) and `peerDependencies` (the @kadena/* + @noble/curves + @scure/bip39 set). NO source-code change. NO behaviour change. NO breaking change. **485/485 tests pass** (regression-lock test `tests/package-version.test.ts` updated to assert `4.0.1`).

## 4.0.0 — 2026-05-06

**INITIAL RELEASE — born from the monorepo split.** `@stoachain/stoa-core` is the chain-generic StoaChain TypeScript foundation, extracted from `@stoachain/ouronet-core` v3.3.8 as part of the `stoa-js` monorepo restructure.

### What's in this package

Twelve subpath exports, one per chain-generic domain:

| Subpath | Purpose |
|---|---|
| `@stoachain/stoa-core/constants` | `KADENA_NETWORK`, `KADENA_CHAIN_ID`, `STOA_CHAINS`, `STOA_CHAIN_COUNT`, `KADENA_CHAINS`, failover-aware `getPactUrl(chainId)` / `getSpvUrl(chainId)` |
| `@stoachain/stoa-core/network` | `withFailover`, node failover state (`setNodeConfig`, `resetNodeFailover`, `getActiveHost`, `getActivePactUrl`, `getActiveSpvUrl`), `getFailoverClient` factory |
| `@stoachain/stoa-core/observability` | `getLogger()` / `setLogger(logger)` seam, `Logger` type, `InvalidLoggerError` |
| `@stoachain/stoa-core/signing` | `CodexSigningStrategy`, `KeyResolver`, `PactClient`, `IKadenaKeypair`, `IKeyset`, `fromKeypair`, `universalSignTransaction`, `sign`, partial-sig primitives |
| `@stoachain/stoa-core/wallet` | `KadenaWallet`, `KadenaWalletBuilder`, `BalanceResolver` seam, `StorageAdapter` |
| `@stoachain/stoa-core/crypto` | V1/V2 envelope encryption (`decryptStringV2`, `smartDecrypt`, `decryptStringV2WithDetails`, `smartDecryptWithDetails`), V1 fallback security advisory, typed crypto-error taxonomy |
| `@stoachain/stoa-core/errors` | Typed transaction errors (`createSigningError`, `createSimulationError`, `logDetailedError`, `UnknownPredicateError`) |
| `@stoachain/stoa-core/gas` | `calculateAutoGasLimit`, gas-calibration helpers |
| `@stoachain/stoa-core/guard` | Guard analysis (`analyzeGuard`), keyset normalisation (`normalizeKeysetRef`), Smart Ouronet Account `enforce-one` resolver |
| `@stoachain/stoa-core/reads` | `pactRead` + `setPactReader` / `getPactReader` seam, `rawCalibratedDirtyRead` (default uncached reader) |
| `@stoachain/stoa-core/pact` | Chain-generic format helpers: `formatDecimalForPact`, `formatIntegerForPact`, `mayComeWithDeimal`, `filterFreePositionData`, `formatEU`, `safeCreationTime` |
| `@stoachain/stoa-core/dalos` | DALOS account creation, primitive registry (`createDefaultRegistry`, `Leto`, `Artemis`, `Apollo`, `createGen1Primitive`) |

The root entry (`@stoachain/stoa-core`) is intentionally near-empty — consumers MUST reach into a subpath for tree-shaking. See the per-package `README.md` for the consumption pattern.

### What's NOT in this package

Anything Ouronet-specific lives in `@stoachain/ouronet-core`:

  - `KADENA_NAMESPACE = "ouronet-ns"`, `STOA_AUTONOMIC_*` accounts, `MAIN_TOKENS`, `TOKEN_ID_*`
  - The codex backup format (the `"1.2"` JSON envelope)
  - The 13 `interactions/*` Pact builders
  - cfm Pact-code string assembler

### Architecture preserved from `@stoachain/ouronet-core` v3.3.8

Three pluggable seams (DI without a framework):

  1. `setPactReader(fn)` — consumer wires a cache-aware reader at boot. `pactRead(...)` routes through it. Default is the uncached `rawCalibratedDirtyRead`.
  2. `KeyResolver` + `PactClient` interfaces — consumed by `CodexSigningStrategy`. Browser implements `ReduxCodexResolver`; server-side will implement `FileCodexResolver`.
  3. `BalanceResolver` (function-shaped, instance-level) — applied to `KadenaWallet.getBalance()`. Default throws if not configured.

Node failover is global state: `withFailover` switches active StoaChain node on health-check failure. Anything making an HTTP call routes through this — no `createClient(PACT_URL)` calls pinned to a single host.

### Tests

485 specs in `tests/`, covering the major surfaces: cfm-builders' format-helper subset, smart-account-auth, codex round-trip integration (lives in ouronet-core but exercises stoa-core's signing primitives), crypto v1+v2 + upgrade, gas, guard, network failover + nodeFailover state, pact-format, signing strategy + primitives, dalos integration, observability seam, error taxonomy.
