"use client";

import {
  Check,
  CircleDollarSign,
  Coins,
  Crown,
  Gift,
  History,
  LoaderCircle,
  Rocket,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ApiClient } from "@/lib/api";
import type {
  BillingCycle,
  BillingPlan,
  BillingSummary,
  SubscriptionPlan,
} from "@/lib/types";

type BillingPanelProps = {
  api: ApiClient;
  open: boolean;
  onClose: () => void;
  authenticated: boolean;
  onRequireAuth: () => void;
  onSummaryChange?: (summary: BillingSummary) => void;
};

type PaidPlan = Exclude<SubscriptionPlan, "FREE">;

const planPresentation = {
  FREE: {
    name: "Grátis",
    description: "Para experimentar a criação de cortes.",
    icon: Gift,
    features: ["Concessão única no cadastro", "Sem renovação automática"],
  },
  STARTER: {
    name: "Iniciante",
    description: "Para quem publica conteúdo toda semana.",
    icon: Rocket,
    features: ["Créditos renovados todo mês", "Edição e nova renderização"],
  },
  PRO: {
    name: "Pró",
    description: "Para operações com maior volume.",
    icon: Crown,
    features: ["Créditos renovados todo mês", "Prioridade para grandes produções"],
  },
} as const;

const statusLabels: Record<string, string> = {
  ACTIVE: "Ativa",
  TRIALING: "Período de teste",
  PAST_DUE: "Pagamento pendente",
  UNPAID: "Pagamento não concluído",
  PAUSED: "Pausada",
  CANCELED: "Cancelada",
  EXPIRED: "Expirada",
  INCOMPLETE: "Checkout pendente",
  INCOMPLETE_EXPIRED: "Checkout expirado",
};

const number = new Intl.NumberFormat("pt-BR");
const money = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  minimumFractionDigits: 2,
});

function formatDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function BillingPanel({
  api,
  open,
  onClose,
  authenticated,
  onRequireAuth,
  onSummaryChange,
}: BillingPanelProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [summary, setSummary] = useState<BillingSummary>();
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>("MONTHLY");
  const [loading, setLoading] = useState(true);
  const [checkoutPlan, setCheckoutPlan] = useState<PaidPlan>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          "button:not(:disabled), a[href], input:not(:disabled), [tabindex]:not([tabindex='-1'])",
        ) ?? [],
      );
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocusRef.current?.focus();
    };
  }, [onClose, open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      if (!active) return;
      setLoading(true);
      const request = authenticated
        ? api.getBillingSummary().then((nextSummary) => ({ summary: nextSummary, plans: nextSummary.plans }))
        : api.getBillingPlans().then((result) => ({ summary: undefined, plans: result.plans }));
      request
        .then((result) => {
          if (!active) return;
          setSummary(result.summary);
          setPlans(result.plans);
          if (result.summary) {
            onSummaryChange?.(result.summary);
            setBillingCycle(result.summary.subscription.billingCycle ?? "MONTHLY");
          }
          setError(undefined);
        })
        .catch((loadError) => {
          if (active) {
            setError(loadError instanceof Error
              ? loadError.message
              : "Não foi possível carregar os planos.");
          }
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [api, authenticated, onSummaryChange, open]);

  if (!open) return null;

  const currentPlan = summary?.subscription.plan ?? "FREE";
  const currentStatus = summary?.subscription.status;
  const managedSubscription = Boolean(
    currentStatus && ["ACTIVE", "TRIALING", "PAST_DUE", "UNPAID", "PAUSED"].includes(currentStatus),
  );
  const resetDate = formatDate(summary?.subscription.nextCreditResetAt);

  async function beginCheckout(plan: PaidPlan) {
    if (!authenticated) {
      onClose();
      onRequireAuth();
      return;
    }
    if (managedSubscription) {
      await openBillingPortal();
      return;
    }
    setCheckoutPlan(plan);
    setError(undefined);
    try {
      const session = await api.createCheckout(plan, billingCycle, window.location.origin);
      window.location.assign(session.url);
    } catch (checkoutError) {
      setError(checkoutError instanceof Error
        ? checkoutError.message
        : "Não foi possível abrir o checkout.");
      setCheckoutPlan(undefined);
    }
  }

  async function openBillingPortal() {
    setError(undefined);
    try {
      const session = await api.createBillingPortal(window.location.origin);
      window.location.assign(session.url);
    } catch (portalError) {
      setError(portalError instanceof Error
        ? portalError.message
        : "Não foi possível abrir o portal da assinatura.");
    }
  }

  return (
    <div
      className="billing-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="billing-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="billing-title"
        aria-describedby="billing-description"
      >
        <header className="billing-heading">
          <div>
            <span className="eyebrow">Planos e créditos</span>
            <h2 id="billing-title">Escolha o ritmo da sua produção</h2>
            <p id="billing-description">1 crédito processa até 60 segundos do trecho selecionado.</p>
          </div>
          <button ref={closeButtonRef} className="billing-close" type="button" onClick={onClose} aria-label="Fechar planos">
            <X size={19} />
          </button>
        </header>

        {loading ? (
          <div className="billing-loading" role="status"><LoaderCircle className="spin" /> Carregando seu plano…</div>
        ) : summary ? (
          <section className="credit-balance-card" aria-label="Saldo de créditos">
            <div className="credit-balance-icon"><Coins size={24} /></div>
            <div>
              <span>Saldo disponível</span>
              <strong>{number.format(summary.wallet.balance)} créditos</strong>
              <small>
                Plano {planPresentation[currentPlan].name}
                {currentStatus ? ` · ${statusLabels[currentStatus] ?? currentStatus}` : ""}
                {resetDate ? ` · renova em ${resetDate}` : ""}
              </small>
            </div>
            {managedSubscription ? (
              <button className="button button-secondary button-small" type="button" onClick={() => void openBillingPortal()}>
                <CircleDollarSign size={15} /> Gerenciar
              </button>
            ) : null}
          </section>
        ) : null}

        {summary?.subscription.cancelAtPeriodEnd ? (
          <p className="billing-note">O plano continua ativo até o fim do período já pago.</p>
        ) : null}
        {error ? <div className="billing-error" role="alert"><X size={15} /> {error}</div> : null}

        <div className="billing-cycle-toggle" aria-label="Período de cobrança">
          <button type="button" className={billingCycle === "MONTHLY" ? "active" : ""} onClick={() => setBillingCycle("MONTHLY")}>Mensal</button>
          <button type="button" className={billingCycle === "ANNUAL" ? "active" : ""} onClick={() => setBillingCycle("ANNUAL")}>Anual <span>economize 20%</span></button>
        </div>

        <div className="plans-grid plans-grid-credits">
          {plans.map((plan) => {
            const presentation = planPresentation[plan.plan];
            const Icon = presentation.icon;
            const isFree = plan.plan === "FREE";
            const isCurrent = authenticated && currentPlan === plan.plan && currentStatus !== "CANCELED" && currentStatus !== "EXPIRED";
            const annual = billingCycle === "ANNUAL" && plan.annualPrice !== null;
            const displayedPrice = annual ? plan.annualPrice : plan.monthlyPrice;
            const equivalentMonthly = annual && plan.annualPrice !== null ? plan.annualPrice / 12 : null;
            const paidPlan = plan.plan as PaidPlan;
            const disabled = loading || Boolean(checkoutPlan) || isFree || (authenticated && isCurrent);
            const buttonLabel = isFree
              ? (isCurrent ? "Plano atual" : "Incluído no cadastro")
              : isCurrent
                ? "Plano atual"
                : managedSubscription
                  ? "Alterar no portal"
                  : authenticated
                    ? `Escolher ${presentation.name}`
                    : "Entrar para assinar";

            return (
              <article className={`billing-plan ${plan.plan === "PRO" ? "featured" : ""}`} key={plan.plan}>
                {plan.plan === "PRO" ? <span className="plan-badge">Mais escolhido</span> : null}
                <span className="plan-icon"><Icon size={19} /></span>
                <div className="plan-title-row"><h3>{presentation.name}</h3><strong>{number.format(plan.monthlyCredits)} {isFree ? "créditos iniciais" : "créditos/mês"}</strong></div>
                <p>{presentation.description}</p>
                <div className="billing-price">
                  <strong>{isFree ? "Grátis" : money.format(displayedPrice ?? 0)}</strong>
                  {!isFree ? <span>/{annual ? "ano" : "mês"}</span> : null}
                  {equivalentMonthly !== null ? <small>equivale a {money.format(equivalentMonthly)}/mês</small> : null}
                </div>
                <ul>
                  <li><Check size={14} /> {number.format(plan.monthlyCredits)} créditos disponíveis</li>
                  {presentation.features.map((feature) => <li key={feature}><Check size={14} /> {feature}</li>)}
                </ul>
                <button
                  className={`button button-full ${isFree ? "button-secondary" : isCurrent ? "button-current-plan" : "button-primary"}`}
                  type="button"
                  disabled={disabled}
                  onClick={() => !isFree && void beginCheckout(paidPlan)}
                >
                  {checkoutPlan === plan.plan ? <LoaderCircle className="spin" size={16} /> : <CircleDollarSign size={16} />}
                  {checkoutPlan === plan.plan ? "Abrindo checkout…" : buttonLabel}
                </button>
              </article>
            );
          })}
        </div>

        {summary && summary.transactions.length > 0 ? (
          <section className="credit-history" aria-labelledby="credit-history-title">
            <h3 id="credit-history-title"><History size={17} /> Histórico de créditos</h3>
            <div className="credit-history-list">
              {summary.transactions.map((transaction) => (
                <div className="credit-history-row" key={transaction.id}>
                  <span><strong>{transaction.description}</strong><small>{formatDate(transaction.createdAt)}</small></span>
                  <span className={transaction.amount >= 0 ? "credit-positive" : "credit-negative"}>
                    {transaction.amount >= 0 ? "+" : ""}{number.format(transaction.amount)}
                    <small>saldo {number.format(transaction.balanceAfter)}</small>
                  </span>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        <p className="billing-footnote">Checkout seguro no Stripe. Créditos não utilizados não acumulam no próximo ciclo.</p>
      </section>
    </div>
  );
}
