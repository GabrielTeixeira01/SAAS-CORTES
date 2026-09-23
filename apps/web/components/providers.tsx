"use client";

import {
  Camera,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  LoaderCircle,
  LogOut,
  MailCheck,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";

type User = {
  id: string;
  email: string;
  name: string | null;
  username: string | null;
  avatarUrl: string | null;
  authProvider: "LOCAL" | "GOOGLE" | "CLERK" | "NEXTAUTH";
  emailVerifiedAt: string | null;
};
type Session = {
  user: User;
  verificationRequired?: boolean;
  developmentVerificationUrl?: string;
  createdAccount?: boolean;
};
type DialogMode =
  "login" | "register" | "email-code" | "forgot" | "reset" | "change";
type AuthAnimation = {
  type: "login" | "logout" | "register" | "google";
  title: string;
  subtitle: string;
  user?: User;
};
type Auth = {
  getToken: () => Promise<string | null>;
  devUserId?: string;
  ready: boolean;
  clerkEnabled: boolean;
  authenticated: boolean;
  openSignIn: () => void;
  updateAvatar: (avatarDataUrl: string) => Promise<void>;
  signOut: () => void;
  user?: User;
};
type AuthField =
  | "username"
  | "email"
  | "code"
  | "currentPassword"
  | "password"
  | "confirmation";
type AuthPayload = Record<string, unknown> & {
  error?: { code?: string; message?: string; details?: unknown };
};

const apiUrl = "/api";
// Google's registered callback remains on the API host, where the OAuth
// state cookie was created. The resulting session is exchanged on this host.
const googleLoginUrl = `${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3333").replace(/\/$/, "")}/v1/auth/google`;
function safeLegalUrl(value: string | undefined, fallback: string): string {
  const candidate = value?.trim();
  if (!candidate) return fallback;
  if (candidate.startsWith("/") && !candidate.startsWith("//"))
    return candidate;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : fallback;
  } catch {
    return fallback;
  }
}
const termsUrl = safeLegalUrl(process.env.NEXT_PUBLIC_TERMS_URL, "/termos");
const privacyUrl = safeLegalUrl(
  process.env.NEXT_PUBLIC_PRIVACY_URL,
  "/privacidade",
);
const AuthContext = createContext<Auth>({
  getToken: async () => null,
  ready: false,
  clerkEnabled: true,
  authenticated: false,
  openSignIn: () => undefined,
  updateAvatar: async () => undefined,
  signOut: () => undefined,
});

class AuthRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly field?: AuthField,
  ) {
    super(message);
    this.name = "AuthRequestError";
  }
}

function authFieldFromDetails(details: unknown): AuthField | undefined {
  if (!details || typeof details !== "object" || !("field" in details))
    return undefined;
  const field = (details as { field?: unknown }).field;
  if (field === "newPassword") return "password";
  return field === "username" ||
    field === "email" ||
    field === "code" ||
    field === "currentPassword" ||
    field === "password" ||
    field === "confirmation"
    ? field
    : undefined;
}

function passwordRequirements(value: string) {
  return {
    length: value.length >= 8 && value.length <= 128,
    uppercase: /\p{Lu}/u.test(value),
    special: /[^\p{L}\p{N}\s]/u.test(value),
  };
}

function googleAuthenticationOnly() {
  return false;
}

async function prepareAvatar(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new AuthRequestError("Escolha uma imagem JPG, PNG ou WebP.");
  }
  if (file.size > 5 * 1024 * 1024) {
    throw new AuthRequestError("A imagem original deve ter no máximo 5 MB.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const size = 256;
    const sourceSize = Math.min(bitmap.width, bitmap.height);
    const sourceX = (bitmap.width - sourceSize) / 2;
    const sourceY = (bitmap.height - sourceSize) / 2;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context)
      throw new AuthRequestError("Não foi possível preparar a imagem.");
    context.drawImage(
      bitmap,
      sourceX,
      sourceY,
      sourceSize,
      sourceSize,
      0,
      0,
      size,
      size,
    );
    return canvas.toDataURL("image/jpeg", 0.84);
  } finally {
    bitmap.close();
  }
}
async function authRequest(path: string, body?: unknown) {
  const response = await fetch(`${apiUrl}/v1/auth/${path}`, {
    method: "POST",
    credentials: "include",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  let payload: AuthPayload = {};
  try {
    payload = (await response.json()) as AuthPayload;
  } catch {
    /* A resposta pode não ter corpo. */
  }
  if (!response.ok) {
    throw new AuthRequestError(
      payload.error?.message ?? "Não foi possível concluir a solicitação.",
      payload.error?.code,
      authFieldFromDetails(payload.error?.details),
    );
  }
  return payload;
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  disabled,
  minLength,
  maxLength,
  error,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  autoComplete: "current-password" | "new-password";
  disabled: boolean;
  minLength?: number;
  maxLength?: number;
  error?: string;
  describedBy?: string;
}) {
  const [visible, setVisible] = useState(false);
  const errorId = `${id}-error`;
  const descriptionIds =
    [describedBy, error ? errorId : undefined].filter(Boolean).join(" ") ||
    undefined;
  const visibilityLabel = visible
    ? `Ocultar ${label.toLocaleLowerCase("pt-BR")}`
    : `Mostrar ${label.toLocaleLowerCase("pt-BR")}`;

  return (
    <div className="auth-field">
      <label htmlFor={id}>{label}</label>
      <div className="auth-password-field">
        <input
          id={id}
          name={id}
          required
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          type={visible ? "text" : "password"}
          minLength={minLength}
          maxLength={maxLength}
          autoComplete={autoComplete}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={descriptionIds}
        />
        <button
          className="auth-password-toggle"
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={visibilityLabel}
          aria-pressed={visible}
          aria-controls={id}
          title={visibilityLabel}
        >
          {visible ? (
            <EyeOff size={18} aria-hidden="true" />
          ) : (
            <Eye size={18} aria-hidden="true" />
          )}
        </button>
      </div>
      {error ? (
        <span id={errorId} className="auth-field-error" role="alert">
          {error}
        </span>
      ) : null}
    </div>
  );
}

function AuthTransitionOverlay({ animation }: { animation: AuthAnimation }) {
  const isLogout = animation.type === "logout";
  const userInitials = (
    animation.user?.name ??
    animation.user?.username ??
    animation.user?.email ??
    "CF"
  )
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <div
      className="auth-transition-overlay"
      role="dialog"
      aria-modal="true"
      aria-live="polite"
    >
      <div className={`auth-transition-card is-${animation.type}`}>
        <div className="auth-transition-brand">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/clipforge-symbol.png" alt="" />
          <span>ClipForge AI</span>
        </div>

        <div className="auth-transition-icon-wrap">
          <div className="auth-transition-ring" />
          <div className="auth-transition-icon-circle">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              className="auth-transition-main-logo"
              src="/clipforge-symbol.png"
              alt=""
            />
          </div>
          <span className="auth-transition-status-icon">
            {isLogout ? (
              <LogOut size={14} />
            ) : animation.type === "register" ? (
              <Sparkles size={14} />
            ) : (
              <CheckCircle2 size={14} />
            )}
          </span>
        </div>

        {animation.user ? (
          <div className="auth-transition-user">
            {animation.user.avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={animation.user.avatarUrl}
                alt=""
                className="auth-transition-user-avatar"
                referrerPolicy="no-referrer"
              />
            ) : (
              <span className="auth-transition-user-initials">
                {userInitials}
              </span>
            )}
            <span>
              {animation.user.name ||
                animation.user.username ||
                animation.user.email}
            </span>
          </div>
        ) : null}

        <h3 className="auth-transition-title">{animation.title}</h3>
        <p className="auth-transition-subtitle">{animation.subtitle}</p>

        <div className="auth-transition-progress-track">
          <div className="auth-transition-progress-fill" />
        </div>

        <div className="auth-transition-badge">
          <ShieldCheck size={14} />
          <span>Sessão segura e criptografada</span>
        </div>
      </div>
    </div>
  );
}

function AuthDialog({
  close,
  save,
  initialMode,
  resetToken,
  onPasswordChanged,
}: {
  close: () => void;
  save: (session: Session, type?: "login" | "register") => void;
  initialMode: DialogMode;
  resetToken?: string;
  onPasswordChanged: () => void;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<DialogMode>(initialMode);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [emailCodeSent, setEmailCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<
    Partial<Record<AuthField, string>>
  >({});
  const [notice, setNotice] = useState("");
  const [developmentResetUrl, setDevelopmentResetUrl] = useState<string>();

  const isNewPasswordMode =
    mode === "register" || mode === "reset" || mode === "change";
  const passwordStatus = passwordRequirements(password);
  const clearFieldError = (field: AuthField) => {
    setFieldErrors((current) =>
      current[field] ? { ...current, [field]: undefined } : current,
    );
  };
  const selectMode = (nextMode: DialogMode) => {
    setMode(nextMode);
    setError("");
    setFieldErrors({});
    setNotice("");
    setDevelopmentResetUrl(undefined);
    setPassword("");
    setCurrentPassword("");
    setConfirmation("");
    setEmailCode("");
    setEmailCodeSent(false);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setFieldErrors({});
    setNotice("");
    const normalizedEmail = email.trim().toLowerCase();
    const normalizedUsername = username.trim();

    if (
      isNewPasswordMode &&
      (!passwordStatus.length ||
        !passwordStatus.uppercase ||
        !passwordStatus.special)
    ) {
      setFieldErrors({
        password:
          "Use de 8 a 128 caracteres, incluindo uma letra maiúscula e um caractere especial.",
      });
      return;
    }
    if (isNewPasswordMode && password !== confirmation) {
      setFieldErrors({ confirmation: "As duas senhas precisam ser iguais." });
      return;
    }

    setBusy(true);
    try {
      if (mode === "login" || mode === "email-code") {
        if (!emailCodeSent) {
          const payload = (await authRequest("email-code/request", {
            email: normalizedEmail,
          })) as {
            message?: string;
            accountExists?: boolean;
          };
          setEmailCodeSent(true);
          setNotice(
            payload.message ??
              "Enviamos um c\u00f3digo de 6 d\u00edgitos para seu e-mail.",
          );
          return;
        }
        const payload = (await authRequest("email-code/verify", {
          email: normalizedEmail,
          code: emailCode,
        })) as unknown as Session;
        if (!payload.user)
          throw new Error("Não foi possível autenticar sua conta.");
        close();
        save(payload, payload.createdAccount ? "register" : "login");
        return;
      }
      if (mode === "register") {
        const payload = (await authRequest(mode, {
          username: normalizedUsername,
          email: normalizedEmail,
          password,
        })) as unknown as Session;
        if (!payload.user)
          throw new Error("Não foi possível autenticar sua conta.");
        close();
        save(payload, mode);
        return;
      }
      if (mode === "forgot") {
        const payload = (await authRequest("forgot-password", {
          email: normalizedEmail,
        })) as { message?: string; developmentResetUrl?: string };
        setNotice(
          payload.message ??
            "Se a conta existir, enviaremos as instruções por e-mail.",
        );
        setDevelopmentResetUrl(payload.developmentResetUrl);
        return;
      }
      if (mode === "reset") {
        await authRequest("reset-password", { token: resetToken, password });
        selectMode("login");
        setNotice("Senha alterada. Agora você já pode entrar.");
        return;
      }
      await authRequest("change-password", {
        currentPassword,
        newPassword: password,
      });
      onPasswordChanged();
      selectMode("login");
      setNotice("Senha alterada. Entre novamente com a nova senha.");
    } catch (cause) {
      if (
        cause instanceof AuthRequestError &&
        cause.code === "CONFLICT" &&
        cause.field
      ) {
        setFieldErrors({ [cause.field]: cause.message });
      } else {
        setError(
          cause instanceof Error
            ? cause.message
            : "Não foi possível concluir a solicitação.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const title =
    mode === "login"
      ? "Entre na sua conta"
      : mode === "register"
        ? "Termine seu cadastro para receber seus clipes grátis"
        : mode === "email-code"
          ? "Entre com um código"
          : mode === "forgot"
            ? "Recupere sua senha"
            : mode === "reset"
              ? "Crie uma nova senha"
              : "Altere sua senha";
  const description =
    mode === "forgot"
      ? "Informe seu e-mail para receber o link de redefini\u00e7\u00e3o."
      : mode === "login" || mode === "email-code"
        ? emailCodeSent
          ? `Digite o c\u00f3digo enviado para ${email.trim().toLowerCase()}.`
          : "Digite seu e-mail para receber um c\u00f3digo de acesso."
        : mode === "reset"
          ? "Escolha uma senha segura e confirme-a abaixo."
          : mode === "change"
            ? "Confirme sua senha atual antes de criar uma nova."
            : "Plano gr\u00e1tis dispon\u00edvel. N\u00e3o \u00e9 necess\u00e1rio cart\u00e3o de cr\u00e9dito.";

  if (googleAuthenticationOnly()) {
    return (
      <div
        className="auth-gate-backdrop"
        role="presentation"
        onMouseDown={close}
      >
        <section
          className="auth-gate-dialog auth-google-only-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-title"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <button
            className="auth-gate-close"
            type="button"
            onClick={close}
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
          <div className="auth-gate-heading">
            <h2 id="auth-title">
              Termine seu cadastro para receber seus clipes grátis
            </h2>
            <p>Plano grátis disponível. Não é necessário cartão de crédito.</p>
          </div>
          <div className="auth-gate-preview">
            <button
              className="auth-google-continue"
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                router.push(googleLoginUrl);
              }}
            >
              <svg
                className="auth-google-logo"
                viewBox="0 0 18 18"
                aria-hidden="true"
              >
                <path
                  fill="#4285f4"
                  d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.482h4.844a4.14 4.14 0 0 1-1.796 2.714v2.258h2.909c1.702-1.567 2.683-3.874 2.683-6.613Z"
                />
                <path
                  fill="#34a853"
                  d="M9 18c2.43 0 4.468-.806 5.957-2.182l-2.909-2.258c-.806.54-1.835.86-3.048.86-2.344 0-4.328-1.585-5.037-3.714H.956v2.333A9 9 0 0 0 9 18Z"
                />
                <path
                  fill="#fbbc05"
                  d="M3.963 10.706A5.42 5.42 0 0 1 3.682 9c0-.592.102-1.168.281-1.706V4.961H.956A9 9 0 0 0 0 9c0 1.452.347 2.827.956 4.039l3.007-2.333Z"
                />
                <path
                  fill="#ea4335"
                  d="M9 3.58c1.322 0 2.508.454 3.442 1.346l2.582-2.582C13.463.892 11.426 0 9 0A9 9 0 0 0 .956 4.961l3.007 2.333C4.672 5.165 6.656 3.58 9 3.58Z"
                />
              </svg>
              Continuar com Google
            </button>
          </div>
          <p className="auth-gate-legal">
            Ao continuar, você concorda com os{" "}
            <a href={termsUrl} rel="noopener noreferrer">
              Termos de uso
            </a>{" "}
            e a{" "}
            <a href={privacyUrl} rel="noopener noreferrer">
              Política de privacidade
            </a>{" "}
            do ClipForge.
          </p>
        </section>
      </div>
    );
  }

  return (
    <div className="auth-gate-backdrop" role="presentation" onMouseDown={close}>
      <section
        className="auth-gate-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          className="auth-gate-close"
          type="button"
          onClick={close}
          aria-label="Fechar"
        >
          <X size={18} />
        </button>
        <div className="auth-gate-heading">
          <h2 id="auth-title">{title}</h2>
          <p>{description}</p>
        </div>
        <form className="auth-gate-preview" onSubmit={submit}>
          {mode === "login" || mode === "register" ? (
            <>
              <button
                className="auth-google-continue"
                type="button"
                disabled={busy}
                onClick={() => router.push(googleLoginUrl)}
              >
                <svg
                  className="auth-google-logo"
                  viewBox="0 0 18 18"
                  aria-hidden="true"
                >
                  <path
                    fill="#4285f4"
                    d="M17.64 9.205c0-.638-.057-1.252-.164-1.841H9v3.482h4.844a4.14 4.14 0 0 1-1.796 2.714v2.258h2.909c1.702-1.567 2.683-3.874 2.683-6.613Z"
                  />
                  <path
                    fill="#34a853"
                    d="M9 18c2.43 0 4.468-.806 5.957-2.182l-2.909-2.258c-.806.54-1.835.86-3.048.86-2.344 0-4.328-1.585-5.037-3.714H.956v2.333A9 9 0 0 0 9 18Z"
                  />
                  <path
                    fill="#fbbc05"
                    d="M3.963 10.706A5.42 5.42 0 0 1 3.682 9c0-.592.102-1.168.281-1.706V4.961H.956A9 9 0 0 0 0 9c0 1.452.347 2.827.956 4.039l3.007-2.333Z"
                  />
                  <path
                    fill="#ea4335"
                    d="M9 3.58c1.322 0 2.508.454 3.442 1.346l2.582-2.582C13.463.892 11.426 0 9 0A9 9 0 0 0 .956 4.961l3.007 2.333C4.672 5.165 6.656 3.58 9 3.58Z"
                  />
                </svg>
                Continuar com Google
              </button>
              <div className="auth-gate-divider">
                <span />
                <b>ou continue com e-mail</b>
                <span />
              </div>
            </>
          ) : null}
          {mode === "register" ? (
            <div className="auth-field">
              <label htmlFor="auth-username">Nome de usuário</label>
              <input
                id="auth-username"
                name="username"
                required
                value={username}
                onChange={(event) => {
                  setUsername(event.target.value);
                  clearFieldError("username");
                }}
                placeholder="Escolha um nome de usuário"
                minLength={3}
                maxLength={40}
                pattern="[A-Za-zÀ-ÿ0-9._-]+"
                title="Use letras, números, ponto, hífen ou sublinhado."
                autoComplete="username"
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.username)}
                aria-describedby={
                  fieldErrors.username ? "auth-username-error" : undefined
                }
              />
              {fieldErrors.username ? (
                <span
                  id="auth-username-error"
                  className="auth-field-error"
                  role="alert"
                >
                  {fieldErrors.username}
                </span>
              ) : null}
            </div>
          ) : null}
          {mode === "login" ||
          mode === "register" ||
          mode === "email-code" ||
          mode === "forgot" ? (
            <div className="auth-field">
              <label htmlFor="auth-email">
                E-mail <span className="auth-required-copy">(obrigatório)</span>
              </label>
              <input
                id="auth-email"
                name="email"
                required
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  clearFieldError("email");
                }}
                onBlur={() =>
                  setEmail((current) => current.trim().toLowerCase())
                }
                placeholder="voce@exemplo.com"
                type="email"
                maxLength={320}
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                disabled={
                  busy ||
                  ((mode === "login" || mode === "email-code") && emailCodeSent)
                }
                aria-invalid={Boolean(fieldErrors.email)}
                aria-describedby={
                  fieldErrors.email ? "auth-email-error" : undefined
                }
              />
              {fieldErrors.email ? (
                <span
                  id="auth-email-error"
                  className="auth-field-error"
                  role="alert"
                >
                  {fieldErrors.email}
                </span>
              ) : null}
            </div>
          ) : null}
          {(mode === "login" || mode === "email-code") && emailCodeSent ? (
            <div className="auth-field auth-code-field">
              <label htmlFor="auth-email-code">Código de acesso</label>
              <input
                id="auth-email-code"
                name="code"
                required
                value={emailCode}
                onChange={(event) => {
                  setEmailCode(
                    event.target.value.replace(/\D/g, "").slice(0, 6),
                  );
                  clearFieldError("code");
                }}
                placeholder="000000"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                disabled={busy}
                aria-invalid={Boolean(fieldErrors.code)}
                aria-describedby={
                  fieldErrors.code ? "auth-code-error" : undefined
                }
              />
              {fieldErrors.code ? (
                <span
                  id="auth-code-error"
                  className="auth-field-error"
                  role="alert"
                >
                  {fieldErrors.code}
                </span>
              ) : null}
            </div>
          ) : null}
          {mode === "change" ? (
            <PasswordField
              key="current-password"
              id="auth-current-password"
              label="Senha atual"
              value={currentPassword}
              onChange={(value) => {
                setCurrentPassword(value);
                clearFieldError("currentPassword");
              }}
              placeholder="Digite sua senha atual"
              autoComplete="current-password"
              disabled={busy}
              error={fieldErrors.currentPassword}
            />
          ) : null}
          {mode !== "forgot" && mode !== "email-code" && mode !== "login" ? (
            <PasswordField
              key={mode}
              id="auth-password"
              label={mode === "register" ? "Senha" : "Nova senha"}
              value={password}
              onChange={(value) => {
                setPassword(value);
                clearFieldError("password");
              }}
              placeholder="Crie uma senha segura"
              autoComplete="new-password"
              disabled={busy}
              minLength={isNewPasswordMode ? 8 : undefined}
              maxLength={isNewPasswordMode ? 128 : undefined}
              error={fieldErrors.password}
              describedBy={
                isNewPasswordMode ? "auth-password-requirements" : undefined
              }
            />
          ) : null}
          {isNewPasswordMode ? (
            <ul
              id="auth-password-requirements"
              className="auth-password-requirements"
              aria-label="Requisitos da senha"
            >
              <li className={passwordStatus.length ? "is-met" : undefined}>
                <CheckCircle2 size={14} aria-hidden="true" />
                De 8 a 128 caracteres
              </li>
              <li className={passwordStatus.uppercase ? "is-met" : undefined}>
                <CheckCircle2 size={14} aria-hidden="true" />
                Uma letra maiúscula
              </li>
              <li className={passwordStatus.special ? "is-met" : undefined}>
                <CheckCircle2 size={14} aria-hidden="true" />
                Um caractere especial que não seja espaço
              </li>
            </ul>
          ) : null}
          {isNewPasswordMode ? (
            <PasswordField
              key={"confirmation-" + mode}
              id="auth-password-confirmation"
              label={
                mode === "register"
                  ? "Confirme a senha"
                  : "Confirme a nova senha"
              }
              value={confirmation}
              onChange={(value) => {
                setConfirmation(value);
                clearFieldError("confirmation");
              }}
              placeholder="Digite a senha novamente"
              autoComplete="new-password"
              disabled={busy}
              minLength={8}
              maxLength={128}
              error={fieldErrors.confirmation}
            />
          ) : null}

          {error ? (
            <p className="auth-gate-error" role="alert" aria-live="assertive">
              {error}
            </p>
          ) : null}
          {notice ? (
            <p className="auth-gate-success" role="status">
              {notice}
            </p>
          ) : null}
          {developmentResetUrl ? (
            <a
              className="auth-reset-development-link"
              href={developmentResetUrl}
            >
              Abrir link de redefinição (desenvolvimento)
            </a>
          ) : null}
          <button
            className="auth-gate-email-preview"
            disabled={busy}
            type="submit"
          >
            {busy ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "8px",
                }}
              >
                <LoaderCircle className="spin" size={16} />
                {mode === "login" || mode === "email-code"
                  ? emailCodeSent
                    ? "Validando c\u00f3digo..."
                    : "Enviando c\u00f3digo..."
                  : mode === "register"
                    ? "Criando conta..."
                    : "Processando..."}
              </span>
            ) : mode === "login" || mode === "email-code" ? (
              emailCodeSent ? (
                "Entrar com o c\u00f3digo"
              ) : (
                "Continuar com e-mail"
              )
            ) : mode === "register" ? (
              "Criar conta"
            ) : mode === "forgot" ? (
              "Enviar instru\u00e7\u00f5es"
            ) : (
              "Salvar nova senha"
            )}
          </button>
        </form>
        {mode === "login" ? (
          <p className="auth-gate-switch">
            Ainda não tem conta?{" "}
            <button
              type="button"
              onClick={() => router.push(googleLoginUrl)}
            >
              Cadastre-se grátis
            </button>
          </p>
        ) : mode === "register" ||
          mode === "email-code" ||
          mode === "forgot" ? (
          <p className="auth-gate-switch">
            <button type="button" onClick={() => selectMode("login")}>
              Voltar para o login
            </button>
          </p>
        ) : null}
        <p className="auth-gate-legal">
          Ao continuar, você concorda com os{" "}
          <a href={termsUrl} rel="noopener noreferrer">
            Termos de uso
          </a>{" "}
          e a{" "}
          <a href={privacyUrl} rel="noopener noreferrer">
            Política de privacidade
          </a>{" "}
          do ClipForge.
        </p>
      </section>
    </div>
  );
}

type SignupWelcome = { email: string; verificationRequired: boolean };

function SignupWelcomeDialog({
  welcome,
  close,
}: {
  welcome: SignupWelcome;
  close: () => void;
}) {
  return (
    <div
      className="signup-welcome-backdrop"
      role="presentation"
      onMouseDown={close}
    >
      <section
        className="signup-welcome-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="signup-welcome-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          className="signup-welcome-close"
          type="button"
          onClick={close}
          aria-label="Fechar"
        >
          <X size={18} />
        </button>
        <h2 id="signup-welcome-title">Seus créditos grátis estão prontos!</h2>
        <p className="signup-welcome-description">
          Você recebeu créditos para experimentar o ClipForge e transformar seus
          vídeos em cortes prontos para publicar.
        </p>
        {welcome.verificationRequired ? (
          <p className="signup-welcome-verification">
            Confirme o link enviado para <strong>{welcome.email}</strong> antes
            do primeiro processamento.
          </p>
        ) : null}
        <ul className="signup-welcome-benefits">
          <li>
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>
              <strong>54 créditos gratuitos</strong>, concedidos uma única vez
            </span>
          </li>
          <li>
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>
              <strong>1 crédito</strong> processa até 60 segundos selecionados
            </span>
          </li>
          <li>
            <CheckCircle2 size={16} aria-hidden="true" />
            <span>Não é necessário cartão e não há renovação automática</span>
          </li>
        </ul>
        <button
          className="signup-welcome-primary"
          type="button"
          onClick={close}
        >
          {welcome.verificationRequired
            ? "Entendi, vou confirmar meu e-mail"
            : "Começar a criar"}
        </button>
      </section>
    </div>
  );
}
export function Providers({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User>();
  const [ready, setReady] = useState(false);
  const [dialog, setDialog] = useState<{
    mode: DialogMode;
    resetToken?: string;
  }>();
  const [authAnimation, setAuthAnimation] = useState<AuthAnimation | null>(
    null,
  );
  const [signupWelcome, setSignupWelcome] = useState<SignupWelcome>();
  const initialSessionStarted = useRef(false);
  const authRecoveryStarted = useRef(false);

  useEffect(() => {
    const recoverExpiredSession = () => {
      if (authRecoveryStarted.current) return;
      authRecoveryStarted.current = true;
      setUser(undefined);
      setSignupWelcome(undefined);
      setDialog({ mode: "login" });

      // Clear a cookie issued for the previous Railway domain. The endpoint
      // is intentionally unauthenticated so this also works for a missing or
      // already-expired session.
      void fetch(`${apiUrl}/v1/auth/logout`, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      })
        .catch(() => undefined)
        .finally(() => {
          authRecoveryStarted.current = false;
        });
    };

    window.addEventListener("clipforge:auth-expired", recoverExpiredSession);
    return () =>
      window.removeEventListener("clipforge:auth-expired", recoverExpiredSession);
  }, []);

  const save = useCallback(
    (session: Session, type: "login" | "register" | "google" = "login") => {
      setAuthAnimation({
        type,
        title:
          type === "register"
            ? "Conta criada com sucesso!"
            : type === "google"
              ? "Conectado via Google!"
              : "Entrando na sua conta...",
        subtitle:
          type === "register"
            ? session.user.emailVerifiedAt
              ? `Bem-vindo(a), ${session.user.name || session.user.username || "Criador"}! Configurando seu estúdio...`
              : "Enviamos um link para seu e-mail. Confirme-o para liberar uploads e processamentos."
            : `Bem-vindo(a) de volta! Carregando seus projetos e preferências...`,
        user: session.user,
      });

      window.setTimeout(() => {
        setUser(session.user);

        window.setTimeout(() => {
          setAuthAnimation(null);
          if (type === "register") {
            setSignupWelcome({
              email: session.user.email,
              verificationRequired: Boolean(session.verificationRequired),
            });
          }
        }, 350);
      }, 950);
    },
    [],
  );

  const signOut = useCallback(() => {
    const startedAt = Date.now();
    setAuthAnimation({
      type: "logout",
      title: "Desconectando...",
      subtitle: "Encerrando sua sessão com segurança.",
      user,
    });

    void authRequest("logout")
      .then(() => {
        window.setTimeout(
          () => {
            setUser(undefined);
            window.setTimeout(() => setAuthAnimation(null), 350);
          },
          Math.max(0, 950 - (Date.now() - startedAt)),
        );
      })
      .catch(() => {
        setAuthAnimation({
          type: "logout",
          title: "Não foi possível sair",
          subtitle: "Verifique sua conexão e tente novamente.",
          user,
        });
        window.setTimeout(() => setAuthAnimation(null), 1_800);
      });
  }, [user]);

  const updateAvatar = useCallback(async (avatarDataUrl: string) => {
    const payload = await authRequest("avatar", { avatarDataUrl });
    const updatedUser = payload.user as User | undefined;
    if (!updatedUser)
      throw new AuthRequestError("A API não retornou o perfil atualizado.");
    setUser(updatedUser);
  }, []);

  useEffect(() => {
    if (initialSessionStarted.current) return;
    initialSessionStarted.current = true;
    // Remove credentials left by the previous localStorage-based session flow.
    try {
      window.localStorage.removeItem("clipforge.session-token.v1");
      window.localStorage.removeItem("clipforge.session-user.v1");
    } catch {
      // Storage can be disabled by the browser; cookie sessions still work.
    }

    const url = new URL(window.location.href);
    const fragmentParams = new URLSearchParams(url.hash.slice(1));
    const googleCallback =
      fragmentParams.get("auth") === "google" ||
      url.searchParams.get("auth") === "google";
    const googleHandoff = fragmentParams.get("handoff");
    const googleSignup =
      googleCallback &&
      (fragmentParams.get("signup") === "1" || url.searchParams.get("signup") === "1");
    const fragmentResetToken = fragmentParams.get("reset_token");
    const legacyResetToken = url.searchParams.get("reset_token");
    const resetToken = fragmentResetToken ?? legacyResetToken;
    const verificationToken = fragmentParams.get("verify_email_token");

    const initialUiTimer = window.setTimeout(() => {
      if (googleCallback) {
        setAuthAnimation({
          type: "google",
          title: "Autenticando via Google...",
          subtitle: "Validando sua conta e preparando o estúdio...",
        });
      }
      if (resetToken) setDialog({ mode: "reset", resetToken });
    }, 0);

    if (googleCallback) {
      url.searchParams.delete("auth");
      url.searchParams.delete("signup");
    }
    if (fragmentResetToken) {
      fragmentParams.delete("reset_token");
    }
    if (googleCallback) {
      fragmentParams.delete("auth");
      fragmentParams.delete("handoff");
      fragmentParams.delete("signup");
    }
    if (verificationToken) fragmentParams.delete("verify_email_token");
    const remainingFragment = fragmentParams.toString();
    url.hash = remainingFragment ? `#${remainingFragment}` : "";
    if (legacyResetToken) {
      url.searchParams.delete("reset_token");
    }

    if (googleCallback || resetToken || verificationToken) {
      window.history.replaceState(
        {},
        "",
        `${url.pathname}${url.search}${url.hash}`,
      );
    }

    void (async () => {
      let verificationFailed = false;
      if (verificationToken) {
        setAuthAnimation({
          type: "login",
          title: "Confirmando seu e-mail...",
          subtitle: "Validando o link seguro e liberando seu estúdio.",
        });
        try {
          await authRequest("verify-email", { token: verificationToken });
          setAuthAnimation({
            type: "login",
            title: "E-mail confirmado!",
            subtitle:
              "Uploads e processamentos foram liberados para sua conta.",
          });
          window.setTimeout(() => setAuthAnimation(null), 850);
        } catch (error) {
          verificationFailed = true;
          setAuthAnimation({
            type: "login",
            title: "Não foi possível confirmar",
            subtitle:
              error instanceof Error
                ? error.message
                : "Solicite um novo link e tente novamente.",
          });
          window.setTimeout(() => setAuthAnimation(null), 2_400);
        }
      }
      try {
        if (googleHandoff) {
          await authRequest("google/exchange", { ticket: googleHandoff });
        }
        const response = await fetch(`${apiUrl}/v1/auth/me`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!response.ok) {
          if (response.status === 401) {
            await fetch(`${apiUrl}/v1/auth/logout`, {
              method: "POST",
              credentials: "include",
              cache: "no-store",
            }).catch(() => undefined);
          }
          throw new Error(
            response.status === 401
              ? "Sua sessão expirou ou foi emitida para outro domínio. Entre novamente."
              : `Não foi possível validar a sessão (HTTP ${response.status}).`,
          );
        }
        const freshUser = (await response.json()) as User;
        setUser(freshUser);
        if (googleCallback) {
          setAuthAnimation({
            type: "google",
            title: "Login concluído!",
            subtitle: `Bem-vindo(a), ${freshUser.name || freshUser.username || "Criador"}. Seu estúdio está pronto.`,
            user: freshUser,
          });
          window.setTimeout(() => {
            setAuthAnimation(null);
            if (googleSignup) {
              setSignupWelcome({
                email: freshUser.email,
                verificationRequired: false,
              });
            }
          }, 850);
        }
      } catch (error) {
        if (googleCallback) {
          setAuthAnimation({
            type: "google",
            title: "Não foi possível entrar com Google",
            subtitle: error instanceof Error ? error.message : "Tente novamente.",
          });
          window.setTimeout(() => setAuthAnimation(null), 3_000);
        } else if (!verificationToken && !verificationFailed) {
          setAuthAnimation(null);
        }
        setUser(undefined);
      } finally {
        setReady(true);
      }
    })();
    return () => window.clearTimeout(initialUiTimer);
  }, []);

  const value = useMemo<Auth>(
    () => ({
      getToken: async () => null,
      ready,
      clerkEnabled: true,
      authenticated: Boolean(user),
      openSignIn: () => setDialog({ mode: "login" }),
      updateAvatar,
      signOut,
      user,
    }),
    [ready, signOut, updateAvatar, user],
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {dialog ? (
        <AuthDialog
          close={() => setDialog(undefined)}
          save={save}
          initialMode={dialog.mode}
          resetToken={dialog.resetToken}
          onPasswordChanged={signOut}
        />
      ) : null}
      {authAnimation ? (
        <AuthTransitionOverlay animation={authAnimation} />
      ) : null}
      {signupWelcome ? (
        <SignupWelcomeDialog
          welcome={signupWelcome}
          close={() => setSignupWelcome(undefined)}
        />
      ) : null}
    </AuthContext.Provider>
  );
}

export function useSessionAuth() {
  return useContext(AuthContext);
}

export function AccountControl() {
  const { authenticated, openSignIn, updateAvatar, signOut, user } =
    useSessionAuth();
  const avatarInput = useRef<HTMLInputElement>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useState("");
  const [verificationBusy, setVerificationBusy] = useState(false);
  const [verificationNotice, setVerificationNotice] = useState("");
  const [developmentVerificationUrl, setDevelopmentVerificationUrl] =
    useState<string>();
  const [menuOpen, setMenuOpen] = useState(false);
  const accountControlRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const closeMenu = (event: PointerEvent) => {
      if (!accountControlRef.current?.contains(event.target as Node))
        setMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, [menuOpen]);
  const changeAvatar = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    setAvatarBusy(true);
    setAvatarError("");
    try {
      await updateAvatar(await prepareAvatar(file));
    } catch (error) {
      setAvatarError(
        error instanceof Error
          ? error.message
          : "Não foi possível atualizar a foto.",
      );
    } finally {
      setAvatarBusy(false);
    }
  };
  const resendVerification = async () => {
    setVerificationBusy(true);
    setVerificationNotice("");
    setDevelopmentVerificationUrl(undefined);
    try {
      const payload = (await authRequest("resend-verification")) as {
        message?: string;
        developmentVerificationUrl?: string;
      };
      setVerificationNotice(
        payload.message ?? "Enviamos um novo link de confirmação.",
      );
      setDevelopmentVerificationUrl(payload.developmentVerificationUrl);
    } catch (error) {
      setVerificationNotice(
        error instanceof Error
          ? error.message
          : "Não foi possível reenviar o link.",
      );
    } finally {
      setVerificationBusy(false);
    }
  };
  if (!authenticated)
    return (
      <button
        className="button button-ghost button-small auth-entry-button"
        type="button"
        onClick={openSignIn}
      >
        Entrar
      </button>
    );
  const initials = (user?.name ?? user?.email ?? "CF")
    .split(/\s+/)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="account-control" ref={accountControlRef}>
      <button
        className="account-avatar"
        type="button"
        title="Alterar foto de perfil"
        aria-label="Alterar foto de perfil"
        disabled={avatarBusy}
        onClick={() => avatarInput.current?.click()}
      >
        {user?.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="account-avatar-image"
            src={user.avatarUrl}
            alt={`Foto de ${user.name ?? "perfil"}`}
            referrerPolicy="no-referrer"
          />
        ) : (
          <span className="account-avatar-fallback">{initials}</span>
        )}
        <span className="account-avatar-edit" aria-hidden="true">
          {avatarBusy ? (
            <LoaderCircle className="spin" size={10} />
          ) : (
            <Camera size={10} />
          )}
        </span>
        <span className="status-dot" />
      </button>
      <input
        ref={avatarInput}
        className="account-avatar-input"
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={(event) => void changeAvatar(event)}
      />
      {avatarError ? (
        <span className="account-avatar-error" role="alert">
          {avatarError}
        </span>
      ) : null}
      <span className="account-name">
        {user?.username ?? user?.name?.split(" ")[0] ?? "Minha conta"}
      </span>
      {!googleAuthenticationOnly() && user?.authProvider === "LOCAL" ? (
        <>
          {!user.emailVerifiedAt ? (
            <button
              className="account-verify-email"
              type="button"
              disabled={verificationBusy}
              onClick={() => void resendVerification()}
              title="Reenviar confirmação de e-mail"
              aria-label="Reenviar confirmação de e-mail"
            >
              {verificationBusy ? (
                <LoaderCircle className="spin" size={15} />
              ) : (
                <MailCheck size={15} />
              )}
              <span>Confirmar e-mail</span>
            </button>
          ) : null}
        </>
      ) : null}
      <button
        className="account-menu-toggle"
        type="button"
        onClick={() => setMenuOpen((open) => !open)}
        aria-expanded={menuOpen}
        aria-label="Abrir menu da conta"
      >
        <ChevronDown size={14} />
      </button>
      {menuOpen ? (
        <div className="account-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              avatarInput.current?.click();
            }}
          >
            <Camera size={15} />
            <span>Alterar foto</span>
          </button>
          <button
            className="account-sign-out"
            type="button"
            role="menuitem"
            onClick={() => {
              setMenuOpen(false);
              signOut();
            }}
          >
            <LogOut size={15} />
            <span>Sair</span>
          </button>
        </div>
      ) : null}
      {verificationNotice ? (
        <span className="account-verification-notice" role="status">
          {verificationNotice}
        </span>
      ) : null}
      {developmentVerificationUrl ? (
        <a
          className="account-verification-development"
          href={developmentVerificationUrl}
        >
          Abrir confirmação (desenvolvimento)
        </a>
      ) : null}
    </div>
  );
}
