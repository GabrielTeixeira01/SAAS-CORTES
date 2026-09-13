# Seleção editorial de cortes

O prompt está em `packages/video/src/viral.ts`; o alinhamento de fala está em `apps/worker/src/services/moment-detection.ts`.

A seleção prioriza significado fiel, uma ideia completa e limites de fala precisos. Perguntas do entrevistador podem abrir o corte quando a resposta completa está incluída. Negações, condições, atribuições e ressalvas que alteram o significado devem permanecer no trecho. O gancho deve citar as primeiras palavras consecutivas, sem tradução ou reformulação.

O prompt pede uma varredura da transcrição e comparação dos melhores candidatos, sem exigir uma lista interna com o dobro da quantidade solicitada. A justificativa é limitada a uma frase objetiva de até 400 caracteres. Isso reduz instruções e saída solicitada; a redução real de latência depende do modelo e precisa ser medida em vídeos reais.

O contrato continua exigindo de 5 a 12 cortes, conforme o pedido, com duração de 30 a 90 segundos e preferência editorial por 35 a 60 segundos. Título, gancho, justificativa e nota de 0 a 100 são mantidos. A nota é editorial, não uma probabilidade de viralização. A rubrica mantém os pesos: gancho 25, conclusão 20, clareza 20, emoção 15, densidade 10 e compartilhamento 10.

## Validação e alinhamento

- O parser valida quantidade, campos, duração e limites do vídeo e rejeita sobreposição superior à tolerância de 1 milissegundo.
- O ajuste do início só considera palavras a até 1,25 segundo que correspondam ao gancho literal, normalizando espaços e Unicode.
- O ajuste do final pode estender até uma pontuação de fim de frase nos próximos 2,5 segundos, sem invadir o próximo corte ou ultrapassar os limites de duração. Nunca antecipa o final escolhido para uma frase anterior.
- Sem evidência suficiente para um ajuste válido, preserva os horários selecionados. Os intervalos são validados novamente após o alinhamento.

## Limitações

O modelo recebe timestamps por segmentos (ou grupos de palavras quando não há segmentos), não todos os horários individuais. O alinhamento depende da qualidade dos timestamps e da pontuação da transcrição. A correspondência literal é usada para autorizar o ajuste do início; não é uma validação completa de todos os ganchos retornados.

A quantidade exata continua sendo obrigatória e pode limitar a qualidade em fontes pobres. Permitir menos cortes requer modificar o contrato e o fluxo do produto. Coerência semântica e melhora de retenção precisam de avaliação com vídeos reais; testes automatizados cobrem as regras de intervalos e alinhamento.