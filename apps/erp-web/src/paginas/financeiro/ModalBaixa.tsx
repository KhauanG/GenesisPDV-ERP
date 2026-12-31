import {
  baixaLoteSchema,
  baixaParcelaSchema,
  compensacaoSchema,
  contaCorrenteValeNaLoja,
  dec,
  decTexto,
  maximoValorPago,
  validarDigitado,
  valoresDoRecibo,
  type BaixaGravadaResposta,
  type CompensacaoResposta,
  type LoteBaixadoResposta,
  type OpcoesBaixa,
  type ReciboBaixa,
  type SugestaoBaixaParcela,
  type TipoContaFinanceira,
} from '@genesis/shared';
import {
  Alert,
  Checkbox,
  Grid,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Skeleton,
  Stack,
  Text,
  TextInput,
  Button,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { textoDecimal } from '../../componentes/grade/decimal';
import { errosDaApi, errosDoZod } from '../../util/erros';
import { formatarData } from '../../util/formato';
import { carregarTemplatePadrao, imprimirDocumento, renderizarPadrao } from '../../util/impressao-template';
import { reais } from '../vendas/comum';

/**
 * Os modais da baixa do financeiro (Fase 4, F4-B8; ERP 14.4; README do ERP › decisão 141): **Baixar** (uma parcela,
 * com a sugestão da API pela data, ou várias, a **Quitar selecionadas** pelo saldo de cada uma) e o **Imprimir
 * recibo** (o template `recibo_receber`/`recibo_pagar` em vigor na loja). Quem liga os modais às telas das contas é o
 * F4-B9; aqui ficam os componentes, que recebem as parcelas (a linha da listagem ou a parcela do formulário) e avisam
 * pelo `aoGravar`.
 *
 * Uma parcela: a data (hoje, não futura no fuso da loja: a API confere) pede a sugestão (`GET …/sugestao-baixa?data=`):
 * os juros e a multa (no receber, pelas taxas da loja; no pagar, zero), o Valor pago com o que quita e os padrões da
 * conta corrente (a prevista na conta, senão a "Caixa – loja") e da forma; trocar a data refaz a sugestão. O máximo do
 * Valor pago é o `maximoValorPago` em decimal (saldo + juros + multa − desconto), e o menor é a baixa parcial, com o
 * saldo que fica. A conta corrente é só a que vale na loja da conta (a sem loja ou a da mesma loja). No receber, com
 * crédito do cliente em aberto (e `contas_pagar.baixar`), o **Crédito do cliente** compensa sem dinheiro.
 */

/** O que os modais precisam de uma parcela: a linha da listagem (`ParcelaContaLinha`) já serve. */
export interface ParcelaParaBaixa {
  parcelaId: string;
  lojaId: string;
  contaCodigo: number;
  numero: number;
  quantidadeParcelas: number;
  saldo: string;
}

const RECURSO = (tipo: TipoContaFinanceira) => (tipo === 'pagar' ? 'contas-pagar' : 'contas-receber');

/** As chaves que a gravação invalida (a listagem e o detalhe das contas, das telas do F4-B9). */
export function useAposBaixa(tipo: TipoContaFinanceira) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['listagem', `contas_${tipo}`] });
    void queryClient.invalidateQueries({ queryKey: [`contas_${tipo}`] });
    void queryClient.invalidateQueries({ queryKey: ['contas_correntes'] });
    // A compensação mexe no crédito do cliente (uma conta a pagar).
    if (tipo === 'receber') {
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'contas_pagar'] });
      void queryClient.invalidateQueries({ queryKey: ['contas_pagar'] });
    }
  };
}

/** Hoje no relógio do navegador (`AAAA-MM-DD`): o padrão da data (a API confere a não futura no fuso da loja). */
function hojeLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const dataValida = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
/** O decimal da API ("104.00") no campo digitado em pt-BR ("104,00"). */
const paraCampo = (v: string) => v.replace('.', ',');
/** O digitado como decimal para a conta da tela; o vazio ou inválido conta como zero (o zod aponta o campo). */
const numeroDoCampo = (v: string) => textoDecimal(v) ?? '0';
const rotuloParcela = (p: ParcelaParaBaixa) =>
  `${p.numero}/${p.quantidadeParcelas} da conta ${p.contaCodigo}`;

/**
 * O recibo de uma baixa (ERP 9.7, 14.4): `GET …/baixas/:id/recibo` com os dados, o padrão em vigor na loja da conta e a
 * janela de impressão do navegador (README do ERP › decisão 127). A baixa estornada sai marcada "(ESTORNADA)".
 */
export async function imprimirReciboBaixa(tipo: TipoContaFinanceira, baixaId: string): Promise<void> {
  try {
    const recibo = await apiErp.get<ReciboBaixa>(`/${RECURSO(tipo)}/baixas/${segmento(baixaId)}/recibo`);
    const padrao = await carregarTemplatePadrao(
      tipo === 'receber' ? 'recibo_receber' : 'recibo_pagar',
      recibo.lojaId,
    );
    const r = renderizarPadrao(padrao, (base) => valoresDoRecibo(recibo, base));
    if (!r) {
      notifications.show({
        color: 'yellow',
        message: `Não há template do recibo de ${tipo === 'receber' ? 'recebimento' : 'pagamento'}: escolha um em Configurações › Financeiro.`,
      });
      return;
    }
    if (!imprimirDocumento(`Recibo – conta ${recibo.contaCodigo}`, r.formato, r.conteudo))
      notifications.show({
        color: 'yellow',
        message: 'O navegador bloqueou a janela de impressão: libere os pop-ups.',
      });
  } catch (e) {
    notifications.show({ color: 'red', message: (e as Error).message });
  }
}

/** O modal **Baixar**: uma parcela (a baixa com a sugestão) ou várias (o lote pelo saldo de cada uma). */
export function ModalBaixa(p: {
  tipo: TipoContaFinanceira;
  parcelas: ParcelaParaBaixa[];
  aoFechar: () => void;
  aoGravar?: () => void;
}) {
  const opcoes = useQuery({
    queryKey: ['baixas', p.tipo, 'opcoes'],
    queryFn: ({ signal }) => apiErp.get<OpcoesBaixa>(`/${RECURSO(p.tipo)}/opcoes-baixa`, { sinal: signal }),
  });
  const titulo =
    p.parcelas.length === 1
      ? `${p.tipo === 'receber' ? 'Receber' : 'Pagar'} a parcela ${rotuloParcela(p.parcelas[0]!)}`
      : `Quitar ${p.parcelas.length} parcelas`;
  return (
    <Modal opened onClose={p.aoFechar} title={titulo} centered size="lg">
      {opcoes.isError ? (
        <Alert color="red">{(opcoes.error as Error).message}</Alert>
      ) : !opcoes.data ? (
        <Skeleton h={200} />
      ) : p.parcelas.length === 1 ? (
        <BaixaUma {...p} parcela={p.parcelas[0]!} opcoes={opcoes.data} />
      ) : (
        <BaixaLote {...p} opcoes={opcoes.data} />
      )}
    </Modal>
  );
}

type ModoBaixa = 'dinheiro' | 'credito';

function BaixaUma(p: {
  tipo: TipoContaFinanceira;
  parcela: ParcelaParaBaixa;
  opcoes: OpcoesBaixa;
  aoFechar: () => void;
  aoGravar?: () => void;
}) {
  const aposBaixa = useAposBaixa(p.tipo);
  const [data, setData] = useState(hojeLocal);
  const [juros, setJuros] = useState('');
  const [multa, setMulta] = useState('');
  const [desconto, setDesconto] = useState('0,00');
  const [valorPago, setValorPago] = useState('');
  const [contaCorrenteId, setContaCorrenteId] = useState<string | null>(null);
  const [formaPagamentoId, setFormaPagamentoId] = useState<string | null>(null);
  const [observacao, setObservacao] = useState('');
  const [imprimirRecibo, setImprimirRecibo] = useState(false);
  const [modo, setModo] = useState<ModoBaixa>('dinheiro');
  const [creditoId, setCreditoId] = useState<string | null>(null);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);

  const sugestao = useQuery({
    queryKey: ['baixas', p.tipo, 'sugestao', p.parcela.parcelaId, data],
    queryFn: ({ signal }) =>
      apiErp.get<SugestaoBaixaParcela>(
        `/${RECURSO(p.tipo)}/parcelas/${segmento(p.parcela.parcelaId)}/sugestao-baixa?${new URLSearchParams({ data }).toString()}`,
        { sinal: signal },
      ),
    enabled: dataValida(data),
    staleTime: 0,
  });
  const s = sugestao.data;

  // A sugestão nova (outra data) refaz os juros, a multa e o Valor pago; os padrões de conta corrente e forma, só a
  // primeira (o que o usuário escolheu não muda com a data). Ajustado no render, quando a sugestão muda.
  const [sugestaoVista, setSugestaoVista] = useState<SugestaoBaixaParcela | null>(null);
  if (s && s !== sugestaoVista) {
    setSugestaoVista(s);
    setJuros(paraCampo(s.juros));
    setMulta(paraCampo(s.multa));
    setValorPago(paraCampo(s.valorQuitacao));
    if (!sugestaoVista) {
      setContaCorrenteId(s.contaCorrentePadraoId);
      setFormaPagamentoId(s.formaPagamentoPadraoId);
    }
  }

  const contasCorrentes = p.opcoes.contasCorrentes
    .filter((cc) => contaCorrenteValeNaLoja(cc, p.parcela.lojaId))
    .map((cc) => ({ value: cc.id, label: cc.descricao }));
  const formas = p.opcoes.formas.map((f) => ({ value: f.id, label: f.descricao }));
  const creditos = s?.creditos ?? [];
  const credito = creditos.find((c) => c.parcelaId === creditoId) ?? null;
  const compensando = modo === 'credito';

  // O máximo em decimal (o mesmo `maximoValorPago` da API); na compensação, também o saldo do crédito.
  const maximoParcela = s
    ? maximoValorPago(s.saldo, numeroDoCampo(juros), numeroDoCampo(multa), numeroDoCampo(desconto))
    : null;
  const maximo =
    maximoParcela && compensando && credito
      ? decTexto(dec(maximoParcela).lt(dec(credito.saldo)) ? maximoParcela : credito.saldo, 2)
      : maximoParcela;
  const pago = textoDecimal(valorPago);
  const acima = !!maximo && pago !== null && dec(pago).gt(dec(maximo));
  // Os juros e a multa não passam do valor pago mais o desconto (o contrato recusa: o abatido seria negativo).
  const semPrincipal =
    pago !== null &&
    dec(pago)
      .plus(dec(numeroDoCampo(desconto)))
      .lt(dec(numeroDoCampo(juros)).plus(dec(numeroDoCampo(multa))));
  // O saldo que fica na baixa parcial: o máximo menos o pago.
  const restante =
    maximoParcela && pago !== null && !acima && !semPrincipal && dec(pago).lt(dec(maximoParcela))
      ? decTexto(dec(maximoParcela).minus(dec(pago)), 2)
      : null;

  const gravar = useMutation({
    mutationFn: async (corpo: unknown) => {
      const base = `/${RECURSO(p.tipo)}/parcelas/${segmento(p.parcela.parcelaId)}`;
      if (compensando) {
        const r = await apiErp.post<CompensacaoResposta>(`${base}/compensar`, corpo);
        return r.baixa;
      }
      return apiErp.post<BaixaGravadaResposta>(`${base}/baixar`, corpo);
    },
    onSuccess: async (r) => {
      notifications.show({
        color: 'green',
        message:
          r.situacao === 'quitada'
            ? `Parcela ${rotuloParcela(p.parcela)} quitada.`
            : `Baixa parcial gravada: fica ${reais(r.saldo)} na parcela ${rotuloParcela(p.parcela)}.`,
      });
      aposBaixa();
      p.aoGravar?.();
      p.aoFechar();
      if (imprimirRecibo) await imprimirReciboBaixa(p.tipo, r.baixaId);
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErros(errosDaApi(e.campos));
      setErro((e as Error).message);
      // A parcela mudou (outra baixa, a versão): relê a sugestão com o saldo novo.
      if (e instanceof ErroRequisicao && (e.status === 409 || e.status === 422)) void sugestao.refetch();
    },
  });

  function salvar() {
    if (!s) return;
    setErro(null);
    const comum = {
      versao: s.versao,
      dataPagamento: data,
      // O vazio vai como zero, como a tela o conta (`numeroDoCampo`): o ausente faria a API gravar a sugestão.
      juros: textoDecimal(juros.trim() || '0') ?? juros,
      multa: textoDecimal(multa.trim() || '0') ?? multa,
      desconto: textoDecimal(desconto) ?? desconto,
      observacao: observacao.trim() || null,
    };
    const r = compensando
      ? validarDigitado(compensacaoSchema, {
          ...comum,
          creditoParcelaId: creditoId,
          valor: textoDecimal(valorPago) ?? valorPago,
        })
      : validarDigitado(baixaParcelaSchema, {
          ...comum,
          valorPago: textoDecimal(valorPago) ?? valorPago,
          contaCorrenteId,
          formaPagamentoId,
          imprimirRecibo,
        });
    if (!r.success) {
      const e = errosDoZod(r.error);
      // O campo do valor é um só na tela (o `valor` da compensação é o Valor pago).
      if (e.valor) e.valorPago = e.valor;
      return setErros(e);
    }
    if (acima) return setErros({ valorPago: `O valor passa do máximo (${reais(maximo)})` });
    setErros({});
    gravar.mutate(r.data);
  }

  if (sugestao.isError && !s) return <Alert color="red">{(sugestao.error as Error).message}</Alert>;
  return (
    <Stack gap="sm">
      {!s ? (
        <Skeleton h={160} />
      ) : (
        <>
          <Text size="sm" data-testid="baixa-resumo">
            {s.descricao}
            {s.pessoaNome ? ` – ${s.pessoaNome}` : ''}. Vencimento {formatarData(s.vencimento)}, valor{' '}
            {reais(s.valorLiquido)}, saldo <b>{reais(s.saldo)}</b>
            {s.diasJuros > 0 ? ` (${s.diasJuros} ${s.diasJuros === 1 ? 'dia' : 'dias'} de atraso)` : ''}.
          </Text>
          {creditos.length > 0 && (
            <SegmentedControl
              aria-label="Como recebe"
              value={modo}
              onChange={(v) => {
                setModo(v as ModoBaixa);
                setErros({});
              }}
              data={[
                { value: 'dinheiro', label: 'Recebimento' },
                { value: 'credito', label: 'Crédito do cliente' },
              ]}
            />
          )}
        </>
      )}
      <Grid>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <TextInput
            label="Data do pagamento"
            type="date"
            required
            max={hojeLocal()}
            value={data}
            onChange={(e) => setData(e.currentTarget.value)}
            error={erros.dataPagamento}
          />
        </Grid.Col>
        {compensando && (
          <Grid.Col span={{ base: 12, sm: 6 }}>
            <Select
              label="Crédito do cliente"
              required
              data={creditos.map((c) => ({
                value: c.parcelaId,
                label: `Conta ${c.contaCodigo} – ${c.descricao} (saldo ${reais(c.saldo)})`,
              }))}
              value={creditoId}
              onChange={(v) => {
                setCreditoId(v);
                const c = creditos.find((x) => x.parcelaId === v);
                if (c && maximoParcela)
                  setValorPago(paraCampo(dec(c.saldo).lt(dec(maximoParcela)) ? c.saldo : maximoParcela));
              }}
              error={erros.creditoParcelaId}
            />
          </Grid.Col>
        )}
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput
            label="Juros"
            placeholder="0,00"
            value={juros}
            onChange={(e) => setJuros(e.currentTarget.value)}
            error={erros.juros}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput
            label="Multa"
            placeholder="0,00"
            value={multa}
            onChange={(e) => setMulta(e.currentTarget.value)}
            error={erros.multa}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput
            label="Desconto"
            placeholder="0,00"
            value={desconto}
            onChange={(e) => setDesconto(e.currentTarget.value)}
            error={erros.desconto}
          />
        </Grid.Col>
        <Grid.Col span={12}>
          <TextInput
            label={compensando ? 'Valor compensado' : 'Valor pago'}
            required
            placeholder="0,00"
            value={valorPago}
            onChange={(e) => setValorPago(e.currentTarget.value)}
            description={
              maximo
                ? `Máximo ${reais(maximo)}${compensando && credito ? ' (o saldo da parcela com juros e multa, até o saldo do crédito)' : ' (saldo + juros + multa − desconto)'}; menor é baixa parcial.`
                : undefined
            }
            error={
              erros.valorPago ??
              (acima
                ? `O valor passa do máximo (${reais(maximo)})`
                : semPrincipal
                  ? 'Os juros e a multa passam do valor pago'
                  : undefined)
            }
          />
          {restante && (
            <Text size="sm" c="orange" mt={4} data-testid="baixa-parcial">
              Baixa parcial: fica {reais(restante)} em aberto na parcela.
            </Text>
          )}
        </Grid.Col>
        {!compensando && (
          <>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <Select
                label="Conta corrente"
                required
                searchable
                data={contasCorrentes}
                nothingFoundMessage="Nenhuma conta corrente ativa nesta loja"
                value={contaCorrenteId}
                onChange={setContaCorrenteId}
                error={erros.contaCorrenteId}
              />
            </Grid.Col>
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <Select
                label="Forma de pagamento"
                clearable
                searchable
                data={formas}
                value={formaPagamentoId}
                onChange={setFormaPagamentoId}
                error={erros.formaPagamentoId}
              />
            </Grid.Col>
          </>
        )}
        <Grid.Col span={12}>
          <TextInput
            label="Observação"
            maxLength={255}
            value={observacao}
            onChange={(e) => setObservacao(e.currentTarget.value)}
            error={erros.observacao}
          />
        </Grid.Col>
      </Grid>
      <Checkbox
        label="Imprimir recibo"
        checked={imprimirRecibo}
        onChange={(e) => setImprimirRecibo(e.currentTarget.checked)}
      />
      {erro && <Alert color="red">{erro}</Alert>}
      <Group justify="flex-end">
        <Button variant="default" onClick={p.aoFechar}>
          Cancelar
        </Button>
        <Button loading={gravar.isPending} disabled={!s || sugestao.isFetching} onClick={salvar}>
          {compensando ? 'Compensar' : p.tipo === 'receber' ? 'Receber' : 'Pagar'}
        </Button>
      </Group>
    </Stack>
  );
}

/**
 * A **Quitar selecionadas** (ERP 14.2): a mesma data, a mesma conta corrente (só as que valem em todas as lojas das
 * parcelas) e a forma; cada parcela pelo saldo, sem juros, multa nem desconto (quem cobra juros baixa a parcela
 * sozinha). Uma parcela já quitada ou cancelada recusa o lote inteiro, com a parcela apontada na mensagem.
 */
function BaixaLote(p: {
  tipo: TipoContaFinanceira;
  parcelas: ParcelaParaBaixa[];
  opcoes: OpcoesBaixa;
  aoFechar: () => void;
  aoGravar?: () => void;
}) {
  const aposBaixa = useAposBaixa(p.tipo);
  const lojas = [...new Set(p.parcelas.map((x) => x.lojaId))];
  const contasCorrentes = p.opcoes.contasCorrentes
    .filter((cc) => lojas.every((l) => contaCorrenteValeNaLoja(cc, l)))
    .map((cc) => ({ value: cc.id, label: cc.descricao }));
  const [data, setData] = useState(hojeLocal);
  const [contaCorrenteId, setContaCorrenteId] = useState<string | null>(
    contasCorrentes.length === 1 ? contasCorrentes[0]!.value : null,
  );
  const [formaPagamentoId, setFormaPagamentoId] = useState<string | null>(null);
  const [observacao, setObservacao] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const total = decTexto(
    p.parcelas.reduce((soma, x) => soma.plus(dec(x.saldo)), dec(0)),
    2,
  );

  const gravar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<LoteBaixadoResposta>(`/${RECURSO(p.tipo)}/baixar-lote`, corpo),
    onSuccess: (r) => {
      notifications.show({
        color: 'green',
        message: `${r.baixas.length} parcelas quitadas: ${reais(r.total)}.`,
      });
      aposBaixa();
      p.aoGravar?.();
      p.aoFechar();
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErros(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });

  function salvar() {
    setErro(null);
    const r = validarDigitado(baixaLoteSchema, {
      parcelaIds: p.parcelas.map((x) => x.parcelaId),
      dataPagamento: data,
      contaCorrenteId,
      formaPagamentoId,
      observacao: observacao.trim() || null,
    });
    if (!r.success) return setErros(errosDoZod(r.error));
    setErros({});
    gravar.mutate(r.data);
  }

  return (
    <Stack gap="sm">
      <Text size="sm" data-testid="lote-resumo">
        {p.parcelas.length} parcelas, pelo saldo de cada uma: total <b>{reais(total)}</b>. Sem juros, multa
        nem desconto (para cobrar juros, baixe a parcela sozinha).
      </Text>
      {erros.parcelaIds && <Alert color="red">{erros.parcelaIds}</Alert>}
      <Grid>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <TextInput
            label="Data do pagamento"
            type="date"
            required
            max={hojeLocal()}
            value={data}
            onChange={(e) => setData(e.currentTarget.value)}
            error={erros.dataPagamento}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <Select
            label="Conta corrente"
            required
            searchable
            data={contasCorrentes}
            nothingFoundMessage={
              lojas.length > 1
                ? 'Nenhuma conta corrente vale em todas as lojas das parcelas'
                : 'Nenhuma conta corrente ativa nesta loja'
            }
            value={contaCorrenteId}
            onChange={setContaCorrenteId}
            error={erros.contaCorrenteId}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <Select
            label="Forma de pagamento"
            clearable
            searchable
            data={p.opcoes.formas.map((f) => ({ value: f.id, label: f.descricao }))}
            value={formaPagamentoId}
            onChange={setFormaPagamentoId}
            error={erros.formaPagamentoId}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <TextInput
            label="Observação"
            maxLength={255}
            value={observacao}
            onChange={(e) => setObservacao(e.currentTarget.value)}
            error={erros.observacao}
          />
        </Grid.Col>
      </Grid>
      {erro && <Alert color="red">{erro}</Alert>}
      <Group justify="flex-end">
        <Button variant="default" onClick={p.aoFechar}>
          Cancelar
        </Button>
        <Button loading={gravar.isPending} onClick={salvar}>
          Quitar {p.parcelas.length} parcelas
        </Button>
      </Group>
    </Stack>
  );
}
