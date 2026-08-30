# Pipeline de processamento

O worker consome dois tipos de job: `process-video` para o fluxo completo e `export-clip` para renderizar novamente um corte ajustado. Cada execução usa argumentos de processo, sem concatenar input do usuário em um comando de shell.

## 1. Aquisição e probe

- upload: o worker baixa a object key autenticada do R2;
- link direto: faz download HTTPS com limite, timeout e redirects controlados;
- YouTube: chama `yt-dlp --no-playlist` e gera um MP4 local;
- `ffprobe` valida duração, dimensões, streams e frame rate antes de consumir APIs pagas.

Para manter 5–12 sugestões distintas de pelo menos 30 segundos, a fonte precisa ter no mínimo `quantidade_solicitada × 30s` (360s no fluxo padrão de 12 clipes).

Comando equivalente do probe:

```bash
ffprobe -v error -print_format json -show_format -show_streams input.mp4
```

## 2. Áudio e faster-whisper

O áudio é convertido para MP3 mono, 16 kHz e 48 kbps, segmentado a cada 600 segundos. Isso limita o uso de memória e permite processar vídeos longos. O modelo é carregado uma vez pelo processo Python de cada job e todos os chunks são transcritos localmente.

```bash
ffmpeg -hide_banner -loglevel error -nostdin -y \
  -i input.mp4 -map 0:a:0 -vn -ac 1 -ar 16000 \
  -c:a libmp3lame -b:a 48k -f segment -segment_time 600 \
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

## 4. Legendas ASS

Para cada corte, o worker seleciona as palavras que cruzam `[start, end]`, recorta os limites e subtrai `start` para transformar tudo em tempo local do clipe. As palavras são agrupadas por tamanho, pausa e duração da frase. Cada evento recebe tags de centésimos:

```ass
Dialogue: 0,0:00:00.00,0:00:02.10,Karaoke,,0,0,0,,{\k24}A {\k38}ideia {\k41}muda {\k107}tudo
```

O cabeçalho define `PrimaryColour`, `SecondaryColour`, outline, alinhamento e resolução. Cores CSS `#RRGGBB` são convertidas para o formato ASS `&HAABBGGRR`. Texto é sanitizado para impedir que palavras transcritas injetem tags ASS.

O gerador reutilizável está em `packages/video/src/ass.ts` e recebe fonte, cores, posição, tamanho, margens e resolução.

## 5. Crop e render

O filtro escala até cobrir 1080×1920 e corta o excesso pelo centro. O `.ass` é queimado pelo `libass` no mesmo encode:

```bash
ffmpeg -hide_banner -loglevel error -nostdin -y \
  -ss 82.400 -i input.mp4 -t 55.350 \
  -map 0:v:0 -map 0:a:0? \
  -vf "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1,ass=filename='clip.ass'" \
  -c:v libx264 -preset medium -crf 20 -pix_fmt yuv420p \
  -c:a aac -b:a 160k -movflags +faststart output.mp4
```

O worker lê `-progress pipe:1` e converte `out_time_us` em progresso. O arquivo final só recebe status `READY` depois de ser enviado ao R2 e confirmado no banco.

## Recuperação

Uma falha marca job, vídeo/clipe e mensagem persistida. BullMQ repete erros transitórios com backoff; erros de mídia inválida ou ausência de áudio não devem ser repetidos indefinidamente. O diretório temporário é removido em `finally`, inclusive quando a IA, o encode ou o upload falha.
