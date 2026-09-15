# Pipeline de processamento

O worker consome dois tipos de job: `process-video` para o fluxo completo e `export-clip` para renderizar novamente um corte ajustado. Cada execução usa argumentos de processo, sem concatenar input do usuário em um comando de shell.

## 1. Aquisição e probe

- upload: o worker baixa a object key autenticada do R2;
- link direto: faz download HTTPS com limite, timeout e redirects controlados;
- YouTube: chama `yt-dlp --no-playlist` e gera um MP4 local;
- `ffprobe` valida duração, dimensões, streams e frame rate antes de consumir APIs pagas.

Uploads a partir de 16 MiB usam multipart com partes de 10 MiB. O navegador envia até três partes em paralelo e tenta novamente apenas a parte interrompida, até três vezes. O CORS do bucket deve aceitar `PUT` e expor o header `ETag`, usado para concluir o multipart.

Para manter 5–12 sugestões distintas de pelo menos 30 segundos, a fonte precisa ter no mínimo `quantidade_solicitada × 30s` (360s no fluxo padrão de 12 clipes).

Comando equivalente do probe:

```bash
ffprobe -v error -print_format json -show_format -show_streams input.mp4
```

## 2. Áudio e faster-whisper

O áudio é convertido para MP3 mono, 16 kHz e 48 kbps, segmentado a cada 120 segundos por padrão. O processo Python recebe requisições JSON por linha e mantém o Whisper carregado entre jobs. Uma fila serial evita misturar transcrições de usuários diferentes. Após dez minutos sem uso, o processo encerra para liberar RAM. Cancelamento, timeout e falhas encerram o processo; a próxima requisição inicia outro.

```bash
ffmpeg -hide_banner -loglevel error -nostdin -y \
  -i input.mp4 -map 0:a:0 -vn -ac 1 -ar 16000 \
  -c:a libmp3lame -b:a 48k -f segment -segment_time 120 \
  -reset_timestamps 1 audio-%04d.mp3
```

O helper `apps/worker/python/transcribe.py` chama faster-whisper com `word_timestamps=True` e emite palavras e segmentos no contrato já usado pelo TypeScript. O idioma falado é detectado automaticamente. Para legendas em inglês, o Whisper usa a tarefa `translate`; para legendas em português cujo áudio esteja em outro idioma, os segmentos detectados são traduzidos pela Ollama sem incluir a frase original. A tradução mantém os limites temporais de cada segmento e redistribui os tempos das palavras traduzidas dentro deles.

O offset do chunk é somado a cada palavra e a junção é ordenada pela timeline global. Como a segmentação atual não usa sobreposição, não há deduplicação de fronteira; overlap com reconciliação fonética é uma melhoria posterior para fontes com palavras exatamente sobre o corte.

## 3. Seleção editorial

A transcrição é compactada em linhas timestampadas e enviada ao endpoint `/api/chat` da Ollama Cloud. A chamada usa timeout e retry exponencial para rate limits e falhas transitórias. A resposta passa por três barreiras antes de criar registros:

1. extração de um único JSON balanceado, sem confiar em texto em volta;
2. schema Zod com score e campos obrigatórios;
3. regras de domínio: 5–12 itens, 30–90 s, dentro da duração, sem timestamps invertidos e sem sobreposição substancial.

O prompt completo e um exemplo estão em [prompt-viral.md](prompt-viral.md).

Vídeos longos são analisados em janelas de até 15 minutos ou aproximadamente 18 mil caracteres de transcrição, com até 90 segundos de sobreposição. Os timestamps continuam absolutos. Após analisar as janelas, o worker escolhe o conjunto de candidatos sem sobreposição com a maior soma de notas. Não há uma segunda chamada paga de ranking. Se não houver candidatos suficientes, o job informa falha em vez de inventar trechos.

## 4. Legendas ASS

Para cada corte, o worker seleciona as palavras que cruzam `[start, end]`, recorta os limites e subtrai `start` para transformar tudo em tempo local do clipe. As palavras são agrupadas por tamanho, pausa e duração da frase. Cada evento recebe tags de centésimos:

```ass
Dialogue: 0,0:00:00.00,0:00:02.10,Karaoke,,0,0,0,,{\k24}A {\k38}ideia {\k41}muda {\k107}tudo
```

O cabeçalho define `PrimaryColour`, `SecondaryColour`, outline, alinhamento e resolução. Cores CSS `#RRGGBB` são convertidas para o formato ASS `&HAABBGGRR`. Texto é sanitizado para impedir que palavras transcritas injetem tags ASS.

O gerador reutilizável está em `packages/video/src/ass.ts` e recebe fonte, cores, posição, tamanho, margens e resolução.

## 5. Crop e render

O filtro escala até cobrir 1080×1920. O editor oferece centralização, posição manual horizontal/vertical com prévia e acompanhamento automático de rosto. Novos clipes usam acompanhamento automático; clipes antigos mantêm centralização até serem editados. O rastreamento usa OpenCV com amostras a cada quatro segundos e interpolação entre posições. Sem rosto detectado, usa centralização; se o detector falhar, registra `face_tracking_fallback` e exporta centralizado. Com várias pessoas, prioriza um rosto pela área e proximidade ao anterior: não identifica a pessoa falando. O `.ass` é queimado pelo `libass` no mesmo encode:

```bash
ffmpeg -hide_banner -loglevel error -nostdin -y \
  -ss 82.400 -i input.mp4 -t 55.350 \
  -map 0:v:0 -map 0:a:0? \
  -vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,ass=filename='clip.ass'" \
  -c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p \
  -c:a aac -b:a 160k -movflags +faststart output.mp4
```

O worker lê `-progress pipe:1` e converte `out_time_us` em progresso. O arquivo final só recebe status `READY` depois de ser enviado ao R2 e confirmado no banco.

`RENDER_CONCURRENCY` é um teto compartilhado por pipelines completos e exportações individuais no mesmo worker. O teto efetivo considera CPUs disponíveis (incluindo quota cgroup v2) e memória do processo/container, reservando 1 GiB para outros serviços e estimando 1,5 GiB por render. A concorrência cai para um quando a memória disponível está abaixo de 2 GiB. O FFmpeg recebe um orçamento explícito de threads; esses limites são heurísticas conservadoras, não garantias contra falta de memória. O evento `render_budget` mostra a configuração escolhida.

## Medição

Cada pipeline registra `pipeline_timing`, com tempo total e duração de download/probe, transcrição, análise e render/upload. Esses logs não incluem a transcrição nem as URLs. O benchmark local está documentado em [performance.md](performance.md).

## Recuperação

Uma falha marca job, vídeo/clipe e mensagem persistida. BullMQ repete erros transitórios com backoff; erros de mídia inválida ou ausência de áudio não devem ser repetidos indefinidamente. O diretório temporário é removido em `finally`, inclusive quando a IA, o encode ou o upload falha.

A exclusão de um projeto arquiva os registros durante a requisição e publica `delete-project` na fila. O worker remove os objetos e limpa as referências do banco de forma idempotente, com oito tentativas e backoff exponencial. Uma indisponibilidade temporária do storage não exige que o projeto volte a aparecer para o usuário repetir a exclusão.
