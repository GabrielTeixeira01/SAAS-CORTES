# Importação do YouTube: estabilidade e medição

## Decisão e escopo (29/09/2026)

Manter a experiência web de colar um link. Primeiro corrigir e medir na
infraestrutura existente, sem contratar APIs, proxies, VPNs ou outros serviços.
Nenhuma mudança elimina a possibilidade de o YouTube recusar o acesso.

## Evidência observada no Railway

- Worker com uma réplica e concorrência 2. Node e bgutil PO Token Provider já
  estão instalados. yt-dlp reportou `2026.09.27.232945` no console.
- Um vídeo de 20,22 min concluiu download/probe em 30,2 s e o pipeline em 336 s.
- Três outras tentativas falharam com `Sign in to confirm you're not a bot`.
- Duas tentativas de 17,64 e 15,61 min concluíram download/probe em 42,3 e 24,8 s,
  mas depois falharam porque o registro do job não existia mais. Isso precisa
  ser correlacionado a cancelamento/exclusão; não é evidência de bloqueio no download.
- Os limites de duração e tamanho estavam usando os defaults: 7.200 s e 2 GiB.

Essa amostra não estima a taxa de sucesso e não demonstra que duração causa
bloqueio. Falha ao obter metadados, falha durante transferência e falha de
transcrição/renderização devem ser medidas separadamente.

### Teste isolado no container ativo

Em 29/09, três invocações limitadas a 120 s, `--simulate`, sem cookies e sem
chamar IA: o perfil mweb com o provedor instalado recebeu challenge em
`wkZ_dD-drVE` e `2ZErOGdfG8Q`; o perfil anterior web_embedded recebeu o mesmo
challenge em `2ZErOGdfG8Q`. Nenhum arquivo foi baixado nesses testes. Isso
confirma recusa anterior à transferência para essa amostra; não confirma que
a nova política aumente a taxa de sucesso. Medição pós-deploy ainda necessária.

## Correções desta etapa

- Priorizar `mweb` com o provedor de PO Token existente. Fallback para o cliente
  padrão somente quando houver erro de formato/extração, no máximo dois perfis.
- Não multiplicar requisições ao receber challenge explícito ou HTTP 429.
- Prazo único por importação (`YTDLP_DOWNLOAD_TIMEOUT_MS`, default 2 horas),
  em vez de até 8 horas para cada perfil. Não é o limite de duração do vídeo.
- Retomar arquivos parciais durante a mesma execução; retirar
  `--force-overwrites`, que implicitamente desativava a continuação.
- Repetições de rede limitadas, com backoff; interromper quando faltam fragmentos
  em vez de aceitar silenciosamente mídia incompleta.
- Validar a existência e o tamanho do arquivo mesmo com exit code 0; o yt-dlp
  também retorna 0 quando filtros de duração/tamanho descartam um vídeo.
- Propagar cancelamento sem iniciar outra tentativa.
- Erros categorizados e métricas por tentativa, sem despejar saída bruta,
  cookies ou URLs assinadas nos novos eventos.

O diretório temporário continua por execução do job: esta mudança NÃO retoma
um download parcial depois de reiniciar o container ou de um novo job da fila.
O cache de fontes já persistidas permanece como antes. Nenhum limite de
duração, quota, billing ou autorização foi removido.

## Medição e aceitação

1. Testar primeiro metadados, sem baixar mídia; sucesso nessa fase não comprova
   download completo. Usar o mesmo container/saída de rede da produção.
2. Para mídia própria/autorizada, testar um vídeo curto, um de 20–60 min e um
   de 60–120 min, sequencialmente. Não repetir insistentemente após challenge.
3. Confirmar arquivo completo com ffprobe e duração compatível; depois validar
   transcrição e um clipe. Não confundir um download parcial de teste com sucesso.
4. Agrupar `youtube_download_attempt` por `jobId`, `profile`, `outcome` e `code`.
   `elapsedMs` é cumulativo desde o início da importação, não tempo isolado do perfil.
   Correlacionar com `pipeline_timing` (downloadAndProbe e sourceMinutes).
5. Comparar a proporção de jobs concluídos, bloqueados, cancelados, acima de
   limite e com falha de rede. Não contar dois perfis como dois vídeos.
6. Medir p50/p95 apenas com amostra suficiente e registrar número de amostras;
   incluir falhas/timeouts na taxa de sucesso, não somente downloads concluídos.
7. Reverter a política de perfis se vídeos anteriormente disponíveis regredirem.
   Registrar versão do yt-dlp, região e intervalo do teste; não publicar segredos.

## Experimento opcional com proxy

`YTDLP_PROXY_URL` direciona todas as requisições do yt-dlp pelo mesmo proxy;
sem a variável, o comportamento permanece direto. Para o teste gratuito do
Oxylabs Web Unblocker, usar a URL autenticada fornecida pelo painel e guardá-la
somente como secret do worker no Railway. Nunca registrar ou commitar a URL.
O experimento deve começar com `--simulate` e depois usar apenas mídia própria
ou autorizada. Confirmar previamente que o fornecedor permite transferência de
mídia do alvo: liberar HTML não significa necessariamente liberar os streams.

## Próximas etapas de escala (proposta, não implementadas nesta etapa)

Separar admissão/importação da transcrição/renderização em filas idempotentes.
Controlar admissões e concorrência de download com Redis por grupo de saída
de rede, com leases e recuperação após crash. Aplicar pausa compartilhada
após 429, com reentrada gradual; aumentar workers de render não deve aumentar
automaticamente tráfego no YouTube.

Persistir checkpoints de importação com TTL, quotas, propriedade por usuário e
limpeza de órfãos. Não compartilhar mídia privada entre usuários. Antes de
adicionar réplicas, medir RAM, disco temporário, CPU, fila e custo por minuto.
Mais servidores ou troca de IP não garantem acesso nem autorização.

Se challenges persistirem, uma integração externa será apenas um experimento
com orçamento explicitamente aprovado e comparação de taxa de sucesso/latência.
Não usar proxies públicos desconhecidos, cookies de terceiros ou credenciais
compartilhadas como base do produto. Manter upload direto como alternativa,
sem substituir o fluxo principal por link.

## Fontes técnicas primárias

- [yt-dlp: PO Token Guide](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide)
- [yt-dlp: YouTube extractor](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#youtube)
- [yt-dlp: runtimes JavaScript](https://github.com/yt-dlp/yt-dlp/wiki/EJS)
- [yt-dlp: opções, retomada e retries](https://github.com/yt-dlp/yt-dlp#usage-and-options)

As recomendações de clientes/provedores mudam; verificar essas fontes e testar
antes de atualizar produção. PO Token não é autorização oficial do YouTube
nem garantia contra bloqueio por reputação da conexão.
