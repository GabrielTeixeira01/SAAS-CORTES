"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSessionAuth } from "@/components/providers";

export default function LoginPage() {
  const router = useRouter();
  const { authenticated, openSignIn } = useSessionAuth();

  useEffect(() => {
    if (authenticated) {
      router.replace("/");
      return;
    }
    openSignIn();
  }, [authenticated, openSignIn, router]);

  return (
    <main aria-label="Carregando login" style={{ minHeight: "100vh" }} />
  );
}
