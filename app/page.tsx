"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";

type RuntimeConfig = {
  environment: "PRODUCTION";
  sourceSha: string;
  apiLabel: string;
};

type BackendSession = {
  actorId: string;
  tenantId: string;
  customerId: string;
  environment: string;
};

type WalletCard = {
  id?: string;
  cardId?: string;
  type?: string;
  status?: string;
  last4?: string;
  expiry?: string;
  expiryMonth?: number;
  expiryYear?: number;
  currency?: string;
  alias?: string;
  balance?: number;
  availableBalanceMinor?: number;
  capabilities?: {
    freeze?: boolean;
    unfreeze?: boolean;
  };
};

type RequestResult<T> = {
  data: T;
  traceId: string;
};

type Screen = "home" | "cards" | "activity" | "profile";

const SESSION_KEY = "fastlink.production.wallet.session.v1";

function makeTraceId() {
  return globalThis.crypto?.randomUUID?.() ?? `fl-wallet-${Date.now()}`;
}

async function backendRequest<T>(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<RequestResult<T>> {
  const requestTraceId = makeTraceId();
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Trace-Id", requestTraceId);
  if (init.body) headers.set("Content-Type", "application/json");

  const response = await fetch(`/api/backend/${path.replace(/^\/+/, "")}`, {
    ...init,
    headers,
    cache: "no-store",
  });
  const traceId = response.headers.get("x-trace-id") || requestTraceId;
  const payload = (await response.json().catch(() => null)) as T | { message?: string } | null;
  if (!response.ok) {
    const message =
      payload && typeof payload === "object" && "message" in payload && payload.message
        ? String(payload.message)
        : `Backend request failed with HTTP ${response.status}`;
    throw new Error(`${message} · Trace ${traceId}`);
  }
  return { data: payload as T, traceId };
}

function normalizeCard(card: WalletCard) {
  const cardId = card.cardId || card.id || "";
  const balance =
    typeof card.balance === "number"
      ? card.balance
      : typeof card.availableBalanceMinor === "number"
        ? card.availableBalanceMinor / 100
        : null;
  const expiry =
    card.expiry ||
    (card.expiryMonth && card.expiryYear
      ? `${String(card.expiryMonth).padStart(2, "0")}/${String(card.expiryYear).slice(-2)}`
      : "—");
  return {
    ...card,
    cardId,
    status: String(card.status || "pending").toLowerCase(),
    last4: card.last4 || "—",
    currency: card.currency || "—",
    expiry,
    balance,
  };
}

export default function Home() {
  const [runtime, setRuntime] = useState<RuntimeConfig | null>(null);
  const [screen, setScreen] = useState<Screen>("home");
  const [token, setToken] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [session, setSession] = useState<BackendSession | null>(null);
  const [cards, setCards] = useState<ReturnType<typeof normalizeCard>[]>([]);
  const [checking, setChecking] = useState(true);
  const [loadingCards, setLoadingCards] = useState(false);
  const [busyCard, setBusyCard] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastTraceId, setLastTraceId] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);

  const disconnect = useCallback(() => {
    sessionStorage.removeItem(SESSION_KEY);
    setToken("");
    setTokenInput("");
    setSession(null);
    setCards([]);
    setError(null);
    setLastTraceId(null);
    setScreen("home");
  }, []);

  const loadCards = useCallback(async (activeToken: string) => {
    setLoadingCards(true);
    setError(null);
    try {
      const result = await backendRequest<WalletCard[]>("v1/cards", activeToken);
      setCards(Array.isArray(result.data) ? result.data.map(normalizeCard) : []);
      setLastTraceId(result.traceId);
      setRefreshedAt(new Date().toISOString());
    } catch (reason) {
      setCards([]);
      setError(reason instanceof Error ? reason.message : "Cards are unavailable");
    } finally {
      setLoadingCards(false);
    }
  }, []);

  const connect = useCallback(
    async (candidate: string) => {
      const clean = candidate.trim();
      if (!clean) {
        setError("Backend bearer session is required");
        return;
      }
      setChecking(true);
      setError(null);
      try {
        const result = await backendRequest<BackendSession>("v1/session", clean);
        if (result.data.environment !== "PRODUCTION") {
          throw new Error(`Session environment is ${result.data.environment}, expected PRODUCTION`);
        }
        sessionStorage.setItem(SESSION_KEY, clean);
        setToken(clean);
        setSession(result.data);
        setLastTraceId(result.traceId);
        await loadCards(clean);
      } catch (reason) {
        sessionStorage.removeItem(SESSION_KEY);
        setToken("");
        setSession(null);
        setCards([]);
        setError(reason instanceof Error ? reason.message : "Backend session verification failed");
      } finally {
        setChecking(false);
      }
    },
    [loadCards],
  );

  useEffect(() => {
    void fetch("/api/runtime", { cache: "no-store" })
      .then((response) => response.json())
      .then((value: RuntimeConfig) => setRuntime(value))
      .catch(() => setRuntime(null));
    const stored = sessionStorage.getItem(SESSION_KEY);
    if (stored) void connect(stored);
    else setChecking(false);
  }, [connect]);

  const handleLogin = (event: FormEvent) => {
    event.preventDefault();
    void connect(tokenInput);
  };

  const toggleFreeze = async (card: ReturnType<typeof normalizeCard>) => {
    if (!token || !card.cardId) return;
    const frozen = card.status === "frozen";
    setBusyCard(card.cardId);
    setError(null);
    try {
      const result = await backendRequest<WalletCard>(
        `v1/cards/${encodeURIComponent(card.cardId)}/${frozen ? "unfreeze" : "freeze"}`,
        token,
        { method: "POST", headers: { "Idempotency-Key": makeTraceId() } },
      );
      setLastTraceId(result.traceId);
      await loadCards(token);
    } catch (reason) {
      setCards([]);
      setError(reason instanceof Error ? reason.message : "Card state update failed");
    } finally {
      setBusyCard(null);
    }
  };

  const totalBalance = useMemo(() => {
    const known = cards.filter((card) => typeof card.balance === "number");
    if (!known.length) return null;
    return known.reduce((sum, card) => sum + Number(card.balance), 0);
  }, [cards]);

  if (!session) {
    return (
      <main className="auth-page">
        <section className="auth-brand" aria-label="FastLink Wallet production sign in">
          <div className="brand-mark">FL</div>
          <p className="eyebrow">FASTLINK WALLET</p>
          <h1>One wallet.<br />Global freedom.</h1>
          <p className="brand-copy">
            The formal production wallet connected to FastLink Railway Backend.
            No Demo, Mock, static balance, or Sandbox fallback.
          </p>
          <div className="runtime-pill">
            <span className="live-dot" />
            {runtime?.environment ?? "PRODUCTION"} · {runtime?.apiLabel ?? "Railway Backend"}
          </div>
          <p className="source-sha">Source {runtime?.sourceSha ?? "verifying…"}</p>
        </section>

        <section className="auth-panel">
          <form className="auth-card" onSubmit={handleLogin}>
            <p className="eyebrow accent">SECURE WALLET ACCESS</p>
            <h2>Connect your session</h2>
            <p className="muted">
              The session is verified by the production Backend before any wallet or card data is shown.
            </p>
            <label htmlFor="backend-session">Backend bearer session</label>
            <input
              id="backend-session"
              type="password"
              autoComplete="off"
              value={tokenInput}
              onChange={(event) => setTokenInput(event.target.value)}
              placeholder="Enter production session"
            />
            <button className="primary-button" disabled={checking || !tokenInput.trim()} type="submit">
              {checking ? "Verifying…" : "Verify and connect"}
            </button>
            {error && <p className="error-box">{error}</p>}
            <p className="privacy-note">Session remains in this browser tab only.</p>
          </form>
        </section>
      </main>
    );
  }

  return (
    <main className="wallet-page">
      <aside className="sidebar">
        <div>
          <div className="wallet-logo"><span>FL</span> FastLink</div>
          <p className="sidebar-env"><span className="live-dot" /> PRODUCTION</p>
        </div>
        <nav aria-label="Wallet navigation">
          {([
            ["home", "⌂", "Overview"],
            ["cards", "▣", "Cards"],
            ["activity", "↗", "Activity"],
            ["profile", "●", "Profile"],
          ] as const).map(([id, icon, label]) => (
            <button
              key={id}
              className={screen === id ? "nav-item active" : "nav-item"}
              onClick={() => setScreen(id)}
            >
              <span>{icon}</span>{label}
            </button>
          ))}
        </nav>
        <button className="sign-out" onClick={disconnect}>Sign out</button>
      </aside>

      <section className="wallet-content">
        <header className="topbar">
          <div>
            <p className="eyebrow accent">PRODUCTION WALLET</p>
            <h1>{screen === "home" ? "Overview" : screen[0].toUpperCase() + screen.slice(1)}</h1>
          </div>
          <div className="session-chip">
            <span className="live-dot" />
            Tenant {session.tenantId}
          </div>
        </header>

        {error && <div className="error-box wide">{error}</div>}

        {screen === "home" && (
          <>
            <section className="balance-card">
              <div>
                <p>Total card balance</p>
                <h2>
                  {totalBalance === null
                    ? "Unavailable"
                    : new Intl.NumberFormat("en-US", {
                        style: "currency",
                        currency: cards[0]?.currency === "—" ? "USD" : cards[0]?.currency,
                      }).format(totalBalance)}
                </h2>
                <span>{cards.length} live card{cards.length === 1 ? "" : "s"}</span>
              </div>
              <button className="ghost-button" onClick={() => void loadCards(token)} disabled={loadingCards}>
                {loadingCards ? "Refreshing…" : "Refresh from Backend"}
              </button>
            </section>

            <section className="summary-grid">
              <article>
                <span>Session</span>
                <strong>Verified</strong>
                <small>Actor {session.actorId}</small>
              </article>
              <article>
                <span>Environment</span>
                <strong>PRODUCTION</strong>
                <small>Mock fallback disabled</small>
              </article>
              <article>
                <span>Last trace</span>
                <strong className="trace">{lastTraceId ?? "Not available"}</strong>
                <small>{refreshedAt ? `Refreshed ${refreshedAt}` : "Waiting for Backend"}</small>
              </article>
            </section>
          </>
        )}

        {(screen === "home" || screen === "cards") && (
          <section className="cards-section">
            <div className="section-heading">
              <div><p className="eyebrow accent">LIVE BACKEND DATA</p><h2>Your cards</h2></div>
              <span>{loadingCards ? "Loading…" : `${cards.length} returned`}</span>
            </div>
            {!loadingCards && cards.length === 0 ? (
              <div className="empty-state">
                <div>◇</div>
                <h3>No card returned</h3>
                <p>The production Backend returned an empty card list. No static card is displayed.</p>
              </div>
            ) : (
              <div className="card-grid">
                {cards.map((card) => {
                  const frozen = card.status === "frozen";
                  const canToggle = frozen
                    ? card.capabilities?.unfreeze !== false
                    : card.capabilities?.freeze !== false;
                  return (
                    <article className="payment-card" key={card.cardId}>
                      <div className="card-top">
                        <span>FastLink</span>
                        <span className={frozen ? "status frozen" : "status"}>{card.status}</span>
                      </div>
                      <div className="card-number">•••• •••• •••• {card.last4}</div>
                      <div className="card-meta">
                        <div><span>TYPE</span><strong>{card.type || "Card"}</strong></div>
                        <div><span>EXPIRES</span><strong>{card.expiry}</strong></div>
                        <div><span>CURRENCY</span><strong>{card.currency}</strong></div>
                      </div>
                      <button
                        className={frozen ? "card-action unfreeze" : "card-action"}
                        disabled={!canToggle || busyCard === card.cardId}
                        onClick={() => void toggleFreeze(card)}
                      >
                        {busyCard === card.cardId ? "Updating…" : frozen ? "Unfreeze card" : "Freeze card"}
                      </button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {screen === "activity" && (
          <section className="empty-state standalone">
            <div>↗</div>
            <h3>Activity unavailable</h3>
            <p>No production transaction was requested from the Backend in this view. Static history is disabled.</p>
          </section>
        )}

        {screen === "profile" && (
          <section className="profile-card">
            <p className="eyebrow accent">BACKEND SESSION</p>
            <h2>Verified production identity</h2>
            <dl>
              <div><dt>Actor ID</dt><dd>{session.actorId}</dd></div>
              <div><dt>Customer ID</dt><dd>{session.customerId}</dd></div>
              <div><dt>Tenant ID</dt><dd>{session.tenantId}</dd></div>
              <div><dt>Environment</dt><dd>{session.environment}</dd></div>
              <div><dt>Last Trace ID</dt><dd>{lastTraceId ?? "Not available"}</dd></div>
            </dl>
          </section>
        )}
      </section>

      <nav className="mobile-nav" aria-label="Mobile wallet navigation">
        {(["home", "cards", "activity", "profile"] as Screen[]).map((id) => (
          <button key={id} className={screen === id ? "active" : ""} onClick={() => setScreen(id)}>
            {id}
          </button>
        ))}
      </nav>
    </main>
  );
}
