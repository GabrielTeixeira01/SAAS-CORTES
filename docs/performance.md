# Desempenho e validação de vídeo

## Preparação

Instale as dependências do Node, compile os pacotes com `npm run build:packages` e instale `apps/worker/requirements.txt` no Python usado em `PYTHON_PATH`. O Dockerfile já instala essas dependências, incluindo OpenCV. Em Windows, um ambiente isolado pode ser criado com `python -m venv .venv-worker` e `.venv-worker\Scripts\python.exe -m pip install -r apps/worker/requirements.txt`.

## Benchmark reproduzível

```powershell
$env:PYTHON_PATH = (Resolve-Path '.venv-worker/Scripts/python.exe').Path
$env:HF_HOME = (Join-Path (Get-Location) '.venv-worker/huggingface')
npm run benchmark:video -- --input "caminho/video.mp4" --seconds 1800 --runs 2 --transcribe --track
npm run benchmark:video -- --input "caminho/video.mp4" --seconds 3600 --runs 2 --transcribe --track
```

Use arquivos com ao menos a duração solicitada. O comando limita a análise à duração real do arquivo e a registra no relatório. A transcrição cobre o trecho solicitado; o render de referência exporta os primeiros 30 segundos dele. `--analyze` seleciona momentos usando o provedor de IA configurado e pode consumir sua franquia. Sem essa opção, o teste não chama a IA externa. Sem `--transcribe`, usa uma legenda de teste.

Os clipes, legendas e `report.json` ficam em uma pasta exclusiva de `artifacts/benchmarks/`, ignorada pelo Git. O relatório registra tempos por etapa, duração real, configuração de qualidade, orçamento de threads e dimensões. O primeiro uso pode incluir download e carregamento do modelo; compare também execuções com o cache já preenchido. A segunda execução reutiliza o processo Whisper. O benchmark valida resolução, áudio, duração e decodificação completa do resultado.

Defina `WORKER_COST_PER_HOUR_CENTS` com o custo horário da máquina. O evento `pipeline_timing` passa a registrar custo estimado total e custo por minuto de vídeo-fonte. A API também emite `clip_download` para download individual, compartilhamento e ZIP do projeto, permitindo medir quantos resultados realmente são utilizados.

Não extrapole uma amostra curta como capacidade de produção. Para validar 30/60 minutos, use vídeos completos e compare em hardware equivalente ao worker publicado. Registre também erros de legenda, clipes aproveitáveis, tempo de fila, memória máxima do container e custos do provedor. O benchmark não mede banco, fila, upload ao R2 nem quantifica qualidade editorial.

## Critério para liberar o worker

Antes de cobrar de usuários, rode o benchmark duas vezes para um vídeo de 30 minutos e duas vezes para um de 60 minutos, no mesmo tipo de máquina do worker publicado. A primeira rodada mede o carregamento do modelo; a segunda mostra o desempenho normal do processo Whisper residente. Guarde os quatro `report.json` como evidência e só aumente a quantidade de workers quando CPU, memória e tempo de fila permanecerem dentro do limite definido para o plano vendido.

## Teste de enquadramento com FFmpeg real

```powershell
$env:RUN_FFMPEG_INTEGRATION_TESTS = '1'
npm run test -w @clipforge/video
```

Esse teste cria uma fonte com metades vermelha/azul e verifica pixels dos cortes manuais e em movimento, áudio e duração. Os arquivos temporários do teste são removidos ao terminar.

## Limitações do acompanhamento

O detector acompanha rostos frontais, sem identificação pessoal, e prioriza continuidade. Não detecta o locutor ativo, pode perder rostos pequenos/de perfil e não interpreta slides. A amostragem de quatro segundos pode perder mudanças rápidas. Use o ajuste manual para escolher uma pessoa específica ou corrigir cenas complexas. A prévia manual usa o vídeo original; o resultado automático aparece após exportar.

Referências de implementação: [crop do FFmpeg](https://ffmpeg.org/ffmpeg-filters.html#crop) e [CascadeClassifier do OpenCV](https://docs.opencv.org/4.13.0/d1/de5/classcv_1_1CascadeClassifier.html).
