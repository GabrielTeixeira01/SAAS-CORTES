"use client";

import {
  ClerkProvider,
  SignInButton,
  SignedIn,
  SignedOut,
  UserButton,
  useAuth,
} from "@clerk/nextjs";
import { createContext, useCallback, useContext, type ReactNode } from "react";

type AuthContextValue = {
  getToken: () => Promise<string | null>;
  devUserId?: string;
  ready: boolean;
  clerkEnabled: boolean;
  authenticated: boolean;
};

const devUserId = process.env.NEXT_PUBLIC_DEV_USER_ID ?? "user_local_demo";
const clerkKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const AuthContext = createContext<AuthContextValue>({
  getToken: async () => null,
  devUserId,
  ready: true,
  clerkEnabled: false,
  authenticated: true,
});

function ClerkBridge({ children }: { children: ReactNode }) {
  const { getToken: getClerkToken, isLoaded, isSignedIn } = useAuth();
  const getToken = useCallback(() => getClerkToken(), [getClerkToken]);

  return (
    <AuthContext.Provider
      value={{ getToken, ready: isLoaded, clerkEnabled: true, authenticated: Boolean(isSignedIn) }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  if (!clerkKey) {
    return (
      <AuthContext.Provider
        value={{
          getToken: async () => null,
          devUserId,
          ready: true,
          clerkEnabled: false,
          authenticated: true,
        }}
      >
        {children}
      </AuthContext.Provider>
    );
  }

  return (
    <ClerkProvider publishableKey={clerkKey}>
      <ClerkBridge>{children}</ClerkBridge>
    </ClerkProvider>
  );
}

export function useSessionAuth() {
  return useContext(AuthContext);
}

export function AccountControl() {
  const { clerkEnabled } = useSessionAuth();

  if (!clerkEnabled) {
    return (
      <div className="account-pill" title="Configure o Clerk para autenticação em produção">
        <span className="status-dot" />
        Sessão local
      </div>
    );
  }

  return (
    <>
      <SignedOut>
        <SignInButton mode="modal">
          <button className="button button-ghost button-small" type="button">
            Entrar
          </button>
        </SignInButton>
      </SignedOut>
      <SignedIn>
        <UserButton />
      </SignedIn>
    </>
  );
}
