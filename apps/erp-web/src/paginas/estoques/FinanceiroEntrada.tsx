import {
  dec,
  formaAceitaNaConta,
  PARCELAS_MAXIMO_ENTRADA,
  planoAceitoNaConta,
  primeiroVencimentoEntrada,
  problemaParcelasEntrada,
  type FinanceiroEntradaDetalhe,
  type FinanceiroEntradaEntrada,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Grid,
  Group,
  Modal,
  Paper,
  Select,
  Stack,
  Table,
  Text,
} from '@mantine/core';
import { IconCash, IconInfoCircle } from '@tabler/icons-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { usePode } from '../../auth/permissoes';
import { dataDaGrade, dataParaGrade, textoDecimal } from '../../componentes/grade/decimal';
import { formatarData } from '../../util/formato';
import { ROTA_CONTAS, useOpcoesContas } from '../financeiro/contas-comum';
import {
  errosDaLinha,
  GeradorParcelas,
  GradeParcelas,
  linhaVazia,
  paraCampo,
  type LinhaParcela,
} from '../financeiro/GradeParcelas';
import { reais } from '../vendas/comum';

/**
 * O bloco "Gerar financeiro?" das entradas de mercadoria (Fase 4, F4-B13; ERP 13.3; README do ERP › decisão 146): o
 * plano de despesa (vazio = "Compra de mercadorias", que a API resolve), a forma opcional, o gerador (de 1 a 60
 * parcelas, o primeiro vencimento hoje + 30, mensal ou a cada N dias, sobre o total geral) e a grade (vencimento, valor
 * e código de barras/PIX), com a soma em decimal fechando com o total geral. No rascunho é gravado com o documento e
 * vira a conta a pagar no "Salvar e movimentar"; no documento movimentado sem conta, o "Gerar financeiro" abre o modal
 * com o mesmo bloco (F4-Q7 = D300 (A)). A NF-e de entrada (F4-B14; decisão 147) usa o mesmo bloco com a coluna
 * Duplicata, a referência (o líquido da fatura ou o total da nota) no lugar do total geral e a própria conferência
 * (`conferir`: até 120 parcelas, a soma diferente só pede confirmação).
 */

/**
 * A parcela única do padrão (ERP 13.3: "Quantidade de parcelas: padrão 1", "Grade: gerada"): o primeiro vencimento
 * hoje + 30 e o total geral; vazia com o total zerado. A caixa marcada no rascunho e o modal do "Gerar financeiro"
 * começam por ela, e o gerador a refaz.
 */
export function parcelaUnicaPadrao(totalGeral: string, hoje: string): LinhaParcela[] {
  if (!dec(totalGeral).gt(0)) return [];
  return [
    {
      ...linhaVazia(dataParaGrade(primeiroVencimentoEntrada(hoje))),
      valor: paraCampo(dec(totalGeral).toFixed(2)),
    },
  ];
}

/** O bloco no formulário (as parcelas como o texto digitado, pt-BR). */
export interface ValoresFinanceiroEntrada {
  gerar: boolean;
  planoContasId: string | null;
  formaPagamentoId: string | null;
  parcelas: LinhaParcela[];
}

export const financeiroVazio = (): ValoresFinanceiroEntrada => ({
  gerar: false,
  planoContasId: null,
  formaPagamentoId: null,
  parcelas: [],
});

/** O bloco gravado no formulário. */
export function financeiroDoDetalhe(f: FinanceiroEntradaDetalhe): ValoresFinanceiroEntrada {
  return {
    gerar: f.gerar,
    planoContasId: f.planoContasId,
    formaPagamentoId: f.formaPagamentoId,
    parcelas: f.parcelas.map((p) => ({
      // O vencimento que falta (a duplicata da NF-e sem `dVenc`) fica vazio: a grade o pede.
      ...linhaVazia(p.vencimento ? dataParaGrade(p.vencimento) : ''),
      valor: paraCampo(p.valor),
      codigoBarrasPix: p.codigoBarrasPix ?? '',
      ...(p.documento !== undefined ? { documento: p.documento ?? '' } : {}),
    })),
  };
}

/** As parcelas como o contrato espera (o texto digitado vai como decimal com ponto). */
function parcelasParaCorpo(linhas: readonly LinhaParcela[]) {
  return linhas.map((l) => ({
    vencimento: dataDaGrade(l.vencimento) ?? l.vencimento,
    valor: textoDecimal(l.valor) ?? l.valor,
    codigoBarrasPix: l.codigoBarrasPix.trim() || null,
  }));
}

/** O bloco no corpo do rascunho (`financeiroEntradaSchema`); desmarcado, só `gerar: false`. */
export function financeiroParaCorpo(v: ValoresFinanceiroEntrada): FinanceiroEntradaEntrada {
  if (!v.gerar) return { gerar: false };
  return {
    gerar: true,
    planoContasId: v.planoContasId,
    formaPagamentoId: v.formaPagamentoId,
    parcelas: parcelasParaCorpo(v.parcelas),
  };
}

/**
 * O que impede a grade de virar a conta (o "Salvar e movimentar" e o "Gerar financeiro" esperam): uma linha com erro,
 * nenhuma parcela, mais de 60 ou a soma diferente do total geral (a mesma mensagem da API). `null` = pronta ou
 * desmarcado.
 */
export function problemaFinanceiro(v: ValoresFinanceiroEntrada, totalGeral: string): string | null {
  if (!v.gerar) return null;
  if (v.parcelas.some((l) => Object.keys(errosDaLinha(l)).length > 0))
    return 'Confira as parcelas do financeiro destacadas.';
  if (v.parcelas.length > PARCELAS_MAXIMO_ENTRADA)
    return `Até ${PARCELAS_MAXIMO_ENTRADA} parcelas no financeiro.`;
  return problemaParcelasEntrada(
    v.parcelas.map((l) => ({ valor: textoDecimal(l.valor) ?? '0' })),
    totalGeral,
  );
}

interface PropsBloco {
  valor: ValoresFinanceiroEntrada;
  aoMudar: (v: ValoresFinanceiroEntrada) => void;
  /** O total geral do documento (decimal com ponto): o gerador divide e a soma fecha com ele. */
  totalGeral: string;
  lojaId: string | null;
  /** O dia de hoje no fuso da loja (`AAAA-MM-DD`): o primeiro vencimento padrão (+ 30) e o ciclo do boleto. */
  hoje: string;
  /** Sem `contas_pagar.criar` (ou o documento que não muda): o bloco gravado, só para ler. */
  somenteLeitura: boolean;
  /** Os nomes gravados (o plano e a forma de quem não lê as opções das contas). */
  gravado?: FinanceiroEntradaDetalhe | null;
  mostrarErros?: boolean;
  /** Os erros da API nos campos do bloco (`financeiro.planoContasId`, …). */
  erros?: Record<string, unknown>;
  /** Sem a caixa "Gerar financeiro?" (o modal do documento movimentado, que já é o pedido). */
  semMarcar?: boolean;
  /** A coluna Duplicata (a NF-e, F4-B14). */
  comDocumento?: boolean;
  /** A conferência no lugar do `problemaFinanceiro` (a NF-e: a soma diferente não impede). */
  conferir?: (v: ValoresFinanceiroEntrada) => string | null;
  /** O texto do total ao lado do gerador (padrão: "Total geral: R$ …"). */
  rotuloTotal?: string;
}

/** O bloco editável (o rascunho e o modal do documento movimentado). */
export function BlocoFinanceiroEntrada(p: PropsBloco) {
  const pode = usePode();
  const editavel = !p.somenteLeitura;
  // As opções das contas pedem `contas_pagar.ver`; sem ela (ou só lendo), os nomes vêm do detalhe gravado.
  const opcoes = useOpcoesContas('pagar', editavel && pode('contas_pagar.ver'));
  const v = p.valor;
  const mudar = (parcial: Partial<ValoresFinanceiroEntrada>) => p.aoMudar({ ...v, ...parcial });
  const planos = (opcoes.data?.planos ?? [])
    .filter((x) => x.id === v.planoContasId || planoAceitoNaConta(x, 'pagar', p.lojaId))
    .filter((x) => x.tipo === 'despesa' || x.id === v.planoContasId)
    .map((x) => ({ value: x.id, label: `${x.codigo} - ${x.nome}` }));
  if (v.planoContasId && !planos.some((x) => x.value === v.planoContasId))
    planos.push({ value: v.planoContasId, label: p.gravado?.planoContasNome ?? 'Plano gravado' });
  const formas = (opcoes.data?.formas ?? [])
    .filter((f) => f.id === v.formaPagamentoId || formaAceitaNaConta(f))
    .map((f) => ({ value: f.id, label: f.descricao }));
  if (v.formaPagamentoId && !formas.some((f) => f.value === v.formaPagamentoId))
    formas.push({ value: v.formaPagamentoId, label: p.gravado?.formaPagamentoNome ?? 'Forma gravada' });
  const erro = (campo: string) => {
    const e = p.erros?.[`financeiro.${campo}`];
    return typeof e === 'string' ? e : undefined;
  };
  const problema = p.mostrarErros ? (p.conferir ?? ((x) => problemaFinanceiro(x, p.totalGeral)))(v) : null;

  return (
    <Paper withBorder p="sm" radius="md" data-testid="bloco-financeiro">
      <Stack gap="sm">
        {!p.semMarcar && (
          <Checkbox
            label="Gerar financeiro?"
            description="Lança a conta a pagar do fornecedor ao movimentar (Financeiro › Contas a pagar)."
            checked={v.gerar}
            disabled={!editavel}
            onChange={(e) => {
              const gerar = e.currentTarget.checked;
              // Marcado sem parcelas: a parcela única do padrão (hoje + 30, o total geral), que o gerador refaz.
              const unica =
                gerar && !v.parcelas.length ? parcelaUnicaPadrao(p.totalGeral, p.hoje) : v.parcelas;
              mudar({ gerar, parcelas: unica });
            }}
          />
        )}
        {!editavel && v.gerar && !pode('contas_pagar.criar') && (
          <Text size="xs" c="dimmed">
            Mexer no financeiro pede "Contas a pagar: Criar": o bloco vai como está.
          </Text>
        )}
        {v.gerar && (
          <>
            <Grid>
              <Grid.Col span={{ base: 12, md: 6 }}>
                <Select
                  label="Plano de contas"
                  description="Despesa analítica"
                  placeholder="Compra de mercadorias (padrão)"
                  searchable
                  clearable
                  data={planos}
                  value={v.planoContasId}
                  onChange={(x) => mudar({ planoContasId: x })}
                  disabled={!editavel}
                  error={erro('planoContasId')}
                />
              </Grid.Col>
              <Grid.Col span={{ base: 12, md: 6 }}>
                <Select
                  label="Forma de pagamento"
                  description="Opcional (boleto, PIX…)"
                  placeholder="Sem forma prevista"
                  clearable
                  data={formas}
                  value={v.formaPagamentoId}
                  onChange={(x) => mudar({ formaPagamentoId: x })}
                  disabled={!editavel}
                  error={erro('formaPagamentoId')}
                />
              </Grid.Col>
            </Grid>
            {editavel && (
              <GeradorParcelas
                vencimentoPadrao={primeiroVencimentoEntrada(p.hoje)}
                totalPadrao={p.totalGeral}
                somenteTotal
                rotuloTotal={p.rotuloTotal ?? `Total geral: ${reais(p.totalGeral)}`}
                minimo={1}
                maximo={PARCELAS_MAXIMO_ENTRADA}
                quantidadePadrao={1}
                semQuinzenal
                aoGerar={(linhas) => mudar({ parcelas: linhas })}
              />
            )}
            <GradeParcelas
              tipo="pagar"
              simples
              comDocumento={p.comDocumento}
              linhas={v.parcelas}
              aoMudar={(linhas) => mudar({ parcelas: linhas })}
              totalEsperado={p.totalGeral}
              valoresEditaveis
              mostrarErros={p.mostrarErros}
              somenteLeitura={!editavel}
              hoje={p.hoje}
            />
            {(problema ?? erro('parcelas')) && (
              <Text size="sm" c="red" role="alert" data-testid="problema-financeiro">
                {problema ?? erro('parcelas')}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Paper>
  );
}

/**
 * O financeiro do documento movimentado ou estornado: a conta gerada (com o link) ou o aviso de que não há conta. As
 * parcelas listadas são as **lançadas pelo documento**; a situação, o vencimento atual e as baixas ficam na conta. O
 * texto do rodapé segue a situação: no estornado, as parcelas em aberto foram canceladas pelo estorno; com a conta toda
 * cancelada à mão, o "Gerar financeiro" lança a certa; senão, o estorno do documento pede o das baixas antes.
 */
export function ResumoFinanceiroEntrada({
  financeiro,
  estornado = false,
}: {
  financeiro: FinanceiroEntradaDetalhe;
  estornado?: boolean;
}) {
  const pode = usePode();
  if (!financeiro.conta)
    return (
      <Text size="sm" c="dimmed" data-testid="resumo-financeiro">
        Sem conta a pagar gerada por este documento.
      </Text>
    );
  const total = financeiro.parcelas.reduce((s, x) => s.plus(dec(x.valor)), dec(0)).toFixed(2);
  const comDocumento = financeiro.parcelas.some((x) => x.documento);
  const rodape = estornado
    ? 'O documento foi estornado: as parcelas em aberto desta conta foram canceladas no estorno (a situação de cada uma fica na conta).'
    : financeiro.conta.cancelada
      ? 'Todas as parcelas desta conta foram canceladas em Contas a pagar: use "Gerar financeiro" para lançar a conta certa (a cancelada sai da lista).'
      : 'A situação, o vencimento atual e as baixas de cada parcela ficam na conta. Para estornar o documento, estorne antes as baixas.';
  return (
    <Paper withBorder p="sm" radius="md" data-testid="resumo-financeiro">
      <Stack gap="xs">
        <Group gap="xs">
          <IconCash size={18} />
          <Text size="sm" fw={600}>
            {pode('contas_pagar.ver') ? (
              <Anchor component={Link} to={`${ROTA_CONTAS.pagar}/${financeiro.conta.id}`}>
                Conta a pagar Nº {financeiro.conta.codigo}
              </Anchor>
            ) : (
              `Conta a pagar Nº ${financeiro.conta.codigo}`
            )}
          </Text>
          {financeiro.conta.cancelada && (
            <Badge color="gray" variant="light" size="sm">
              Cancelada
            </Badge>
          )}
          <Text size="sm" c="dimmed">
            {financeiro.planoContasNome ?? '—'}
            {financeiro.formaPagamentoNome ? ` · ${financeiro.formaPagamentoNome}` : ''} · {reais(total)} em{' '}
            {financeiro.parcelas.length} parcela(s)
          </Text>
        </Group>
        <Text size="xs" c="dimmed">
          Parcelas lançadas pelo documento
        </Text>
        <Table withTableBorder={false} verticalSpacing={2}>
          <Table.Tbody>
            {financeiro.parcelas.map((x) => (
              <Table.Tr key={x.numero}>
                <Table.Td w={60}>{x.numero}ª</Table.Td>
                {comDocumento && <Table.Td w={90}>{x.documento ? `Dup. ${x.documento}` : ''}</Table.Td>}
                <Table.Td w={120}>{formatarData(x.vencimento)}</Table.Td>
                <Table.Td w={120}>{reais(x.valor)}</Table.Td>
                <Table.Td>
                  <Text size="xs" c="dimmed" truncate>
                    {x.codigoBarrasPix ?? ''}
                  </Text>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
        <Text size="xs" c="dimmed" data-testid="rodape-resumo-financeiro">
          {rodape}
        </Text>
      </Stack>
    </Paper>
  );
}

/**
 * O "Gerar financeiro" do documento já movimentado sem conta, ou com a conta toda cancelada (F4-Q7 = D300 (A);
 * `contas_pagar.criar`): o mesmo bloco num modal, começando pela parcela única do padrão (hoje + 30, o total geral);
 * `aoGerar` manda o corpo e devolve a mensagem do erro (ou `null`).
 */
export function ModalGerarFinanceiro({
  aberto,
  aoFechar,
  totalGeral,
  lojaId,
  hoje,
  contaCancelada = null,
  aoGerar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  totalGeral: string;
  lojaId: string | null;
  hoje: string;
  /** O número da conta toda cancelada que a nova substitui (`null` = o documento sem conta). */
  contaCancelada?: number | null;
  aoGerar: (corpo: Omit<FinanceiroEntradaEntrada, 'gerar'>) => Promise<{
    mensagem: string;
    campos?: Record<string, unknown>;
  } | null>;
}) {
  const inicial = (): ValoresFinanceiroEntrada => ({
    ...financeiroVazio(),
    gerar: true,
    parcelas: parcelaUnicaPadrao(totalGeral, hoje),
  });
  const [valor, setValor] = useState<ValoresFinanceiroEntrada>(inicial);
  const [mostrarErros, setMostrarErros] = useState(false);
  const [erro, setErro] = useState<{ mensagem: string; campos?: Record<string, unknown> } | null>(null);
  const [gerando, setGerando] = useState(false);
  const problema = problemaFinanceiro(valor, totalGeral);

  async function gerar() {
    setMostrarErros(true);
    if (problema) return;
    setGerando(true);
    const corpo = financeiroParaCorpo(valor);
    const r = await aoGerar({
      planoContasId: corpo.planoContasId,
      formaPagamentoId: corpo.formaPagamentoId,
      parcelas: corpo.parcelas,
    });
    setGerando(false);
    setErro(r);
    if (!r) {
      setValor(inicial());
      setMostrarErros(false);
    }
  }

  return (
    <Modal opened={aberto} onClose={aoFechar} title="Gerar financeiro" size="xl">
      <Stack>
        <Alert color="blue" variant="light" icon={<IconInfoCircle size={18} />}>
          {contaCancelada
            ? `A conta a pagar Nº ${contaCancelada} foi toda cancelada: as parcelas abaixo viram a conta nova do fornecedor (Financeiro › Contas a pagar), com a soma igual ao total geral, e a cancelada sai da lista.`
            : 'O documento já foi movimentado sem a conta a pagar: as parcelas abaixo viram a conta do fornecedor (Financeiro › Contas a pagar), com a soma igual ao total geral.'}
        </Alert>
        {erro && (
          <Alert color="red" role="alert">
            {erro.mensagem}
          </Alert>
        )}
        <BlocoFinanceiroEntrada
          valor={valor}
          aoMudar={setValor}
          totalGeral={totalGeral}
          lojaId={lojaId}
          hoje={hoje}
          somenteLeitura={false}
          mostrarErros={mostrarErros}
          erros={erro?.campos}
          semMarcar
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button
            leftSection={<IconCash size={16} />}
            loading={gerando}
            disabled={mostrarErros && !!problema}
            onClick={() => void gerar()}
          >
            Gerar a conta a pagar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
