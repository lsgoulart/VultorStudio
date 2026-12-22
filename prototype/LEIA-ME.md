# VultorStudio · Referência de interface

Versão para revisão visual. O pacote contém o protótipo navegável em português e seus recursos locais. A aprovação do diretor e a especificação do MVP virão em uma etapa posterior.

## Como revisar

Extraia a pasta inteira e abra index.html. Para testar as permissões do microfone e compartilhar o estado entre as entradas HTML, sirva a pasta em localhost. Um exemplo com Python no Windows é executar `py -m http.server 8000 --bind 127.0.0.1` nessa pasta e acessar http://127.0.0.1:8000/ no navegador.

| Entrada | Experiência |
| --- | --- |
| index.html | Mapa do estúdio, navegação completa e 14 departamentos |
| mvp.html | Recorte com Gestor, Modelagem 3D, QA e entrega atual |
| gestor.html | Conversa, arquivos, voz e menções |
| modelagem.html | Escala, orientação da prévia e envio ao QA |
| qualidade.html | Validações, falha simulada, correção e histórico |
| comparador.html | Base e candidata, ajustes e aprovação |

Em MVP, escolha **Testar pedido** e envie a mensagem sugerida. Abra o cartão da resposta. Em **Detalhar validação**, simule uma falha e tente aprovar. Selecione **Corrigir e revalidar** e retorne ao comparador. Para restaurar a demonstração, abra seu perfil no rodapé da barra lateral e escolha **Restaurar este projeto**.

## Organização dos arquivos

Os HTMLs são entradas para a mesma interface. O atributo data-start define a tela inicial. Mantenha os scripts clássicos na ordem indicada. O conteúdo das telas é gerado no navegador.

- app.js contém a navegação, dados dos dois projetos, biblioteca, produção e controles reutilizados.
- studio.js contém factory, nodeCard, directory, workspace routing, estados e conexões do mapa.
- areas.js contém modelArea, qaArea, compareAsset e as visões específicas dos demais departamentos.
- gestor.js contém drawComposer, submitMessage, produceSample, gravação e anexos locais.
- style.css e studio.css contêm os estilos comuns, a composição responsiva, o mapa, as áreas e a conversa.
- Arquivos WebP representam as artes ilustrativas. As fontes Inter estão acompanhadas da licença OFL.txt.

## Limites desta versão

A interface usa dados de demonstração locais. As respostas do gestor são regras de interface. A simulação de escala modifica imagens 2D. Os testes de QA e as medidas são fictícios. O pacote não inicializa provedores, não executa o Blender e não contém modelos 3D. Voz grava um clipe de áudio com permissão do navegador. Não há transcrição. Mensagens e arquivos ficam no armazenamento do navegador quando disponível.

A tela completa mostra possibilidades futuras. Use mvp.html como referência do primeiro recorte. Não interprete o catálogo das outras áreas, a voz ou o marketplace como requisitos já aprovados para a primeira implementação.
