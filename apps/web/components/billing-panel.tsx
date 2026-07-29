

"use client";

import {
  Building2,
  Check,
  CircleDollarSign,
  Crown,
  LoaderCircle,
  Rocket,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import type { ApiClient } from "@/lib/api";
import type { BillingSummary, SubscriptionPlan } from "@/lib/types";

type BillingPanelProps = {
  api: ApiClient;
  open: boolean;
  onClose: () => void;
};

type PaidPlan = Exclude<SubscriptionPlan, "FREE">;

const priceIds: Record<PaidPlan, string | undefined> = {
  CREATOR: process.env.NEXT_PUBLIC_STRIPE_PRICE_CREATOR,
  PRO: process.env.NEXT_PUBLIC_STRIPE_PRICE_PRO,
  BUSINESS: process.env.NEXT_PUBLIC_STRIPE_PRICE_BUSINESS,
};

const plans = [
  {
    id: "CREATOR" as const,
    name: "Creator",
    defaultMinutes: 600,
    description: "Para quem publica conteúdo toda semana.",
    features: ["5–10 cortes por vídeo", "Ajuste e reexportação"],
    icon: Rocket,
    featured: false,
  },
  {
    id: "PRO" as const,
    name: "Pro",
    defaultMinutes: 1_800,
    description: "Para operações com volume e consistência.",
    features: ["5–10 cortes por vídeo", "Ajuste e reexportação"],
    icon: Crown,
    featured: true,
  },
  {
    id: "BUSINESS" as const,
    name: "Business",
    defaultMinutes: 6_000,
    description: "Para equipes e catálogos maiores.",
    features: ["5–10 cortes por vídeo", "Ajuste e reexportação"],
    icon: Building2,
    featured: false,
  },
] as const;

const statusLabels: Record<string, string> = {
  ACTIVE: "Ativa",
  TRIALING: "Período de teste",
  PAST_DUE: "Pagamento pendente",
  UNPAID: "Pagamento não concluído",
  PAUSED: "Pausada",
  CANCELED: "Cancelada",
  INCOMPLETE: "Checkout pendente",
  INCOMPLETE_EXPIRED: "Checkout expirado",
};

function formatMinutes(seconds: number) {
  return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(seconds / 60);
}

function formatDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric" }).format(date);
}

export function BillingPanel({ api, open, onClose }: BillingPanelProps) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [summary, setSummary] = useState<BillingSummary>();
  const [loading, setLoading] = useState(true);
  const [checkoutPlan, setCheckoutPlan] = useState<PaidPlan>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])") ?? [],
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
    api
      .getBillingSummary()
      .then((nextSummary) => {
        if (active) {
          setSummary(nextSummary);
          setError(undefined);
        }
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Não foi possível carregar sua assinatura.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, open]);

  const usage = useMemo(() => {
    const limitSeconds = summary?.usage?.includedSeconds ?? (summary?.subscription.monthlyMinuteLimit ?? 0) * 60;
    const usedSeconds = summary?.usage?.usedSeconds ?? 0;
    const reservedSeconds = summary?.usage?.reservedSeconds ?? 0;
    const committedSeconds = usedSeconds + reservedSeconds;
    return {
      limitSeconds,
      usedSeconds,
      reservedSeconds,
      availableSeconds: Math.max(0, limitSeconds - committedSeconds),
      percent: limitSeconds > 0 ? Math.min(100, Math.round((committedSeconds / limitSeconds) * 100)) : 0,
    };
  }, [summary]);

  if (!open) return null;

  const currentPlan = summary?.subscription.plan ?? "FREE";
  const currentStatus = summary?.subscription.status;
  const managedSubscription = Boolean(
    currentStatus && !["CANCELED", "INCOMPLETE_EXPIRED"].includes(currentStatus),
  );
  const periodEnd = formatDate(summary?.usage?.periodEnd ?? summary?.subscription.currentPeriodEnd);

  async function beginCheckout(plan: PaidPlan) {
    const priceId = priceIds[plan];
    if (!priceId) {
      setError(`O preço Stripe do plano ${plan} ainda não foi configurado.`);
      return;
    }
    setCheckoutPlan(plan);
    setError(undefined);
    try {
      const session = await api.createCheckout(priceId, window.location.origin);
      window.location.assign(session.url);
    } catch (checkoutError) {
      setError(checkoutError instanceof Error ? checkoutError.message : "Não foi possível abrir o checkout.");
      setCheckoutPlan(undefined);
    }
  }

  async function openBillingPortal() {
    setError(undefined);
    try {
      const session = await api.createBillingPortal(window.location.origin);
      window.location.assign(session.url);
    } catch (portalError) {
      setError(portalError instanceof Error ? portalError.message : "Não foi possível abrir o portal da assinatura.");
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
            <span className="eyebrow">Assinatura e uso</span>
            <h2 id="billing-title">Escolha o ritmo da sua produção</h2>
            <p id="billing-description">Os minutos contam apenas o conteúdo transcrito pelo pipeline.</p>
          </div>
          <button ref={closeButtonRef} className="billing-close" type="button" onClick={onClose} aria-label="Fechar planos">
            <X size={19} />
          </button>
        </header>

        {loading ? (
          <div className="billing-loading" role="status"><LoaderCircle className="spin" /> Carregando seu plano…</div>
        ) : summary ? (
          <section className="usage-card" aria-label="Uso do período atual">
            <div className="usage-card-topline">
              <div>
                <span>Plano atual</span>
                <strong>{currentPlan === "FREE" ? "Free" : plans.find((plan) => plan.id === currentPlan)?.name ?? currentPlan}</strong>
              </div>
              <span className="subscription-status">
                {currentStatus ? statusLabels[currentStatus] ?? currentStatus : "Gratuito"}
              </span>
            </div>
            <div className="usage-meter" aria-label={`${usage.percent}% dos minutos comprometidos`}>
              <span style={{ width: `${usage.percent}%` }} />
            </div>
            <div className="usage-numbers">
              <span><strong>{formatMinutes(usage.usedSeconds)}</strong> min usados</span>
              {usage.reservedSeconds > 0 ? <span><strong>{formatMinutes(usage.reservedSeconds)}</strong> min em processamento</span> : null}
              <span><strong>{formatMinutes(usage.availableSeconds)}</strong> min disponíveis</span>
              {periodEnd ? <span>Renova em {periodEnd}</span> : null}
            </div>
            {summary.subscription.cancelAtPeriodEnd ? (
              <p className="billing-note">Seu plano será encerrado ao fim do período atual.</p>
            ) : null}
            {managedSubscription ? (
              <button className="button button-secondary button-small" type="button" onClick={() => void openBillingPortal()}>
                <CircleDollarSign size={15} /> Gerenciar assinatura
              </button>
            ) : null}
          </section>
        ) : null}

        {error ? <div className="billing-error" role="alert"><X size={15} /> {error}</div> : null}

        <div className="plans-grid">
          {plans.map((plan) => {
            const Icon = plan.icon;
            const monthlyMinutes =
              summary?.plans.find((candidate) => candidate.plan === plan.id)?.monthlyMinuteLimit ??
              plan.defaultMinutes;
            const isCurrent = currentPlan === plan.id && currentStatus !== "CANCELED";
            const configured = Boolean(priceIds[plan.id]);
            const disabled = loading || Boolean(checkoutPlan) || isCurrent || managedSubscription || !configured;
            let buttonLabel = `Escolher ${plan.name}`;
            if (isCurrent) buttonLabel = "Plano atual";
            else if (managedSubscription) buttonLabel = "Assinatura ativa";
            else if (!configured) buttonLabel = "Configuração pendente";

            return (
              <article className={`billing-plan ${plan.featured ? "featured" : ""}`} key={plan.id}>
                {plan.featured ? <span className="plan-badge">Mais escolhido</span> : null}
                <span className="plan-icon"><Icon size={19} /></span>
                <div className="plan-title-row"><h3>{plan.name}</h3><strong>{new Intl.NumberFormat("pt-BR").format(monthlyMinutes)} min/mês</strong></div>
                <p>{plan.description}</p>
                <ul>
                  <li><Check size={14} /> {new Intl.NumberFormat("pt-BR").format(monthlyMinutes)} minutos incluídos</li>
                  {plan.features.map((feature) => <li key={feature}><Check size={14} /> {feature}</li>)}
                </ul>
                <button
                  className={`button button-full ${plan.featured ? "button-primary" : "button-secondary"}`}
                  type="button"
                  disabled={disabled}
                  onClick={() => void beginCheckout(plan.id)}
                >
                  {checkoutPlan === plan.id ? <LoaderCircle className="spin" size={16} /> : <CircleDollarSign size={16} />}
                  {checkoutPlan === plan.id ? "Abrindo checkout…" : buttonLabel}
                </button>
              </article>
            );
          })}
        </div>

        <p className="billing-footnote">
          Checkout seguro no Stripe. A cobrança e os valores finais aparecem antes da confirmação.
        </p>
      </section>
    </div>
  );
}
