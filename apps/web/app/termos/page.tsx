import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Termos de uso — ClipForge AI",
  description: "Termos de uso do ClipForge AI.",
};

export default function TermsPage() {
  return (
    <main className="legal-page-shell">
      <article className="legal-page-card">
        <Link className="legal-page-back" href="/">← Voltar para a ClipForge</Link>
        <span className="legal-page-kicker">Documento legal</span>
        <h1>Termos de uso</h1>
        <p className="legal-page-updated">Publicado em 25 de agosto de 2026</p>

        <section>
          <h2>1. Sobre o serviço</h2>
          <p>
            A ClipForge (oferecida por <strong>[NOME_DA_SUA_EMPRESA_OU_PROJETO]</strong>, sob o CNPJ [CNPJ_DA_EMPRESA], sediada em [ENDERECO_DA_EMPRESA]) transforma vídeos enviados ou indicados pelo usuário em clipes editados
            com apoio de ferramentas automatizadas. Resultados gerados por inteligência artificial
            podem exigir revisão humana e não garantem desempenho ou alcance de público.
          </p>
        </section>

        <section>
          <h2>2. Responsabilidades do usuário</h2>
          <p>
            Você deve possuir autorização para enviar, processar e publicar todo conteúdo usado no
            serviço. Não é permitido utilizar a plataforma para violar direitos autorais,
            privacidade, legislação aplicável ou regras das plataformas de origem e destino.
          </p>
        </section>

        <section>
          <h2>3. Créditos e pagamentos</h2>
          <p>
            Planos, quantidade de créditos, termos de renovação e preços aplicáveis são os apresentados no
            momento da contratação no site. O cancelamento pode ser feito a qualquer momento pela página de faturamento
            do usuário, e o plano continuará ativo até o término do período pago atual.
          </p>
        </section>

        <section>
          <h2>4. Disponibilidade e conteúdo</h2>
          <p>
            Uploads, integrações e processamento podem sofrer interrupções técnicas temporárias. O usuário deve manter
            cópias dos arquivos importantes e revisar os clipes antes de publicá-los em redes externas.
          </p>
        </section>

        <section>
          <h2>5. Privacidade e contato</h2>
          <p>
            O tratamento de dados é descrito na <Link href="/privacidade">Política de privacidade</Link>.
            Dúvidas, suporte, notificações legais ou solicitações devem ser enviadas para o nosso canal de atendimento oficial pelo e-mail: <strong>[EMAIL_DE_SUPORTE]</strong>.
          </p>
        </section>
      </article>
    </main>
  );
}
