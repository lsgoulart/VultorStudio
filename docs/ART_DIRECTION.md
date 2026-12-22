# Direção de Arte • da frase à ficha assinada pelo diretor

Iris organiza o conceito. O Gestor recebe todas as mensagens, inclusive as devoluções de Atlas. A área de Arte é um editor de trabalho. Mudar um parâmetro não abre conversa paralela.

## 1. Interação

No topo mostrar peça, versão, estado e ação primária. À esquerda colocar prompt, referências, estilo do projeto e controles do gerador. No centro mostrar imagem grande e miniaturas de versões com origem. À direita, cores com conta-gotas, medidas, marcações, características fixas e pendências de aprovação. Em largura pequena, mover o inspetor para uma aba. Permitir editar uma região com ponto e nota mesmo sem serviço de inpainting.

O prompt original e o efetivo são ambos visíveis. Preservar alternativas, permitir reutilizar semente e duplicar com um parâmetro diferente. Se o provedor não suporta referência visual ou prompt negativo, desabilitar com motivo. Nunca afirmar que uma imagem foi enviada a um modelo texto-imagem. Imagens anexadas permanecem no quadro local até autorização e capacidade reais.

**Exemplo para Gnome Wars**

> Estilingue de jardim de um gnomo, corpo em Y esculpido em nogueira, braços curtos arredondados e bem separados, pega enrolada em couro azul, anéis de latão e uma única pedra verde na bifurcação. Fantasia estilizada, volumes grandes e legíveis de cima. Desenho de produção frontal, peça inteira centralizada, fundo cinza uniforme, luz difusa. Sem personagem, sem mãos, sem texto, sem perspectiva dramática.

**Exemplo para Vesper**

> Broche de manto medieval gasto, duas asas de metal oxidado em torno de um disco de bronze, pino traseiro funcional, pequenas marcas de martelo. Vista frontal isolada, silhueta clara em fundo cinza, escala e iluminação neutras. Sem tecido cobrindo a borda.

O segundo exemplo testa direção distinta e honestidade do produto. Pode gerar imagem e ajustar objeto existente compatível. Criar esse fecho do zero exige nova receita.

## 2. Adaptador real P0 · ComfyUI local

Implementar no Rust as operações `probe`, `submit`, `poll`, `collect` e `cancelLocal`. A UI mostra progresso atrelado ao job, preservando imagens concluídas em lote parcial. Referências imgdocs2–3 em [SOURCES](SOURCES.md). Incluir [grafo API de referência](../reference/art/comfy.workflow.json) como recurso versionado, validado no build. Não importar grafos arbitrários de usuário.

1. Endereço padrão `http://127.0.0.1:8188`, sem redirects, somente loopback. Consultar `GET /object_info` com timeout. Validar classes, nomes e tipos de inputs, sampler, scheduler e checkpoints de `CheckpointLoaderSimple.input.required.ckpt_name[0]`. Listar apenas opções do servidor. Uma lista não garante compatibilidade do modelo. O grafo pressupõe checkpoint com MODEL, CLIP e VAE compatíveis com latente padrão. Modelos de outras arquiteturas exigem grafo próprio. Não baixar pesos em silêncio.
2. Escolher checkpoint explicitamente configurado ou único compatível local. Gerar uma solicitação por variante com seed registrada e batch 1. Começar em 512×512, 20 passos, Euler, scheduler normal, cfg 7 para checkpoint compatível. Permitir presets testados e dimensões válidas para a família. Limitar 1–4 variantes sequenciais. Não competir com Blender pela GPU. Se faltar VRAM, oferecer reduzir dimensões ou usar outro preset compatível.
3. Desserializar grafo no Rust. Substituir campos tipados dos nós 4, 5, 6, 7 e 3. Definir prefixo do nó 9 por UUID interno. `POST /prompt` com `{"prompt":graph,"client_id":uuid}`. Persistir job antes e `prompt_id` logo após retorno. Exibir erros por nó. Em resultado incerto após envio, reconciliar histórico ou pedir retomada explícita. Não reenviar silenciosamente.
4. Consultar `GET /history/{prompt_id}` de 1 a 5 s, por até 10 min configuráveis. Distinguir fila, ausência transitória, erro de execução e conclusão. Ler `outputs["9"].images` da entrada correta, exigir `type=output`. Baixar por `GET /view` com parâmetros codificados filename, subfolder e type. Validar limites, formato, dimensões, decodificação e hash dos bytes. Manter imagem original intacta e preview derivada. Não usar o caminho informado pelo servidor para gravar no disco.
5. Cancelar a espera local, indicar se a execução remota ainda pode terminar, ignorar retorno tardio para promoção. Não interromper toda a fila de uma máquina compartilhada. Se o app reabrir, reconciliar pelo ID persistido.
6. Gravar provedor, versão se disponível, checkpoint, hash do grafo final, prompt original e efetivo, exclusões, seed, resolução, parâmetros, custo conhecido ou desconhecido, duração, data e origem. Seed sozinha não garante igualdade bit a bit.

`python tools/comfy_probe.py` valida o template sem rede. `python tools/comfy_probe.py --probe` faz inventário local. `python tools/comfy_probe.py --generate --checkpoint "NOME_EXATO" --out "reports/concept-probe"` enfileira uma imagem real e guarda evidência em pasta nova. Use somente em instalação local autorizada. O diagnóstico é auxiliar. Testar o mesmo fluxo pelo aplicativo com clique e reabertura.

## 3. Continuidade sem serviço e extensão

O modo local sem modelo deve oferecer “Importar referência” e “Esboço geométrico”, ambos explicitamente identificados. Para esboço, interpretar termos limitados de forma, largura, cor e material, exibir parâmetros editáveis, desenhar perfis em Canvas e salvar PNG. Não interpretar markup fornecido pelo usuário. Se o usuário pedir algo fora do vocabulário, indicar o limite. Esboço e importação permitem testar o restante do fluxo. **Nenhum satisfaz o teste de geração por IA.**

P1 opcional · adaptador OpenAI Images em Rust, somente após escolha explícita de provedor, modelo, custo e dados enviados. Para modelo compatível com retorno base64, `POST https://api.openai.com/v1/images/generations` com Bearer do cofre local e JSON contendo model, prompt e n=1. Verificar modelo, limites e formato atual, decodificar `data[0].b64_json` com teto de bytes. Tratar 401, 429, recusas e resultado incerto sem duplicar cobrança. Não herdar autenticação de outra aplicação. Ver imgdocs0–1.

## 4. Passagem obrigatória

Aprovar congela a imagem escolhida, parâmetros de câmera, escala conhecida, marcos, valores inferidos destacados, cores sRGB, materiais, invariantes, direitos declarados e orçamento. Calcular hash SHA-256 dos bytes e do registro serializado de forma estável. O Gestor cria tarefa referenciando esse ID. Confirmar ambos os hashes na leitura em Modelagem. Perda de arquivo, revisão nova ou mudança de conteúdo bloqueia o lançamento com motivo e ação de recuperação.

[Exemplo de ficha](../examples/handoff.json) usa quadro virtual quadrado para testar a matemática. Com 800 px de altura e 510 px de vão, a escala é 0,2 mm/px e o vão é 102 mm. Uma segunda ficha com X das pontas em 0,2144 e 0,7856 produz 114,24 mm. O aplicativo deve usar as dimensões intrínsecas da imagem real com correção de letterbox, zoom e pan. Permitir ajuste numérico e desfazer. Mostrar anterior e nova medida antes de confirmar. A imagem alimenta de fato a geometria por meio dessas marcações e a superfície pelas amostras de cor. Registrar no resultado qual valor veio de onde.
