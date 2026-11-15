# Proposta: Oxylabs como origem de download do YouTube

**Status** Integração opcional implementada no worker. Entrega real pela Oxylabs e gravação no R2 pendentes de validação com credenciais.

## Ativação do piloto

Configure no serviço worker do Railway as variáveis abaixo.

```env
YOUTUBE_DOWNLOAD_PROVIDER=oxylabs
OXYLABS_USERNAME=usuario-da-api
OXYLABS_PASSWORD=senha-da-api
OXYLABS_STORAGE_URL=https://ACCESS_KEY:SECRET@ACCOUNT_ID.r2.cloudflarestorage.com/BUCKET/oxylabs
YTDLP_MAX_HEIGHT=1080
```

O endpoint e bucket devem coincidir com a configuração R2 do worker. Use credenciais de acesso ao bucket e codifique caracteres especiais de usuário/senha na URL. O prefixo `oxylabs` recebe subpastas exclusivas por job. A implementação lê o resultado com as credenciais R2 já configuradas no worker. Esta versão usa o mesmo bucket para entrada e processamento. Se quiser credenciais de fornecedor isoladas do bucket principal, use um bucket dedicado com uma instância de piloto configurada para ele.

Configure uma regra de expiração de objetos no prefixo `oxylabs/imports/` para remover entradas após sete dias. O pipeline salva sua cópia definitiva nas chaves de usuário já existentes. Considere essa duplicação no espaço disponível. Cancelamentos interrompem a consulta local, mas o pedido remoto pode continuar e entregar o objeto depois.

No serviço API, configure `YOUTUBE_API_KEY` para usar a API oficial na consulta de metadados. Sem essa configuração, a validação inicial pode continuar usando yt-dlp a partir do Railway, antes de chegar ao downloader externo.

O worker consulta o status a cada dez segundos e mantém o identificador externo no Redis por sete dias. Falhas transitórias na consulta reaproveitam esse identificador nas tentativas da fila. Se o envio ficar sem confirmação, o job termina com `OXYLABS_SUBMISSION_UNCERTAIN`. Confira o painel Oxylabs antes de reconciliar o registro Redis `youtube:oxylabs:<hash>` ou criar outro pedido. O hash usa o job interno, ID do vídeo e destino de armazenamento. Alterar o destino muda o identificador dessa importação.

Nesta versão, a consulta assíncrona ocupa uma vaga do worker até terminar. Uma fila de importação separada continua como evolução de escala. O arquivo recebido passa pelo limite de bytes e pelo FFprobe do pipeline atual. Os limites de duração e quota continuam sendo aplicados pelo ClipForge, mas o fornecedor pode já ter concluído e cobrado o download quando a validação local o rejeita.

## Objetivo

Manter a experiência de colar um link do YouTube no ClipForge e reduzir a dependência da saída de rede do Railway para baixar a mídia. O worker atual continuaria responsável por validar o arquivo, transcrever, selecionar momentos e renderizar os cortes.

## Fluxo proposto

1. A API do ClipForge continua validando o link e criando o projeto/vídeo como hoje.
2. O serviço extrai o ID do vídeo e solicita o download à fonte `youtube_download` da Oxylabs.
3. A Oxylabs processa o pedido de forma assíncrona e envia o MP4 para um bucket S3 compatível.
4. Um callback ou processo de consulta confirma a conclusão e verifica se o objeto existe.
5. O ClipForge associa a chave do objeto ao vídeo e enfileira o pipeline atual a partir do arquivo armazenado.

```text
Link → ClipForge API → Oxylabs (job assíncrono) → R2 → worker ClipForge
```

O ClipForge usa a transcrição para escolher os momentos e precisa do arquivo de vídeo para validar e renderizar os clipes. Portanto, a integração deve solicitar vídeo com áudio, não apenas metadados ou legendas.

## Integração com o armazenamento

A documentação da Oxylabs oferece `storage_type: s3_compatible`, e o Cloudflare R2 expõe uma API compatível com S3. A compatibilidade precisa ser confirmada com um teste real de gravação e leitura antes da ativação em produção.

O campo `storage_url` pode conter credenciais. A proposta é usar um bucket de entrada dedicado e credenciais próprias para a Oxylabs, sem reutilizar as chaves principais de produção. Segredos e payloads de autenticação não podem aparecer em logs, erros ou respostas para o navegador.

## Processamento assíncrono

O downloader da Oxylabs não devolve o MP4 na resposta inicial: ele aceita um job e grava o resultado no bucket depois. O fluxo do ClipForge precisa persistir o identificador externo, aceitar callbacks ou consultar o status com intervalo limitado, e evitar manter um worker de renderização ocupado durante a espera.

O callback/status não deve, sozinho, marcar o vídeo como pronto. Antes de iniciar o pipeline, o ClipForge deve verificar o objeto no bucket, seu tamanho e a duração/streams com FFprobe.

## Parâmetros iniciais para um piloto

- `download_type`: `audio_video`.
- `video_quality`: `1080`, alinhado ao limite atual de resolução do worker.
- Um único download por vez durante a validação.
- Sem fallback automático para `yt-dlp` após erro da Oxylabs; isso voltaria a fazer a requisição ao YouTube pela rede do Railway e esconderia o resultado do piloto.
- Prazo de conclusão: a documentação indica limite de uma hora por download; vídeos com duração de até 12 horas são aceitos pelo produto, embora o limite atual do ClipForge seja menor.

## Configuração candidata

Os nomes finais devem ser definidos junto com a implementação. Como mínimo, o worker precisará de credenciais da API da Oxylabs e configuração de destino para o bucket de entrada. A integração deve ser opt-in por ambiente até a comparação com o fluxo atual.

## Critérios para decidir o rollout

1. Confirmar com a Oxylabs que o uso, os direitos do conteúdo e a entrega para R2 são aceitos para o caso comercial do ClipForge.
2. Testar links autorizados de durações e resoluções diferentes, incluindo downloads concluídos e erros.
3. Confirmar entrega no bucket, acesso pelo worker, FFprobe, transcrição e geração de pelo menos um clipe.
4. Medir taxa de conclusão, latência total, custo por GB e tratamento de timeout/cancelamento.
5. Só então habilitar para uma parcela do tráfego e ampliar se os resultados forem melhores.

## Limitações e riscos

- O serviço continua sujeito a vídeos removidos, privados, restritos por região/idade, que exijam login, e a falhas do provedor.
- Uma API de terceiro pode reduzir falhas causadas pela saída do Railway, mas não garante cada link.
- O uso da Oxylabs não concede direitos sobre os vídeos; a autorização e os termos das plataformas continuam relevantes.
- O custo de mídia, armazenamento temporário, saída de dados e duplicação entre o bucket de entrada e o armazenamento do ClipForge precisam ser medidos.

## Referências

- [Oxylabs YouTube Downloader](https://developers.oxylabs.io/products/web-scraper-api/targets/video-and-social-media/youtube/downloader)
- [Oxylabs: Video Data API para LLMs](https://oxylabs.io/solutions/multimodal-training)
- [Cloudflare R2: API S3 compatível](https://developers.cloudflare.com/r2/get-started/s3/)
- [ClipForge: confiabilidade da importação do YouTube](youtube-import-reliability.md)
