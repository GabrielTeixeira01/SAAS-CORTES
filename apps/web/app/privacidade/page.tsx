import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Política de privacidade — ClipForge AI",
  description: "Política de privacidade do ClipForge AI.",
};

export default function PrivacyPage() {
  return (
    <main className="legal-page-shell">
      <article className="legal-page-card">
        <Link className="legal-page-back" href="/">← Voltar para a ClipForge</Link>
        <span className="legal-page-kicker">Documento legal</span>
        <h1>Política de privacidade</h1>
        <p className="legal-page-updated">Publicado em 25 de agosto de 2026</p>

        <section>
          <h2>1. Dados tratados</h2>
          <p>
            Nós, da <strong>[NOME_DA_SUA_EMPRESA_OU_PROJETO]</strong> (CNPJ: [CNPJ_DA_EMPRESA]), tratamos dados de cadastro e autenticação, arquivos e links enviados, clipes
            gerados, preferências de edição, informações técnicas de acesso e identificadores de
            cobrança. Dados completos de cartão são processados diretamente pelo provedor de pagamentos (Stripe) e não
            são armazenados em nossos servidores.
          </p>
        </section>

        <section>
          <h2>2. Finalidades</h2>
          <p>
            Os dados são usados para autenticar contas, processar vídeos, armazenar resultados,
            prestar suporte, proteger o serviço contra abuso, administrar créditos e pagamentos e
            cumprir obrigações legais de acordo com a LGPD.
          </p>
        </section>

        <section>
          <h2>3. Compartilhamento e operadores</h2>
          <p>
            Informações podem ser processadas por fornecedores de infraestrutura e IA, como Cloudflare (R2),
            Stripe (processamento de pagamentos), Clerk (autenticação), Resend (disparo de e-mails) e Ollama Cloud (análise editorial).
            Nenhum dado é compartilhado com terceiros para fins de marketing sem o seu consentimento explícito.
          </p>
        </section>

        <section>
          <h2>4. Retenção, segurança e direitos</h2>
          <p>
            Aplicamos controles técnicos e organizacionais para proteger suas contas e arquivos.
            O titular poderá solicitar acesso, correção, portabilidade ou exclusão dos seus dados pessoais
            nos termos da legislação aplicável através do nosso e-mail de contato oficial: <strong>[EMAIL_DE_SUPORTE]</strong>.
          </p>
        </section>

        <section>
          <h2>5. Termos relacionados</h2>
          <p>
            Consulte também os nossos <Link href="/termos">Termos de uso</Link>. Para dúvidas sobre esta política,
            entre em contato conosco pelo e-mail <strong>[EMAIL_DE_SUPORTE]</strong>.
          </p>
        </section>
      </article>
    </main>
  );
}
