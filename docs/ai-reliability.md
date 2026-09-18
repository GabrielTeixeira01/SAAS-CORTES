# Análise de clipes

A análise mantém até duas janelas simultâneas, duas rodadas e um orçamento total de 90 segundos. Cada chamada tem timeout de até 30 segundos. Retorna menos candidatos quando necessário; não preenche resultados com intervalos artificiais. Validação de duração e sobreposição não substitui avaliação editorial humana.

Respostas 429 com prazo superior a cinco segundos ou limite diário abrem um bloqueio temporário por endpoint, modelo e hash da credencial. O prazo considera durações compostas, como `39m32.544s`. Redis compartilha o bloqueio entre workers e reinícios. Se Redis falhar, o processo conserva um bloqueio em memória. Chamadas que já estavam em andamento podem receber outro 429.

Enquanto bloqueado, o provedor principal é pulado e o fallback configurado é usado. Ao expirar o prazo, novas chamadas ao principal são permitidas. Cada requisição registra `ai_request_timing` com provedor, modelo, status e duração, sem prompt, resposta ou chave.

Os candidatos são salvos em `processing_jobs.result.analysis` após cada lote, com controle de posse do job e uma assinatura da transcrição, duração, quantidade e versão do formato. A retomada do mesmo job reutiliza candidatos compatíveis. Um job novo não herda automaticamente dados de outro. O resultado final substitui esse checkpoint por `clipIds`; a transcrição já possui cache no vídeo.

## Comparação manual

`node --env-file=.env --import tsx scripts/benchmark-ai.mts`

O comando faz até duas chamadas reais, com timeout e sem fallback, à primeira janela da transcrição armazenada do vídeo de referência. Usa cota dos provedores e imprime duração, candidatos e trechos para revisão editorial. Não gera vídeos, altera créditos ou inicia jobs. Execute somente com autorização para enviar essa transcrição aos dois provedores. Um único teste não caracteriza latência média nem garante qualidade em outros vídeos.
