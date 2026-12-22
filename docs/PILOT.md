# Piloto de eficácia e viabilidade

**Hipótese** · mantendo o modelo, Blender, comandos disponíveis, condições e limite de tentativas, o Gestor com briefing e QA reduz a atenção ativa sem piorar a qualidade. Medir separadamente a criação por conceito e a edição de peças.

## Edição comparada

Prepare três pares de cópias limpas. Uma sessão usa o fluxo direto atual e a outra o estúdio. Alternar a ordem A/B, B/A, A/B. Mesma referência, câmera, limite de duas correções, hardware e operador. Congelar antes do teste uma escala e um apoio em cada cena.

| Par | Pedido | Controle |
|---|---|---|
| 1 | Estilingue −10% com empunhadura no lugar | 0,90 ± 0,01 e apoio ≤ 2 mm. |
| 2 | Pá presa às costas com melhora de encaixe | Usar peça separável. Ajustar por escala em torno do suporte se suficiente. Se exigir translação fora de escopo, substituir por outro prop antes dos dois testes e registrar. |
| 3 | Melhorar leitura de chapéu em câmera de jogo | Acordar antecipadamente um aumento uniforme e um apoio. Se a peça estiver fundida, usar prop separado e documentar. |

Registrar em CSV projectId, pairId, mode, order, sourceHash, briefId, model, toolVersion, attempts, activeSeconds, elapsedSeconds, costValue, costUnit, qa, creativeVerdict, originalUnchanged, notes, synthetic. Cronômetro de atenção com iniciar, pausar e retomar manualmente. Espera de render entra só no tempo total. Custo desconhecido fica em branco. Neutralizar fórmulas em campos livres ao exportar para planilha.

Anonimizar e randomizar A/B dos renders na avaliação. Comparar aderência, proporção e encaixe. Registrar vitória, empate ou derrota e preservar falhas. Redução por par = 100 × (direto − estúdio) / direto, usando tempo ativo. Direto zero ou dado ausente invalida o par. Exemplo sintético com 10→7, 10→6 e 10→9 minutos produz reduções de 30%, 40% e 10% e mediana 30%. Não calcular média agregada em lugar da mediana.

**Regra proposta** · parar em qualquer dano à fonte. Avançar para outra família se os três resultados do estúdio passarem no QA, pelo menos dois empatarem ou vencerem visualmente e a mediana da redução for ≥ 30%. Um único criador e três pares fornecem sinal inicial. Se o tempo não melhorar, rever fricção do Gestor. Se o problema for aparência, investir na direção e no blockout antes de ampliar o catálogo.

## Criação por conceito

Contar variantes até a primeira imagem escolhida, minutos de marcação, desvios da ficha, tempo até o primeiro render utilizável e intervenções manuais no Blender. Perguntar ao diretor se usaria a peça no jogo, em qual distância e o que ainda impede seu uso. Não misturar esses dados com os três pares de edição.
