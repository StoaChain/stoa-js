/**
 * node-failover.ts regression suite — Phase -1.2 safety net.
 *
 * Tests the pure URL-construction + config + failover logic. The real
 * fetch calls are mocked so we never hit a network in CI.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getActiveBaseUrl,
  getActiveHost,
  getActivePactUrl,
  getActiveSpvUrl,
  getActiveGasLimit,
  getNodeGasLimit,
  getNodeConfig,
  getCurrentNodeStatus,
  setNodeConfig,
  withFailover,
  resetNodeFailover,
  CHAINWEB_DEFAULT_GAS_LIMIT,
  getActiveNetworkId,
  setActiveNetworkIdResolver,
  setActiveBaseUrlResolver,
} from "../src/network";

const NODE2 = "https://node2.stoachain.com";
const NODE1 = "https://node1.stoachain.com";

// Reset to the default node2 state before every test
beforeEach(() => {
  setNodeConfig("node2");
});

// ══ setNodeConfig + getNodeConfig ═════════════════════════════════════════════
describe("setNodeConfig / getNodeConfig", () => {
  it("default (node2): primary=node2, fallback=node1", () => {
    setNodeConfig("node2");
    const cfg = getNodeConfig();
    expect(cfg.primary).toBe(NODE2);
    expect(cfg.fallback).toBe(NODE1);
  });

  it("node1 selected: primary=node1, fallback=node2", () => {
    setNodeConfig("node1");
    const cfg = getNodeConfig();
    expect(cfg.primary).toBe(NODE1);
    expect(cfg.fallback).toBe(NODE2);
  });

  it("custom URL: primary=custom, fallback=custom (its OWN fallback — never node2)", () => {
    // PRIVACY (StoaWallet RR#5): a custom node is frequently chosen for privacy /
    // censorship resistance / self-hosting. Failing over to node2.stoachain.com on a
    // transient error would leak the exact queries (addresses, balances, broadcasts)
    // to the default node the user deliberately avoided. So a custom node is its own
    // fallback. StoaWallet locks this same guarantee with "no-leak regression" tests.
    setNodeConfig("custom", "https://my-node.example.com");
    const cfg = getNodeConfig();
    expect(cfg.primary).toBe("https://my-node.example.com");
    expect(cfg.fallback).toBe("https://my-node.example.com");
  });

  it("custom without URL throws TypeError (post-v3.2.3 contract — closes F-SEC-002)", () => {
    // v3.2.3: setNodeConfig now throws on missing/malformed customUrl
    // rather than silently falling through to node2. Pre-v3.2.3 the path
    // was lenient and accepted any truthy string, allowing accidental
    // misconfiguration to silently route signed transactions through
    // wrong hosts. Synchronous throw is the correct boundary discipline.
    expect(() => setNodeConfig("custom", undefined)).toThrow(TypeError);
    expect(() => setNodeConfig("custom", undefined)).toThrow(/customUrl is required/);
  });

  it("setNodeConfig resets active host to primary", () => {
    setNodeConfig("node1");
    expect(getActiveHost()).toBe(NODE1);
    setNodeConfig("node2");
    expect(getActiveHost()).toBe(NODE2);
  });
});

// ══ getActiveGasLimit / getNodeGasLimit ═══════════════════════════════════════
describe("getActiveGasLimit / getNodeGasLimit", () => {
  it("node2 active → 2,000,000", () => {
    setNodeConfig("node2");
    expect(getActiveGasLimit()).toBe(2_000_000);
  });

  it("node1 active → 2,000,000 (both canonical Stoa nodes have same limit)", () => {
    setNodeConfig("node1");
    expect(getActiveGasLimit()).toBe(2_000_000);
  });

  it("custom node with override → uses the override", () => {
    setNodeConfig("custom", "https://unknown-host.example.com", 500_000);
    expect(getActiveGasLimit()).toBe(500_000);
  });

  it("custom node without override → falls back to chainweb default", () => {
    setNodeConfig("custom", "https://unknown-host.example.com");
    expect(getActiveGasLimit()).toBe(CHAINWEB_DEFAULT_GAS_LIMIT);
  });

  it("CHAINWEB_DEFAULT_GAS_LIMIT is 1_600_000", () => {
    expect(CHAINWEB_DEFAULT_GAS_LIMIT).toBe(1_600_000);
  });

  it("getNodeGasLimit queries presets by name", () => {
    // v3.2.3: customUrl must be a valid https:// URL; pre-v3.2.3 this test
    // passed `"x"` which would have been accepted as PRIMARY_HOST, producing
    // a malformed chainweb URL on the next read attempt. Now uses a proper
    // https URL so the customGasLimit assignment under test still happens.
    setNodeConfig("custom", "https://node.example.com", 777_777);
    expect(getNodeGasLimit("node2")).toBe(2_000_000);
    expect(getNodeGasLimit("node1")).toBe(2_000_000);
    expect(getNodeGasLimit("custom")).toBe(777_777);
  });
});

// ══ URL construction ══════════════════════════════════════════════════════════
describe("URL construction (getActiveBaseUrl / getActivePactUrl / getActiveSpvUrl)", () => {
  beforeEach(() => {
    setNodeConfig("node2");
  });

  it("getActiveBaseUrl includes chainweb path + network", () => {
    const url = getActiveBaseUrl();
    expect(url).toBe(`${NODE2}/chainweb/0.0/stoa`);
  });

  it("getActivePactUrl builds chain-scoped Pact endpoint", () => {
    expect(getActivePactUrl("0")).toBe(`${NODE2}/chainweb/0.0/stoa/chain/0/pact`);
    expect(getActivePactUrl("3")).toBe(`${NODE2}/chainweb/0.0/stoa/chain/3/pact`);
  });

  it("getActiveSpvUrl builds chain-scoped SPV endpoint", () => {
    expect(getActiveSpvUrl("0")).toBe(`${NODE2}/chainweb/0.0/stoa/chain/0/pact/spv`);
  });

  it("reflects active host switch when node changes", () => {
    setNodeConfig("node1");
    expect(getActivePactUrl("0")).toBe(`${NODE1}/chainweb/0.0/stoa/chain/0/pact`);
  });
});

// ══ getCurrentNodeStatus ══════════════════════════════════════════════════════
describe("getCurrentNodeStatus", () => {
  it("returns primary + fallback + active + isOnPrimary flag", () => {
    setNodeConfig("node2");
    const s = getCurrentNodeStatus();
    expect(s.primary).toBe(NODE2);
    expect(s.fallback).toBe(NODE1);
    expect(s.active).toBe(NODE2);
    expect(s.isOnPrimary).toBe(true);
  });
});

// ══ withFailover — the actual resilience logic ═══════════════════════════════
describe("withFailover — primary-fallback retry", () => {
  beforeEach(() => {
    setNodeConfig("node2");
  });

  it("returns fn result immediately on success (no retry)", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    const result = await withFailover(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(`${NODE2}/chainweb/0.0/stoa`);
  });

  it("switches to fallback + retries on 'Failed to fetch' error", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce("ok-on-fallback");
    const result = await withFailover(fn);
    expect(result).toBe("ok-on-fallback");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenNthCalledWith(1, `${NODE2}/chainweb/0.0/stoa`);
    expect(fn).toHaveBeenNthCalledWith(2, `${NODE1}/chainweb/0.0/stoa`);
    expect(getCurrentNodeStatus().active).toBe(NODE1);
  });

  it("switches on NetworkError", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("NetworkError when attempting to fetch resource"))
      .mockResolvedValueOnce("ok");
    await withFailover(fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("switches on ECONNREFUSED", async () => {
    const fn = vi.fn()
      .mockRejectedValueOnce(new Error("connect ECONNREFUSED 127.0.0.1:443"))
      .mockResolvedValueOnce("ok");
    await withFailover(fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("switches on AbortError (timeout signal)", async () => {
    const abortErr = new Error("Aborted");
    abortErr.name = "AbortError";
    const fn = vi.fn()
      .mockRejectedValueOnce(abortErr)
      .mockResolvedValueOnce("ok");
    await withFailover(fn);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("does NOT failover on non-network errors (Pact / business errors)", async () => {
    // Pact errors have messages like "tx-result: Failure" — not network failures
    const businessErr = new Error("tx-result: Failure: row-not-found");
    const fn = vi.fn().mockRejectedValue(businessErr);
    await expect(withFailover(fn)).rejects.toThrow("tx-result: Failure");
    // fn must be called only once — no retry on fallback
    expect(fn).toHaveBeenCalledTimes(1);
    // Active host stays on primary
    expect(getCurrentNodeStatus().active).toBe(NODE2);
  });

  it("does NOT retry if already on fallback and fails again", async () => {
    // First call: failover from NODE2 → NODE1 (first network error)
    const fn1 = vi.fn()
      .mockRejectedValueOnce(new Error("Failed to fetch"))
      .mockResolvedValueOnce("ok");
    await withFailover(fn1);
    expect(getCurrentNodeStatus().active).toBe(NODE1);

    // Second call: already on fallback, a network error must throw (no double-retry)
    const fn2 = vi.fn().mockRejectedValue(new Error("Failed to fetch"));
    await expect(withFailover(fn2)).rejects.toThrow("Failed to fetch");
    expect(fn2).toHaveBeenCalledTimes(1);
  });
});

// ══ withFailover — concurrent retry race ═════════════════════════════════════
describe("withFailover — concurrent retry race", () => {
  beforeEach(() => {
    setNodeConfig("node2");
  });

  it("retries on fallback for both concurrent calls when primary fails", async () => {
    try {
      const fn1 = vi.fn()
        .mockRejectedValueOnce(new Error("Failed to fetch"))
        .mockResolvedValueOnce("ok-on-fallback");
      const fn2 = vi.fn()
        .mockRejectedValueOnce(new Error("Failed to fetch"))
        .mockResolvedValueOnce("ok-on-fallback");

      const [r1, r2] = await Promise.all([withFailover(fn1), withFailover(fn2)]);

      expect(r1).toBe("ok-on-fallback");
      expect(r2).toBe("ok-on-fallback");
      expect(fn1).toHaveBeenCalledTimes(2);
      expect(fn2).toHaveBeenCalledTimes(2);
    } finally {
      resetNodeFailover();
    }
  });
});

// ══ resetNodeFailover ═════════════════════════════════════════════════════════
describe("resetNodeFailover", () => {
  it("returns observable state slots to initial values after mutation", () => {
    setNodeConfig("custom", "https://x.example.com", 500_000);

    resetNodeFailover();

    expect(getNodeConfig().primary).toBe(NODE2);
    expect(getNodeConfig().fallback).toBe(NODE1);
    expect(getActiveHost()).toBe(NODE2);
    expect(getCurrentNodeStatus().isOnPrimary).toBe(true);
    // customGasLimit slot is observable via getNodeGasLimit("custom") (returns the
    // customGasLimit module variable directly, NOT the NODE_GAS_LIMITS map lookup).
    // Asserting it pins the 5th state slot reset that resetNodeFailover claims.
    expect(getNodeGasLimit("custom")).toBe(CHAINWEB_DEFAULT_GAS_LIMIT);
  });
});

// ══ retryTimer.unref() on Node ════════════════════════════════════════════════
describe("retryTimer unref on Node", () => {
  it("invokes .unref() on the setInterval handle when failover starts the retry loop", async () => {
    const unrefSpy = vi.fn();
    const fakeHandle = { unref: unrefSpy } as unknown as ReturnType<typeof setInterval>;
    const setIntervalSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation(() => fakeHandle);

    try {
      const fn = vi.fn()
        .mockRejectedValueOnce(new Error("Failed to fetch"))
        .mockResolvedValueOnce("ok");
      await withFailover(fn);

      expect(setIntervalSpy).toHaveBeenCalled();
      expect(unrefSpy).toHaveBeenCalledTimes(1);
    } finally {
      setIntervalSpy.mockRestore();
      // stop any retry loop and restore initial state for subsequent tests
      resetNodeFailover();
    }
  });
});

/**
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 * THE ACTIVE NETWORK ID — signing against a clone of the live chain.
 *
 * Added 2026-12-20, after Ouronet's smart swap failed on its Homunculus mocknet with a bare
 * browser "Failed to fetch" while all nine of its reads came back green. The asymmetry is the
 * whole story: Chainweb does not enforce `networkId` on `/local` and does enforce it on `/send`,
 * so a consumer signing with the `KADENA_NETWORK` literal reads a mocknet perfectly and can
 * never write to it.
 *
 * This had been carried as a `patch-package` patch in the consuming app for weeks. A patch is
 * version-pinned by filename: this package moving 4.4.0 -> 4.5.0 would have stopped it applying
 * silently, with no error, leaving a mocknet mode that looked supported and was not. Hence here,
 * in the package, with tests.
 * ══════════════════════════════════════════════════════════════════════════════════════════════
 */
describe("active network id resolver", () => {
  afterEach(() => {
    // Module-private state: every test must hand the module back as it found it.
    setActiveNetworkIdResolver(() => "stoa");
    setActiveBaseUrlResolver(null);
  });

  it("defaults to the mainnet literal, so this is a drop-in for every existing consumer", () => {
    expect(getActiveNetworkId()).toBe("stoa");
    expect(getActiveBaseUrl()).toContain("/chainweb/0.0/stoa");
  });

  it("a resolver changes what signing sites and URLs see", () => {
    setActiveNetworkIdResolver(() => "homunculus");
    expect(getActiveNetworkId()).toBe("homunculus");
    expect(getActiveBaseUrl()).toContain("/chainweb/0.0/homunculus");
  });

  it("is asked EVERY time, so a toggle mid-session is honoured", () => {
    /* A snapshotted string would be read once and then be wrong — which is the reason this is a
       function and not a setter taking a value. */
    let net = "stoa";
    setActiveNetworkIdResolver(() => net);
    expect(getActiveNetworkId()).toBe("stoa");
    net = "homunculus";
    expect(getActiveNetworkId()).toBe("homunculus");
  });

  it("a base-url override replaces host AND network segment together", () => {
    // `setNodeConfig`'s custom path is https-only by design, so it cannot reach a plain-HTTP
    // loopback mocknet. This is the seam for exactly that case.
    setActiveBaseUrlResolver(() => "http://127.0.0.1:19848/chainweb/0.0/homunculus");
    expect(getActiveBaseUrl()).toBe("http://127.0.0.1:19848/chainweb/0.0/homunculus");
    expect(getActivePactUrl("0"))
      .toBe("http://127.0.0.1:19848/chainweb/0.0/homunculus/chain/0/pact");
  });

  it("a FALSY return declines rather than blanking the URL", () => {
    /* The resolver is a standing function that decides per call whether its case applies. If
       `null` meant "override to nothing", normal failover would be destroyed by installing a
       resolver that is simply not active right now. */
    setActiveBaseUrlResolver(() => null);
    expect(getActiveBaseUrl()).toContain("stoachain.com");
    expect(getActiveBaseUrl()).toContain("/chainweb/0.0/stoa");
  });
});
