/**
 * Catálogo de chaves de `configuracoes` (MD 3.1.2): tipo (`zod`), padrão, se aceita sobreposição por loja, se desce ao
 * PDV e se é segredo. Só existem linhas no banco para valores diferentes do padrão; valor efetivo =
 * loja ?? empresa ?? (chaves "UF": `parametros_fiscais_uf` vigente da UF da loja) ?? padrão daqui.
 *
 * Fase 1A: grupos `geral`, `estoque`, `pdv`, `fiscal`, `tributacao`, `financeiro`, `vendas` e `erp`; Fase 2: `produtos` e
 * `notas_entrada`.
 * As integrações (`integracoes.*`) e a ordem de serviço (`os.*`) entram com as fases que as usam.
 */
import { z } from 'zod';
import {
  CHAVE_TOLERANCIA_CONFERENCIA_ITEM,
  CHAVE_TOLERANCIA_CONFERENCIA_TOTAL,
  TOLERANCIA_CONFERENCIA_ITEM_PADRAO,
  TOLERANCIA_CONFERENCIA_TOTAL_PADRAO,
} from './conferencia.js';
import { REGIMES_FISCAIS } from './enums.js';
import type { TipoFormaPagamento } from './formas-pagamento.js';
import { CHAVE_ASSINATURA_INVALIDA, MODOS_ASSINATURA_INVALIDA } from './notas-entrada.js';
import {
  CHAVE_COMPRA_ATUALIZA_PRECO_CUSTO,
  CHAVE_LOTE_BAIXA_SEM_INFORMAR,
  MODOS_COMPRA_ATUALIZA_PRECO_CUSTO,
  MODOS_LOTE_BAIXA_SEM_INFORMAR,
} from './estoque.js';
import { BASES_CUSTO_MARGEM, CHAVE_CUSTO_BASE_MARGEM } from './precos.js';
import { CHAVES_TIPO_PRODUTO, VERSAO_PDV_GUARDA_VARIACOES } from './produtos.js';
import { NUMERO_VENDA_MAXIMO } from './sync/contratos.js';
import { CHAVE_TRANSFERENCIA_ALERTA_DIAS, TRANSFERENCIA_ALERTA_DIAS_PADRAO } from './transferencias.js';

export interface DefinicaoConfiguracao {
  chave: string;
  tipo: z.ZodType;
  /** Padrão do catálogo (`null` = sem valor). */
  padrao: unknown;
  /** Aceita sobreposição por loja. */
  loja: boolean;
  /** Desce ao PDV no fluxo `configuracao` (escopo empresa ou a loja do terminal). */
  pdv: boolean;
  /** Valor em `valor_cifrado` (nunca volta ao navegador nem desce em claro). */
  segredo?: boolean;
  /** Padrão vem da coluna de `parametros_fiscais_uf` da UF da loja (o `padrao` acima é só fallback). */
  padraoUf?: string;
}

const bool = z.boolean();
const inteiro = (min = 0, max = 1_000_000) => z.number().int().min(min).max(max);
const dinheiro = z.string().regex(/^\d{1,13}(\.\d{1,2})?$/);
const percentual = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);
const uuid = z.uuid();
const texto = (max: number) => z.string().max(max);
const hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const umDe = <T extends readonly [string, ...string[]]>(valores: T) => z.enum(valores);

type Linha = [
  chave: string,
  tipo: z.ZodType,
  padrao: unknown,
  opcoes?: { loja?: boolean; pdv?: boolean; segredo?: boolean; padraoUf?: string },
];

/** F4-Q6 (D299): a integração automática do financeiro ligada (empresa; não se desliga depois). */
export const CHAVE_INTEGRACAO_LIGADA = 'financeiro.integracao_ligada';

/**
 * As chaves que ficam fixas depois de ligada a integração (Padrões do plano da Fase 4, "Chaves congeladas"; F4-B6): o
 * retroativo (F4-B19) e o modo conferir refazem o financeiro do passado com elas, e trocá-las depois daria contas
 * diferentes das que a integração online gerou. A API recusa a troca com 422 (`CODIGO_CHAVE_CONGELADA`).
 */
export const CHAVES_CONGELADAS_INTEGRACAO: readonly string[] = [
  'financeiro.consolidar_vendas_quitadas',
  'financeiro.lanca_quebra_automatica',
];

/** Código de `detalhes.codigo` do 422 da chave congelada (`detalhes.chaves` = as chaves recusadas). */
export const CODIGO_CHAVE_CONGELADA = 'CHAVE_CONGELADA_INTEGRACAO';

/** Código de `detalhes.codigo` do 422 de quem tenta desligar a integração ligada (F4-B15b; F4-Q6 = D299). */
export const CODIGO_INTEGRACAO_NAO_DESLIGA = 'INTEGRACAO_NAO_DESLIGA';

/** A conta corrente de destino da sangria (F4-Q3 = D296; ERP 9.7, 14.10): o tipo de campo "conta corrente" do ERP. */
export const CHAVE_CONTA_DESTINO_SANGRIA = 'financeiro.conta_destino_sangria';

const LP = { loja: true, pdv: true } as const;
const SO_PDV = { pdv: true } as const;

const LINHAS: Linha[] = [
  // Geral
  ['geral.ativa', bool, true, SO_PDV],
  ['geral.logotipo_arquivo_id', uuid, null, SO_PDV],
  ['geral.banner_arquivo_id', uuid, null, SO_PDV],
  ['geral.altera_preco_produto_erp', bool, true],
  ['geral.produto_usa_fornecedores', bool, false],
  ['geral.utiliza_servico_avulso', bool, false, LP],
  ['geral.margem_lucro_pct', percentual, '0'],
  ['geral.tipo_balanca', umDe(['peso', 'valor']), 'valor', LP],
  ['geral.balanca_prefixo', z.string().regex(/^[0-9]$/), '2', LP],
  ['geral.balanca_tamanho_codigo', inteiro(4, 6), 5, LP],
  ['geral.balanca_tamanho_valor', inteiro(5, 6), 6, LP],
  ['geral.ean_duplicado', umDe(['bloquear', 'avisar']), 'bloquear'],
  ['geral.sessao_inatividade_min', inteiro(15, 480), 60],
  ['geral.permite_acesso_suporte', bool, true],
  // D7 (dono, 31/10/2026): corte às 05:00 na empresa, ajustável por loja.
  ['geral.dia_operacional_hora_corte', hora, '05:00', LP],
  // Produtos. F2-B1 (D43, decidida pelo dono: complementos sim, variações não): criar "Com variações"/"Com
  // complementos" exige a chave (`CHAVES_TIPO_PRODUTO`). A de complementos nasce ligada desde o F2-B51 (o modal
  // Complementos; o caixa continua vendendo sem eles até a Fase 3) e a de variações fica desligada (a grade, F2-B49,
  // saiu do escopo).
  ['produtos.variacoes_habilitadas', bool, false],
  ['produtos.complementos_habilitados', bool, true],
  // F2-B16 (F2-Q8 = D49, decidida pelo dono: "bem maleável"): o custo base do markup ⇄ preço da compra.
  [CHAVE_CUSTO_BASE_MARGEM, umDe(BASES_CUSTO_MARGEM), 'preco_custo'],
  // Estoque
  ['estoque.permite_negativo_erp', bool, false],
  ['estoque.transferencia_recebimento_automatico', bool, false],
  // F2-B25 (F2-Q11 = D52, decidida pelo dono em 06/11/2026): a sugestão de reposição da transferência sobe ao fardo ou
  // à caixa fechada (a embalagem de compra de maior fator), sem passar do saldo da origem; desligada, sai em unidades.
  ['estoque.reposicao_arredonda_embalagem', bool, true],
  // F2-B26 (padrão aplicado sem pergunta, plano da Fase 2): a transferência em trânsito ou com divergência sem tratar há
  // mais destes dias gera o alerta `TRANSFERENCIA_PARADA`.
  [CHAVE_TRANSFERENCIA_ALERTA_DIAS, inteiro(1, 365), TRANSFERENCIA_ALERTA_DIAS_PADRAO],
  ['estoque.custo_inclui_st', bool, true],
  ['estoque.custo_inclui_ipi', bool, true],
  ['estoque.custo_inclui_frete', bool, true],
  ['estoque.custo_abate_creditos', bool, false],
  // F2-B15 (F2-Q8 = D49, decidida pelo dono): a compra não sobrescreve o preço de custo manual sem confirmação.
  [CHAVE_COMPRA_ATUALIZA_PRECO_CUSTO, umDe(MODOS_COMPRA_ATUALIZA_PRECO_CUSTO), 'perguntar'],
  // F2-B6 (F2-Q7 = D48, decidida pelo dono em 05/11/2026): a saída sem lote (venda do PDV, acerto) de produto com
  // saldo de lote no estoque é dividida por lote em FEFO; 'nao_baixar' deixa o saldo por lote só com o que informa
  // o lote. Os modos são os de `MODOS_LOTE_BAIXA_SEM_INFORMAR`, a mesma lista do tipo que o motor lê.
  [CHAVE_LOTE_BAIXA_SEM_INFORMAR, umDe(MODOS_LOTE_BAIXA_SEM_INFORMAR), 'fefo'],
  // F2-B11 (F2-Q6 = D47, decidida pelo dono em 05/11/2026, ajustável): tolerância do relatório de conferência do "Definir", em %
  // do valor contado a custo (total) e do saldo do sistema do próprio item (item). Por loja: o CD e cada loja podem
  // ter o seu limite (o estoque sem loja usa o da empresa).
  [CHAVE_TOLERANCIA_CONFERENCIA_TOTAL, percentual, TOLERANCIA_CONFERENCIA_TOTAL_PADRAO, { loja: true }],
  [CHAVE_TOLERANCIA_CONFERENCIA_ITEM, percentual, TOLERANCIA_CONFERENCIA_ITEM_PADRAO, { loja: true }],
  // NF-e de entrada. F2-B18 (F2-Q9 = D50, decidida pelo dono em 05/11/2026): a assinatura do XML que não confere só
  // avisa, e quem importa confirma; 'recusar' recusa a nota e 'nao_conferir' nem confere.
  [CHAVE_ASSINATURA_INVALIDA, umDe(MODOS_ASSINATURA_INVALIDA), 'avisar'],
  // PDV
  ['pdv.exibe_cardapio_interno', bool, false, LP],
  ['pdv.exibe_estoque_busca', bool, true, LP],
  // F3-B12: as faixas destas seis passam a ser as da ERP 9.3.1 (eram mais largas). O valor já gravado fora da faixa
  // não é recusado nem apagado, mas não vale: o efetivo cai no nível seguinte (a loja na empresa, a empresa no
  // padrão; `valorGravadoValido`) e o ERP avisa.
  ['pdv.dias_validade_cupom_troca', inteiro(0, 365), 30, LP],
  ['pdv.fonte_lista', inteiro(10, 32), 14, LP],
  ['pdv.fonte_total', inteiro(20, 72), 36, LP],
  ['pdv.fonte_codigo', inteiro(10, 40), 20, LP],
  ['pdv.usa_pinpad_virtual', bool, false, LP],
  ['pdv.desmembra_produto_kit', bool, false, LP],
  ['pdv.solicita_abertura_caixa', bool, true, LP],
  ['pdv.resumo_diario_modo', umDe(['intervalo_dias', 'horario']), 'intervalo_dias', LP],
  ['pdv.comandas_numeracao_automatica', bool, false, LP],
  ['pdv.usa_preco_volume', bool, false, LP],
  ['pdv.vale_compra_validade_dias', inteiro(1, 730), 90, SO_PDV],
  ['pdv.imprime_cupom_troca', bool, false, LP],
  ['pdv.bloqueia_venda_sem_estoque', bool, false, LP],
  ['pdv.limite_valor_venda', dinheiro, null, LP],
  ['pdv.aviso_vencimento', bool, false, LP],
  ['pdv.aviso_vencimento_dias', inteiro(1, 365), 30, LP],
  ['pdv.limite_venda_em_aberto', inteiro(0, 1000), null, LP],
  ['pdv.imprime_sangria_automaticamente', bool, true, LP],
  ['pdv.valor_limite_sangria', dinheiro, null, LP],
  ['pdv.exibe_foto_produto', bool, false, LP],
  // F2-B34 (F2-Q2 = D44, decidida pelo dono em 05/11/2026): o caixa recusa o código de uma variação e o pai "Com
  // variações" com variação ativa, em vez de vender com o preço e o saldo do pai; o pai sem variação continua vendendo.
  // Escrita por extenso (= `CHAVE_RECUSA_PRODUTO_COM_VARIACOES`): o teste do PDV confere o padrão por esta linha.
  ['pdv.recusa_produto_com_variacoes', bool, true, LP],
  // F2-B35 (F2-Q12 = D53; sem resposta explícita do dono, vale a recomendação): o F4 "Outras lojas" da pesquisa F2
  // consulta online o saldo vendável das lojas reais e do CD (sem a loja de treino), liberado a qualquer operador; só
  // quantidades, nunca o custo. Desligada na loja, o caixa nem consulta e a API recusa (`GET /sync/consultas/…`).
  // Escrita por extenso (= `CHAVE_CONSULTA_OUTRAS_LOJAS`): o teste do PDV confere o padrão por esta linha.
  ['pdv.consulta_outras_lojas', bool, true, LP],
  ['pdv.usa_pdv', bool, true, LP],
  ['pdv.orcamento_pdv', bool, false, LP],
  ['pdv.altera_preco_pdv', bool, false, LP],
  ['pdv.pedido_pdv', bool, false, LP],
  ['pdv.agrupa_produtos', bool, false, LP],
  ['pdv.solicita_vendedor_comanda', bool, false, LP],
  ['pdv.forca_escolha_vendedor', bool, false, LP],
  ['pdv.solicita_vendedor_finalizacao', bool, false, LP],
  ['pdv.atendente_ao_inves_vendedor', bool, false, LP],
  ['pdv.taxa_servico_pct', percentual, '0', LP],
  ['pdv.taxa_servico_no_balcao', bool, false, LP],
  ['pdv.taxa_servico_no_documento_fiscal', bool, false, LP],
  // O20 (dono, 31/10/2026): o caixa não pede confirmação de maioridade (`vendas.idade_confirmada_por_id` fica nulo).
  ['pdv.confirmacao_idade', umDe(['por_venda', 'por_item', 'desligado']), 'desligado', LP],
  // Fase 3, F3-B34 (ERP 8.8; PDV 11.4): o caixa aplica as promoções cadastradas (o motor do F3-B35 e B36, na R4). Nasce
  // desligada e com a trava dura do F3-B12. Escrita por extenso (= `CHAVE_PROMOCOES`), como as outras.
  ['pdv.promocoes', bool, false, LP],
  ['pdv.vasilhame_comodato', bool, false, LP],
  // Fase 3, F3-B3 (D84, a recomendação da F3-Q13): cascos em comodato por cliente que o operador com
  // `pdv.vasilhame.comodato` empresta sozinho (o saldo do cliente depois do empréstimo); acima, o supervisor libera
  // (liberação `comodato`); 0 = todo empréstimo pede o supervisor. Só vale com `pdv.vasilhame_comodato` ligada (F3-B40).
  ['pdv.vasilhame_comodato_max_por_cliente', inteiro(0, 9999), 6, LP],
  // Decisão do dono (D29, 31/10/2026): o cancelamento da venda devolve ao cliente os vazios que ele trouxe.
  ['pdv.cancelamento_devolve_vazios', bool, true, LP],
  ['pdv.pix_manual_exige_supervisor', bool, true, LP],
  // C11c (D38, decidida pelo dono): o desconto pelo valor do casco (F11 › V) acima deste crédito por
  // venda pede o supervisor; 0 = sem teto (só a permissão `pdv.venda.desconto_total`).
  ['pdv.desconto_cascos_max_sem_supervisor', dinheiro, '50.00', LP],
  ['pdv.fechamento_cego', bool, true, LP],
  ['pdv.tolerancia_diferenca_caixa', dinheiro, '0.00', LP],
  // O3 (dono, 31/10/2026): o operador conta às cegas, não reconta e ninguém vê Calculado × Contado no PDV (só o
  // gerente, no ERP). `pdv.fechamento_mostra_conferencia` ligada volta ao fluxo da PDV 21.2 (conferência e recontagem).
  ['pdv.permite_recontagem', bool, false, LP],
  ['pdv.fechamento_mostra_conferencia', bool, false, LP],
  ['pdv.fechamento_eletronico_automatico', bool, true, LP],
  ['pdv.imprime_calculado_no_fechamento', bool, false, LP],
  ['pdv.sangria_limitada_ao_saldo', bool, true, LP],
  ['pdv.sangria_exige_senha_quem_retira', bool, false, LP],
  // O18 (dono, 31/10/2026): sem limite — o caixa nunca trava por falta de internet (o ERP alerta o terminal sem contato).
  ['pdv.dias_max_offline', inteiro(1, 60), null, LP],
  ['pdv.bloqueio_estoque_offline', bool, false, LP],
  ['pdv.crediario_exige_online', bool, false, LP],
  ['pdv.crediario_exige_senha_cliente', bool, false, LP],
  ['pdv.vale_exige_online', bool, false, LP],
  ['pdv.vale_exige_cliente_acima', dinheiro, '0.00', LP],
  // Fase 3, F3-B3 (D96, a recomendação da F3-Q25): o vale sai com um código de conferência de 4 dígitos aleatórios
  // (a nuvem guarda só o resumo, `vales.conferencia_hash`) e o uso pede os 4 dígitos além do código lido; Não = só o
  // código. O formato do resumo e a conferência no caixa são do F3-B41 e do F3-B46.
  ['pdv.vale_exige_conferencia', bool, true, LP],
  ['pdv.troca_kit_parcial', bool, false, LP],
  ['pdv.devolucao_emite_nfe_entrada', bool, false, LP],
  ['pdv.delivery_emite_nota_na_saida', bool, true, LP],
  ['pdv.pix_validade_s', inteiro(60, 86_400), 300, LP],
  ['pdv.primeiro_vencimento_dias', inteiro(1, 365), 30, LP],
  // O8 (dono, 31/10/2026): o fluxo padrão não pergunta nada; CPF na nota e cliente só pelo F5, quando o cliente pedir.
  ['pdv.pergunta_cpf_na_finalizacao', bool, false, LP],
  ['pdv.horas_alerta_sessao', inteiro(1, 720), 24, LP],
  ['pdv.bloqueia_sessao_dia_anterior', bool, false, LP],
  ['pdv.cancelar_item_exige_supervisor', bool, false, LP],
  ['pdv.limite_preco_digitado', dinheiro, '9999.99', LP],
  ['pdv.troco_maximo', dinheiro, '500.00', LP],
  ['pdv.exige_impressao_danfe', bool, true, LP],
  ['pdv.imprime_qr_pix', bool, false, LP],
  ['pdv.limite_padrao_cliente_pdv', dinheiro, '0.00', LP],
  ['pdv.imprime_itens_cancelados', bool, false, LP],
  ['pdv.permite_pin_curto', bool, false, LP],
  ['pdv.login_aceita_senha_erp', bool, false, LP],
  ['pdv.pessoas_meses_relevancia', inteiro(1, 120), 12, LP],
  ['pdv.mobile.usa_comanda', bool, false, LP],
  ['pdv.mobile.usa_pedido', bool, false, LP],
  ['pdv.mobile.imprime_pelo_mobile', bool, false, LP],
  ['pdv.mobile.abertura', bool, false, LP],
  ['pdv.mobile.reforco', bool, false, LP],
  ['pdv.mobile.sangria', bool, false, LP],
  ['pdv.pesquisa_satisfacao_url_imagem', z.url().max(500), null, LP],
  // ERP
  ['erp.email_produtos_vencendo', bool, false, { loja: true }],
  ['erp.dias_produtos_vencendo', inteiro(1, 3650), 30, { loja: true }],
  ['erp.email_destino_vencendo', z.email().max(254), null, { loja: true }],
  // Fiscal (as colunas próprias de `lojas` — regime, série, ambiente — sobrepõem por loja)
  ['fiscal.regime', umDe(REGIMES_FISCAIS), 'simples_nacional', SO_PDV],
  ['fiscal.nfe_serie', inteiro(1, 889), 1],
  ['fiscal.inf_adic_contribuinte', texto(2000), null, LP],
  ['fiscal.inf_adic_fisco', texto(2000), null, LP],
  ['fiscal.ambiente', umDe(['producao', 'homologacao']), 'homologacao', SO_PDV],
  [
    'fiscal.prazo_transmissao_contingencia_h',
    inteiro(1, 720),
    24,
    { ...LP, padraoUf: 'prazo_transmissao_contingencia_h' },
  ],
  ['fiscal.inutilizacao_prazo_dia', inteiro(1, 28), 10, { ...LP, padraoUf: 'inutilizacao_prazo_dia' }],
  ['fiscal.exige_st_retido_nfce', bool, false, { ...LP, padraoUf: 'exige_st_retido_nfce' }],
  [
    'fiscal.st_retido_criterio',
    umDe(['ultima_entrada', 'media_ponderada']),
    'ultima_entrada',
    { loja: true },
  ],
  ['fiscal.taxa_entrega_como', umDe(['vfrete', 'outro']), 'vfrete', LP],
  ['fiscal.danfe_modo', umDe(['completo', 'resumido', 'eletronico_se_solicitado']), 'completo', LP],
  ['fiscal.intervalo_status_sefaz_s', inteiro(60, 3600), 300, LP],
  ['fiscal.atacado_como', umDe(['preco_unitario', 'desconto_item']), 'preco_unitario', LP],
  ['fiscal.servico_no_pdv', umDe(['bloquear', 'documento_separado']), 'bloquear', LP],
  ['fiscal.exige_vinculacao_pagamento', bool, false, { ...LP, padraoUf: 'exige_vinculacao_pagamento' }],
  // Tributação (padrões do cadastro do produto; o NCM padrão só pré-preenche, nunca vai para a nota)
  ['tributacao.ncm_padrao', z.string().regex(/^[0-9]{8}$/), null],
  ['tributacao.lei_transparencia_pct', percentual, null, SO_PDV],
  ['tributacao.icms_situacao', z.string().regex(/^[0-9]{2,3}$/), '102', SO_PDV],
  ['tributacao.icms_origem', z.string().regex(/^[0-8]$/), '0', SO_PDV],
  ['tributacao.icms_modalidade_bc', z.string().regex(/^[0-3]$/), '3', SO_PDV],
  ['tributacao.icms_modalidade_bcst', z.string().regex(/^[0-6]$/), null, SO_PDV],
  ['tributacao.icms_aliquota', percentual, '0', SO_PDV],
  ['tributacao.icms_credito_pct', percentual, '0', SO_PDV],
  ['tributacao.pis_situacao', z.string().regex(/^[0-9]{2}$/), '49', SO_PDV],
  ['tributacao.pis_aliquota', percentual, '0', SO_PDV],
  ['tributacao.cofins_situacao', z.string().regex(/^[0-9]{2}$/), '49', SO_PDV],
  ['tributacao.cofins_aliquota', percentual, '0', SO_PDV],
  // Financeiro
  ['financeiro.gera_boleto_automaticamente', bool, false, SO_PDV],
  // F4-B6 (Padrões do plano da Fase 4, "Chaves congeladas"): as duas ficam fixas depois de ligada a integração
  // (`CHAVES_CONGELADAS_INTEGRACAO`), para o retroativo e o "conferir" refazerem o mesmo financeiro.
  ['financeiro.consolidar_vendas_quitadas', umDe(['por_sessao', 'por_venda']), 'por_sessao'],
  ['financeiro.lanca_quebra_automatica', bool, false],
  // F4-Q6 (D299): a integração automática do financeiro começa quando o dono a liga e não se desliga depois. Entrou no
  // catálogo no F4-B6 para o congelamento das duas de cima; desde o F4-B15b desce ao caixa (o PDV da Fase 4 lê dela se
  // a venda gera contas) e o PUT de Configurações a liga com `configuracoes.editar` e `contas_receber.criar`, só na
  // empresa, e recusa desligar (o botão com o checklist e o retroativo é do F4-B19).
  [CHAVE_INTEGRACAO_LIGADA, bool, false, SO_PDV],
  ['financeiro.juros_mes_pct', percentual, '0', SO_PDV],
  // F4-B6 (ERP 9.7; MD 3.1.2; CDC, art. 52, § 1º): até 2,0000 % (o regex de antes aceitava 2,9999; o valor gravado
  // acima de 2 já foi corrigido pelo passo de dados da 0036).
  ['financeiro.multa_pct', z.string().regex(/^(0|1)(\.\d{1,4})?$|^2(\.0{1,4})?$/), '0', SO_PDV],
  // F4-B6: a conta corrente ativa da loja (ou sem loja) para onde vai a sangria (F4-Q3 = D296); na empresa, só uma
  // conta sem loja. A API confere ao gravar (`conferirContaDestinoSangria`).
  ['financeiro.conta_destino_sangria', uuid, null, { loja: true }],
  ['financeiro.limite_credito_padrao', dinheiro, '0.00', SO_PDV],
  ['financeiro.dias_bloqueio_atraso', inteiro(0, 3650), 30, SO_PDV],
  // Vendas
  ['vendas.gera_datas_parcelamento', bool, true, SO_PDV],
  ['vendas.usa_remessa', bool, false],
  ['vendas.usa_recibo', bool, true, SO_PDV],
  ['vendas.titulo_recibo', texto(60), 'COMPROVANTE DE VENDA', LP],
  ['vendas.quatro_casas_decimais', bool, false, SO_PDV],
  ['vendas.exige_tipo_frete', bool, false],
  ['vendas.valida_estoque', bool, false, SO_PDV],
  ['vendas.solicita_id_orcamento', bool, false, SO_PDV],
  ['vendas.numeracao_propria', bool, false],
  ['vendas.permite_produtos_iguais', bool, true],
  ['vendas.bloqueia_pf_fora_estado', bool, false],
  ['vendas.valida_volumes_nfe', bool, false],
  ['vendas.vale_frase_bloqueio', texto(500), null, SO_PDV],
  ['vendas.vale_rodape', texto(500), null, SO_PDV],
];

export const CONFIGURACOES: readonly DefinicaoConfiguracao[] = LINHAS.map(([chave, tipo, padrao, o]) => ({
  chave,
  tipo,
  padrao,
  loja: o?.loja ?? false,
  pdv: o?.pdv ?? false,
  ...(o?.segredo ? { segredo: true } : {}),
  ...(o?.padraoUf ? { padraoUf: o.padraoUf } : {}),
}));

export const CONFIGURACOES_POR_CHAVE: ReadonlyMap<string, DefinicaoConfiguracao> = new Map(
  CONFIGURACOES.map((c) => [c.chave, c]),
);

/** Chaves que descem ao PDV (fluxo `configuracao`, MD 3.1.1). */
export const CHAVES_CONFIGURACAO_PDV: readonly string[] = CONFIGURACOES.filter((c) => c.pdv).map(
  (c) => c.chave,
);

/** Formato `<grupo>.<nome>` (até 100 caracteres, `configuracoes.chave`); o grupo aceita `_` (`notas_entrada`, F2-B18). */
export const REGEX_CHAVE_CONFIGURACAO = /^[a-z0-9]+(_[a-z0-9]+)*(\.[a-z0-9_]+)+$/;

// ---------------------------------------------------------------------------------------------------------------
// API de Configurações (ERP 9.0): leitura do valor efetivo e gravação só do que difere do padrão.

/** Grupos que a API de Configurações lê e grava (as abas Fiscal, Tributação e Financeiro do ERP entram com as fases delas). */
export const GRUPOS_CONFIGURACAO = [
  'geral',
  'produtos',
  'estoque',
  'notas_entrada',
  'pdv',
  'fiscal',
  'tributacao',
  'financeiro',
  'vendas',
  'erp',
] as const;
export type GrupoConfiguracao = (typeof GRUPOS_CONFIGURACAO)[number];

/** Grupos que exigem `configuracoes.editar_fiscal` além de `configuracoes.editar` (ERP 9). */
export const GRUPOS_CONFIGURACAO_FISCAIS: readonly string[] = ['fiscal', 'tributacao'];

export function grupoDaChave(chave: string): string {
  return chave.split('.')[0]!;
}

export interface ValorConfiguracao {
  chave: string;
  /** Valor efetivo no escopo pedido (loja ?? empresa ?? padrão). */
  valor: unknown;
  padrao: unknown;
  /** Valor gravado no escopo empresa (`undefined` = sem linha, vale o padrão). */
  valorEmpresa?: unknown;
  /** Valor gravado na loja pedida (`undefined` = herda da empresa). */
  valorLoja?: unknown;
  loja: boolean;
  pdv: boolean;
  segredo: boolean;
  /** Lojas que sobrepõem esta chave (ícone 🏬 na tela de Configurações, ERP 9.0). */
  lojasSobrepondo: number;
  /**
   * F3-B12: valor gravado que não passa mais no tipo do catálogo (a faixa ficou mais estreita). Ele não vale: o efetivo
   * cai no nível seguinte (a loja na empresa, a empresa no padrão), e o ERP avisa até alguém gravar um valor válido.
   */
  foraDaFaixa?: { empresa?: unknown; loja?: unknown };
  /**
   * F3-B74 (PDV 24.1; README da API › decisão 299): só na resposta do `PUT /configuracoes` que ligou
   * `pdv.orcamento_pdv`, com a tecla do F9 (`pedidos_orcamentos`) da empresa em uso por outra ação habilitada: a
   * chave gravou, o atalho não ligou, e o ERP avisa com o botão para a tabela de atalhos.
   */
  atalhoOcupado?: { tecla: string; acao: string };
}

/**
 * Uma conta do seletor "conta corrente" das Configurações (F4-B6; `GET /configuracoes/contas-correntes[?lojaId=]`,
 * com `configuracoes.ver`): as contas correntes vivas da loja pedida e as sem loja (estas só para quem vê todas as
 * lojas, ERP 14.7), sem a "Caixa – loja" (a sangria sai dela). Sem `lojaId`, só as sem loja (o valor da empresa vale em
 * todas as lojas). A inativa vem junto, marcada: a tela só a mostra se já for o valor gravado.
 */
export interface ContaCorrenteConfiguracao {
  id: string;
  descricao: string;
  lojaId: string | null;
  ativa: boolean;
}

/**
 * `PUT /configuracoes`: `valores` com `null` = volta ao herdado (exclui a linha). Sem `lojaId` grava na empresa;
 * com `lojaId` grava a sobreposição da loja (só chaves com `loja = true`).
 */
export const gravarConfiguracoesSchema = z.object({
  lojaId: z.uuid().nullable().default(null),
  valores: z
    .record(z.string().regex(REGEX_CHAVE_CONFIGURACAO), z.unknown())
    .refine((v) => Object.keys(v).length > 0, 'Nada para gravar'),
});
export type GravarConfiguracoes = z.output<typeof gravarConfiguracoesSchema>;

/** Valida um valor contra o catálogo; devolve a mensagem de erro ou `null`. */
export function validarValorConfiguracao(chave: string, valor: unknown): string | null {
  const def = CONFIGURACOES_POR_CHAVE.get(chave);
  if (!def) return 'Chave desconhecida';
  if (valor === null) return null;
  const r = def.tipo.safeParse(valor);
  return r.success ? null : (r.error.issues[0]?.message ?? 'Valor inválido');
}

/**
 * O valor gravado ainda vale? (F3-B12) A faixa de algumas chaves ficou mais estreita que a gravada antes (ERP 9.3.1):
 * a linha não é apagada nem recusa a leitura, só deixa de valer, e o efetivo cai no nível seguinte (loja → empresa →
 * padrão). Quem lê o valor efetivo (`lerConfiguracoes` da API, a listagem do ERP) usa esta regra; o PDV que passar a
 * ler uma destas chaves aplica a mesma faixa.
 */
export function valorGravadoValido(chave: string, valor: unknown): boolean {
  const def = CONFIGURACOES_POR_CHAVE.get(chave);
  return !!def && (valor === null || def.tipo.safeParse(valor).success);
}

/** Mínimo e máximo de uma chave inteira (`null` nos outros tipos), para o campo da tela e a mensagem. */
export function faixaConfiguracao(chave: string): { min: number; max: number } | null {
  const tipo = CONFIGURACOES_POR_CHAVE.get(chave)?.tipo;
  if (!(tipo instanceof z.ZodNumber)) return null;
  const { minValue, maxValue } = tipo;
  return minValue === null || maxValue === null ? null : { min: minValue, max: maxValue };
}

// ---------------------------------------------------------------------------------------------------------------
// Versão do PDV que dá efeito à chave (Fase 3, F3-B12; plano › Padrões, "Chaves que mudam o preço ou o pagamento").

/** Releases do PDV da Fase 3 (plano da Fase 3 › PRs): R3, R4 e R5. */
export const VERSAO_PDV_R3 = '0.14.0';
export const VERSAO_PDV_R4 = '0.15.0';
export const VERSAO_PDV_R5 = '0.16.0';

export interface VersaoPdvDaChave {
  /** Primeira versão do PDV que lê a chave; o caixa abaixo dela (ou sem versão conhecida) a ignora. */
  versao: string;
  /**
   * Trava dura (Padrões da Fase 3): a chave muda o preço ou o pagamento, e o caixa antigo cobraria diferente do novo.
   * Ligar a chave (`chaveLigada`) é recusado (422) enquanto houver terminal ativo abaixo da versão nas lojas em que ela
   * passa a valer; desligar sempre pode. Só chaves booleanas (o `configuracoes.spec.ts` confere).
   */
  trava: boolean;
}

const aviso = (versao: string): VersaoPdvDaChave => ({ versao, trava: false });

/**
 * As chaves que o PDV instalado pode não ler ainda, com a versão que as entende. As demais chaves que descem ao caixa
 * já valem desde antes do PDV mais antigo em uso (0.13.0, conferido pelo dono em 26/11/2026), ou são lidas pela
 * nuvem, ou não têm efeito em versão nenhuma ainda (o ERP as marca, README do ERP › decisão 91). Conferido contra as
 * tags `pdv-v0.10.0`..`pdv-v0.13.0` (chaves lidas pelo `ChavesConfiguracao` e pelos serviços do caixa) e contra os
 * blocos do plano que as passam a ler. Os blocos seguintes acrescentam as suas.
 */
export const VERSAO_PDV_DA_CHAVE: Readonly<Record<string, VersaoPdvDaChave>> = {
  // Fase 2 (F2-B34, F2-B35): a guarda das variações, o F4 "Outras lojas" e o saldo na busca chegaram no 0.11.0.
  [CHAVES_TIPO_PRODUTO.com_variacoes!]: aviso(VERSAO_PDV_GUARDA_VARIACOES),
  'pdv.recusa_produto_com_variacoes': aviso(VERSAO_PDV_GUARDA_VARIACOES),
  'pdv.consulta_outras_lojas': aviso('0.11.0'),
  'pdv.exibe_estoque_busca': aviso('0.11.0'),
  // R3 (PR-19 a PR-21): preço digitado e alterado (F3-B16, B17), lote vencendo (F3-B20), etiqueta de balança (F3-B21),
  // vendas em aberto (F3-B23), limite de valor (F3-B24; D15), foto (F3-B25) e vendedor (F3-B28; D81).
  'pdv.altera_preco_pdv': aviso(VERSAO_PDV_R3),
  'pdv.limite_preco_digitado': aviso(VERSAO_PDV_R3),
  'pdv.aviso_vencimento': aviso(VERSAO_PDV_R3),
  'pdv.aviso_vencimento_dias': aviso(VERSAO_PDV_R3),
  'geral.tipo_balanca': aviso(VERSAO_PDV_R3),
  'geral.balanca_prefixo': aviso(VERSAO_PDV_R3),
  'geral.balanca_tamanho_codigo': aviso(VERSAO_PDV_R3),
  'geral.balanca_tamanho_valor': aviso(VERSAO_PDV_R3),
  'pdv.limite_venda_em_aberto': aviso(VERSAO_PDV_R3),
  'pdv.limite_valor_venda': aviso(VERSAO_PDV_R3),
  'pdv.exibe_foto_produto': aviso(VERSAO_PDV_R3),
  'pdv.forca_escolha_vendedor': aviso(VERSAO_PDV_R3),
  'pdv.solicita_vendedor_finalizacao': aviso(VERSAO_PDV_R3),
  'pdv.atendente_ao_inves_vendedor': aviso(VERSAO_PDV_R3),
  // 0.14.1 (só correções): o troco acima do valor pede a confirmação no caixa (PDV 16.4; README do PDV › decisão 119).
  'pdv.troco_maximo': aviso('0.14.1'),
  // R4 (PR-23 a PR-27): promoções (F3-B34 a B36, com a trava: o caixa antigo cobraria sem o desconto), comodato (F3-B40,
  // com a trava: o empréstimo muda o que o cliente leva e paga), cliente criado no caixa (F3-B38), trocas e vales
  // (F3-B45 a B49).
  'pdv.promocoes': { versao: VERSAO_PDV_R4, trava: true },
  'pdv.vasilhame_comodato': { versao: VERSAO_PDV_R4, trava: true },
  'pdv.vasilhame_comodato_max_por_cliente': aviso(VERSAO_PDV_R4),
  'pdv.limite_padrao_cliente_pdv': aviso(VERSAO_PDV_R4),
  'pdv.dias_validade_cupom_troca': aviso(VERSAO_PDV_R4),
  'pdv.vale_compra_validade_dias': aviso(VERSAO_PDV_R4),
  'pdv.imprime_cupom_troca': aviso(VERSAO_PDV_R4),
  'pdv.vale_exige_online': aviso(VERSAO_PDV_R4),
  'pdv.vale_exige_cliente_acima': aviso(VERSAO_PDV_R4),
  'pdv.vale_exige_conferencia': aviso(VERSAO_PDV_R4),
  'pdv.troca_kit_parcial': aviso(VERSAO_PDV_R4),
  'vendas.vale_frase_bloqueio': aviso(VERSAO_PDV_R4),
  'vendas.vale_rodape': aviso(VERSAO_PDV_R4),
  // R5 (PR-29): orçamentos no caixa (F3-B63).
  'pdv.orcamento_pdv': aviso(VERSAO_PDV_R5),
  'vendas.solicita_id_orcamento': aviso(VERSAO_PDV_R5),
};

/**
 * As formas de pagamento que o PDV instalado não entende, pelo `tipo_forma`, com a versão que as entende (F3-B51; D237).
 * A baixa interna é uma forma, não uma chave, e a `VERSAO_PDV_DA_CHAVE` não a cobre: o caixa abaixo da R4 lançaria a
 * forma como um pagamento comum (com gaveta e na contagem do fechamento). Por isso a trava fica na própria forma:
 * gravar a forma de modo que ela **passe** a ser oferecida no PDV (ativa, "Usa no PDV") numa loja é recusado (422
 * `TERMINAIS_DESATUALIZADOS`) enquanto houver terminal ativo abaixo da versão nessa loja (forma sem loja = todas).
 * Desativar, tirar loja e regravar o que já valia sempre pode. A chave da lista (`ChaveComTerminaisDesatualizados.chave`)
 * é `chaveDaForma(tipo)`.
 */
export const VERSAO_PDV_DA_FORMA: Readonly<Partial<Record<TipoFormaPagamento, VersaoPdvDaChave>>> = {
  consumo_interno: { versao: VERSAO_PDV_R4, trava: true },
};

/** A chave que a trava da forma usa na lista de terminais desatualizados (`tipo_forma:consumo_interno`). */
export const chaveDaForma = (tipo: TipoFormaPagamento): string => `tipo_forma:${tipo}`;

/**
 * O nome de balcão de cada chave com trava (F3-B52c; D239), para o aviso do caixa abaixo da versão de um recurso já
 * ligado (ERP › Terminais e Dashboard). O `configuracoes.spec.ts` confere que toda chave com `trava` tem o seu.
 */
export const NOME_RECURSO_COM_TRAVA: Readonly<Record<string, string>> = {
  'pdv.promocoes': 'Promoções',
  'pdv.vasilhame_comodato': 'Comodato de cascos',
};

/**
 * Um recurso com trava **já ligado** que o caixa não entende (F3-B52c; D239): a chave com `trava` ligada na loja do
 * terminal, ou a forma de tipo com trava (`VERSAO_PDV_DA_FORMA`) oferecida no PDV nessa loja. O terminal ativo abaixo
 * da `versao` cobra diferente dos caixas novos: o ERP avisa na linha do terminal e no Dashboard. O aviso é calculado a
 * cada leitura, então some sozinho quando o caixa atualiza ou o recurso é desligado.
 */
export interface RecursoAcimaDaVersao {
  /** A chave (`pdv.promocoes`) ou `forma:<id da forma>`. */
  recurso: string;
  /** "Promoções", "Forma de pagamento Avarias". */
  nome: string;
  /** A versão do PDV que o recurso pede. */
  versao: string;
}

/**
 * A chave tem versão mínima do PDV? Com `Object.hasOwn`, não com `in`: o `in` também enxerga o protótipo do objeto
 * (`toString`, `constructor`, `__proto__`), e `?chave=toString` passaria na validação e quebraria a comparação de
 * versões com 500.
 */
export function temVersaoPdv(chave: string): boolean {
  return Object.hasOwn(VERSAO_PDV_DA_CHAVE, chave);
}

/** A chave com trava está "ligada" com este valor (só booleanas têm trava: Sim liga). */
export function chaveLigada(valor: unknown): boolean {
  return valor === true;
}

/** Terminal ativo abaixo da versão que dá efeito à chave (`GET /configuracoes/terminais-desatualizados`). */
export interface TerminalDesatualizado {
  id: string;
  lojaNome: string | null;
  numeroCaixa: number;
  descricao: string | null;
  /** `null` = o terminal ainda não informou a versão (nunca mandou o handshake): conta como desatualizado. */
  versaoApp: string | null;
}

export interface ChaveComTerminaisDesatualizados {
  chave: string;
  versaoMinima: string;
  trava: boolean;
  /** Só os das lojas permitidas ao usuário (ERP 2.1). */
  terminais: TerminalDesatualizado[];
  /** Quantos ficam nas lojas fora do acesso do usuário (só a contagem). */
  outrasLojas: number;
  /**
   * Quantos das lojas permitidas vão só na contagem porque o usuário não tem "PDVs/Terminais: Ver" nem
   * "Configurações: Editar" (a consulta pede só `configuracoes.ver`); ausente = 0 (`terminais` traz todos).
   */
  semDetalhes?: number;
}

/** Resposta de `GET /configuracoes/terminais-desatualizados?chave=a,b[&lojaId=]`, na ordem pedida. */
export interface RespostaTerminaisDesatualizados {
  chaves: ChaveComTerminaisDesatualizados[];
}

export const consultaTerminaisDesatualizadosSchema = z.object({
  chave: z
    .string()
    .transform((v) => [...new Set(v.split(',').filter(Boolean))])
    .pipe(
      z
        .array(z.string().refine(temVersaoPdv, 'Chave sem versão do PDV (VERSAO_PDV_DA_CHAVE)'))
        .min(1)
        .max(100),
    ),
  lojaId: z.uuid().optional(),
});

/** Código de `detalhes.codigo` do 422 da trava (`detalhes.chaves` = `ChaveComTerminaisDesatualizados[]`). */
export const CODIGO_TERMINAIS_DESATUALIZADOS = 'TERMINAIS_DESATUALIZADOS';

// ---------------------------------------------------------------------------------------------------------------
// "Nº da próxima venda" do ERP (ERP 9.10; MD 3.1.4): `numeracoes` `tipo = 'venda'` do caixa 0 da loja (dono `nuvem`).

export const CHAVE_NUMERACAO_PROPRIA = 'vendas.numeracao_propria';

/** `PUT /lojas/:id/numeracao-venda-erp`: grava `ultimo_numero = proximoNumero − 1`. */
export const alterarNumeracaoVendaErpSchema = z.object({
  proximoNumero: z.number().int().min(1).max(NUMERO_VENDA_MAXIMO),
});
export type AlterarNumeracaoVendaErp = z.output<typeof alterarNumeracaoVendaErpSchema>;

export interface NumeracaoVendaErp {
  lojaId: string;
  /** O maior entre `numeracoes.ultimo_numero` do caixa 0 e o maior número de venda do caixa 0 gravado. */
  ultimoNumero: number;
  proximoNumero: number;
  /** `vendas.numeracao_propria`: sem ela, o número não se edita (segue a sequência). */
  numeracaoPropria: boolean;
}

// Atalhos do PDV (ERP 9.9; PDV 28.3; MD 3.10.2)

/**
 * Teclas fixas do PDV e combinações do sistema operacional: nunca configuráveis (PDV 28.3). O `Ctrl+Alt+T` é o
 * alternar tema do caixa (PDV 6.8), fixo como o `Enter` e o `Esc`: o `MapaAtalhos` do PDV recusa as mesmas, conferidas
 * pelos vetores `testes/sync/atalhos.teclas.vetores.json` (F3-B13).
 */
const TECLAS_PROIBIDAS = new Set(['alt+f4', 'ctrl+alt+del', 'ctrl+alt+delete', 'ctrl+alt+t']);
const MODIFICADORES = ['Ctrl', 'Alt', 'Shift'] as const;

/**
 * Normaliza e valida a tecla: `F1`–`F12` com ou sem modificadores; letra, dígito ou `Espaço` só com Ctrl/Alt (Shift
 * sozinho digitaria o caractere). Ordem canônica dos modificadores: Ctrl+Alt+Shift. Devolve `null` se inválida.
 */
export function normalizarTeclaAtalho(tecla: string): string | null {
  const partes = tecla
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);
  if (partes.length === 0) return null;
  const base = partes.pop()!;
  const mods = new Set<string>();
  for (const p of partes) {
    const m = MODIFICADORES.find((x) => x.toLowerCase() === p.toLowerCase());
    if (!m || mods.has(m)) return null;
    mods.add(m);
  }
  let chave: string;
  if (/^f([1-9]|1[0-2])$/i.test(base)) chave = base.toUpperCase();
  else if (/^[a-z0-9]$/i.test(base)) chave = base.toUpperCase();
  else if (/^(espaço|espaco|space)$/i.test(base)) chave = 'Espaço';
  else return null;
  const funcao = chave.startsWith('F') && chave.length > 1;
  if (!funcao && !mods.has('Ctrl') && !mods.has('Alt')) return null;
  const texto = [...MODIFICADORES.filter((m) => mods.has(m)), chave].join('+');
  return TECLAS_PROIBIDAS.has(texto.toLowerCase()) ? null : texto;
}

/**
 * Ações de atalho que não se desligam (F3-B13; PDV 28.3; padrão até a confirmação do dono): sem o Concluir venda nenhuma
 * venda termina, e sem o menu de Funções o caixa fica sem sangria, reforço, troca de turno e fechamento (só abrem pelo
 * F11). O ERP trava o Habilitado delas e a API recusa gravá-las desligadas; o `MapaAtalhos` do PDV liga as mesmas quando
 * chegam desligadas (da sobreposição por loja ou de uma gravação fora do ERP), conferidas pelos vetores
 * `testes/sync/atalhos.teclas.vetores.json`.
 */
export const ACOES_ATALHO_ESSENCIAIS: readonly string[] = ['concluir_venda', 'menu_funcoes'];

export const atalhoPdvSchema = z.object({
  acao: z.string().regex(/^[a-z_]{2,40}$/),
  tecla: z
    .string()
    .trim()
    .max(30)
    .transform((v, ctx) => {
      const n = normalizarTeclaAtalho(v);
      if (!n) {
        ctx.addIssue({ code: 'custom', message: 'Tecla inválida (F1–F12, Ctrl/Alt + letra ou número)' });
        return z.NEVER;
      }
      return n;
    }),
  habilitado: z.boolean(),
  ordem: z.coerce.number().int().min(0).max(999),
});

export const gravarAtalhosSchema = z
  .object({ itens: z.array(atalhoPdvSchema).min(1).max(200) })
  .superRefine((v, ctx) => {
    const porTecla = new Map<string, number>();
    v.itens.forEach((a, i) => {
      if (!a.habilitado && ACOES_ATALHO_ESSENCIAIS.includes(a.acao))
        ctx.addIssue({
          code: 'custom',
          path: ['itens', i, 'habilitado'],
          message: 'Esta ação não pode ser desabilitada: sem ela o caixa fica preso',
        });
      if (!a.habilitado) return;
      const k = a.tecla.toLowerCase();
      const outro = porTecla.get(k);
      if (outro !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['itens', i, 'tecla'],
          message: `Tecla já usada em ${v.itens[outro]!.acao}`,
        });
      } else porTecla.set(k, i);
    });
    const acoes = v.itens.map((a) => a.acao);
    if (new Set(acoes).size !== acoes.length)
      ctx.addIssue({ code: 'custom', path: ['itens'], message: 'Ação repetida' });
  });
export type GravarAtalhos = z.output<typeof gravarAtalhosSchema>;

export interface AtalhoPdv {
  id: string;
  acao: string;
  tecla: string;
  habilitado: boolean;
  ordem: number;
}
