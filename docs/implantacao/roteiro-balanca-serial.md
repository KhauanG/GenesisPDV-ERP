# Roteiro manual da balança serial no caixa (F3-B22, D129)

Para **quando a loja tiver uma balança ligada ao caixa**. Hoje a loja **não tem** (D129, 30/11/2026): o PDV sai com a
balança **desligada** e o caixa continua no peso digitado (com a permissão) e na etiqueta de balança. Nada deste roteiro
precisa ser feito antes disso.

O que a sessão do Claude conferiu sem balança de verdade (o "coberto na sessão"): os protocolos Toledo P03 (o padrão),
Filizola, Urano, Elgin DP e ENQ genérico com uma **porta simulada** (o pedido ENQ, a resposta em pedaços, o lixo antes,
a porta ausente, ocupada, sem resposta e fora do protocolo), a pesagem (2 leituras iguais, o peso instável até o tempo
de espera, o mínimo, o negativo, a sobrecarga, a falha que cai no peso digitado) e as telas do caixa e da Central com a
**balança simulada** (testes `BalancaSerialTests` e `BalancaSerialTelasTests` do PDV). O que só a balança de verdade
mostra (o "coberto neste roteiro"): o cabo, a porta COM do Windows, a velocidade e a paridade que o modelo usa, e se a
balança responde mesmo ao protocolo escolhido. Vale a partir do PDV **0.14.0** (release R3), com a nuvem que anuncia a
onda R3.

## Antes de começar

- Um produto de teste **pesável**: no ERP › Produtos, unidade **KG** (fracionável) e **Balança: Tipo = Peso**, com preço
  (ex.: "QUEIJO TESTE KG", R$ 39,90). Um peso conhecido para pôr no prato (ex.: um pacote de 1 kg fechado).
- O manual da balança à mão: o **protocolo** (na Toledo Prix, "P03"; muitas balanças de outras marcas têm uma opção que
  emula a Toledo), a **velocidade** (quase sempre 9600), a **paridade** e os **bits** (quase sempre "nenhuma" e 8), e o
  **modo de envio**: a balança tem de responder **só quando o caixa pede** (o ENQ, às vezes chamado "por solicitação" ou
  "sob comando"), e **não** no envio contínuo (que manda o peso o tempo todo, sem pedido). No envio contínuo o caixa pode
  pegar um pedaço do peso no meio do caminho: na Toledo e na Filizola ele é descartado; nas outras marcas o pedaço curto
  aparece como "fora do protocolo", mas o pedaço com o mesmo formato do peso (`2,345` do fim de `12,345`) não se
  distingue de um peso de verdade, por isso o envio contínuo fica desligado em todas.
- O cabo serial (ou o adaptador USB-serial com o driver instalado no Windows: ele cria uma porta **COMx**; veja o
  número no Gerenciador de Dispositivos › Portas (COM e LPT)).
- Alguém com a permissão de configurar o terminal (o dono ou o Encarregado) e um operador **sem** a permissão de digitar
  o peso (o perfil "Operador de caixa").

## Passo a passo (anote o resultado de cada número)

1. Ligue a balança no cabo do caixa e espere ela zerar (visor em 0,000 com o prato vazio).
2. No caixa: **⚙ Central do PDV › 3 Impressora e gaveta** (pelo login, `Ctrl+Alt+C`, ou pela venda com o caixa livre,
   `F11` › 8). Na parte **Balança do caixa**, escolha o modelo (ex.: **Toledo (Prix 3/4)**). O protocolo muda sozinho
   para o do modelo; troque só se a balança for de outra marca que emula outro protocolo.
3. Digite a porta (ex.: **COM3**; a lista "Portas encontradas" logo abaixo ajuda), a velocidade (**9600**), a paridade
   e os bits do manual. Deixe o tempo de espera em **2000** ms e o peso mínimo em **0,010** kg.
4. Com o prato **vazio**, aperte **F4 Ler peso**. Esperado: depois do tempo de espera (uns 2 segundos, em que o caixa
   espera o produto chegar ao prato), "Peso igual ou abaixo do mínimo (0,010 kg)…". Se aparecer
   "Sem comunicação com a balança…", confira a porta, o cabo e a velocidade; "…fora do protocolo…" quer dizer que a
   balança respondeu, mas em outro protocolo, velocidade ou paridade.
5. Ponha o peso conhecido no prato, espere o visor parar e aperte **F4**. Esperado: "Peso lido: 1,000 kg (estável)…"
   (o mesmo número do visor).
6. Aperte **F4** com o prato ainda balançando (toque nele). Esperado: o peso estável depois que parar, ou "Peso instável…"
   se não parar dentro do tempo de espera.
7. Aperte **F2 Salvar**. Esperado: "Configuração salva. … Balança: faça o teste (F4)…". Feche a Central (`Esc`).
8. Abra o caixa com o **operador sem a permissão de digitar o peso** e bipe (ou digite o código de) o produto de teste
   **sem quantidade**. Esperado: a janela "Balança ─ QUEIJO TESTE KG" com "Coloque o produto na balança… lendo o peso";
   com o peso no prato, o item entra sozinho com o peso do visor e a mensagem "…incluído: 1,000 KG (balança)", **sem
   pedir o PIN do supervisor**.
9. Bipe o produto de novo com o **prato vazio** e ponha o peso logo em seguida (em menos de 2 segundos). Esperado: o
   item entra sozinho, sem tecla. Bipe de novo com o prato vazio e espere: depois de uns 2 segundos, a mensagem do
   mínimo na janela; ponha o peso e tecle **Enter**: o item entra. Bipe mais uma vez e tecle **Esc**: nada entra.
10. Tire o cabo da balança (ou desligue a balança) e bipe o produto. Esperado: em até uns 2 segundos a janela muda para
    "Peso (kg)" com o aviso de que a balança não respondeu (ou está sem comunicação, sem o adaptador USB); digite 0,750 e
    tecle Enter: o caixa pede o **PIN do supervisor** (peso digitado), como sem balança. Religue o cabo.
11. Digite **0,750\*** e o código do produto. Esperado: é peso digitado (pede o supervisor), mesmo com a balança ligada.
12. Feche a venda em dinheiro. No ERP › Vendas, abra a venda: os itens pesados na balança **não** têm a marca "Peso
    digitado"; o do passo 10 e o do passo 11 têm.
13. Volte à Central › 3 e confira que a configuração ficou gravada (o modelo e a porta). Na Central › 6 Histórico de uso,
    a alteração da configuração do terminal mostra a balança antes ("nenhuma") e depois.

## Registro

Anote a data, o modelo e o protocolo da balança, a porta, a velocidade, a paridade e os bits que funcionaram, e o
resultado de cada passo (ok / o que apareceu), e se a balança ficou no modo "responde só ao pedido". Um passo que falhou não é "coberto": mande o resultado anotado para a
sessão do Claude, sem foto de dado de cliente e sem senha.

| Coberto na sessão (porta simulada e balança simulada) | Coberto neste roteiro (balança de verdade) | Não coberto |
|---|---|---|
| Protocolos, enquadramento, falhas, pesagem, telas do caixa e da Central, gravação e auditoria | Cabo, porta COM, parâmetros do modelo, leitura real, queda no peso digitado | Outros modelos que a loja não tiver |
