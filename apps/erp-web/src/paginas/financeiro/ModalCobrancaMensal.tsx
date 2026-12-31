import {
  alteracaoValorCobrancaSchema,
  cobrancaRecorrenteSchema,
  encerramentoCobrancaSchema,
  formaAceitaNaConta,
  MESES_A_FRENTE_COBRANCA,
  mesesDaCobranca,
  planoAceitoNaConta,
  ROTULO_COBRANCA_RECORRENTE,
  ROTULO_TIPO_CONTA,
  ROTULOS_TERMINO_COBRANCA,
  rotuloCompetencia,
  somarMesesCompetencia,
  TERMINO_MESES_PADRAO,
  TERMINOS_COBRANCA_RECORRENTE,
  validarDigitado,
  type CobrancaRecorrenteDetalhe,
  type PessoaOpcao,
  type RespostaCobrancaRecorrente,
  type TerminoCobrancaRecorrente,
  type TipoContaFinanceira,
} from '@genesis/shared';
import {
  Alert,
  Button,
  Checkbox,
  Grid,
  Group,
  Loader,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { useEu } from '../../auth/sessao';
import { textoDecimal } from '../../componentes/grade/decimal';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { errosDaApi, errosDoZod } from '../../util/erros';
import { reais } from '../vendas/comum';
import { API_CONTAS, hojeLocal, recursoConta, useOpcoesContas } from './contas-comum';

/** O que o formulário da conta já tem e o modal aproveita na criação (a pessoa, a descrição, o valor…). */
export interface InicialCobranca {
  pessoaId: string | null;
  /** A pessoa escolhida no formulário (o seletor mostra o nome sem consultar a API). */
  pessoa: PessoaOpcao | null;
  descricao: string;
  /** Como digitado (`150,00`). */
  valor: string;
  diaVencimento: number | null;
  lojaId: string | null;
  planoContasId: string | null;
  formaPagamentoId: string | null;
}

export type ModoCobranca = 'criar' | 'alterar' | 'encerrar';

/** O caminho da API da recorrência do tipo. */
export const apiCobrancas = (tipo: TipoContaFinanceira) => `${API_CONTAS[tipo]}/cobrancas-recorrentes`;

/** O mês seguinte ao de hoje (`aaaa-mm`): o padrão do primeiro mês e do "a partir de". */
const proximoMes = (hoje: string) => somarMesesCompetencia(`${hoje.slice(0, 7)}-01`, 1).slice(0, 7);

/**
 * O modal **Criar cobranças mensais** (receber) e **Repetir mensalmente** (pagar) (Fase 4, F4-B10; ERP 14.2, 14.3.1;
 * README do ERP › decisão 143). Na criação: a descrição com `{{mes}}` e `{{ano}}`, o valor, o dia do vencimento (1 a
 * 31: o dia que o mês não tem cai no último dia dele), o primeiro mês, o término (após N meses, em data ou
 * indeterminado), o plano, a loja e a forma; com término, todas as contas nascem de uma vez (o modal diz quantas), e a
 * indeterminada mantém sempre 3 meses à frente. O "Enviar cobrança automaticamente" fica desabilitado até a Fase 7
 * (F4-Q15). Na recorrência gravada: **Alterar valor a partir de <mês>** (só as contas em aberto e sem baixa mudam) e
 * **Encerrar recorrência** (cancela as futuras em aberto, com o motivo).
 */
export function ModalCobrancaMensal(p: {
  tipo: TipoContaFinanceira;
  modo: ModoCobranca;
  /** Na criação. */
  inicial?: InicialCobranca;
  /** Na alteração e no encerramento. */
  cobrancaId?: string | null;
  aoFechar: () => void;
  aoGravar?: (r: RespostaCobrancaRecorrente) => void;
}) {
  const titulo =
    p.modo === 'criar'
      ? ROTULO_COBRANCA_RECORRENTE[p.tipo].titulo
      : p.modo === 'alterar'
        ? 'Alterar valor da recorrência'
        : 'Encerrar recorrência';
  return (
    <Modal opened onClose={p.aoFechar} title={titulo} centered size="lg">
      {p.modo === 'criar' ? (
        <CriarCobranca tipo={p.tipo} inicial={p.inicial} aoFechar={p.aoFechar} aoGravar={p.aoGravar} />
      ) : (
        <MudarCobranca
          tipo={p.tipo}
          modo={p.modo}
          cobrancaId={p.cobrancaId ?? ''}
          aoFechar={p.aoFechar}
          aoGravar={p.aoGravar}
        />
      )}
    </Modal>
  );
}

function useGravarCobranca(
  tipo: TipoContaFinanceira,
  setErros: (e: Record<string, string>) => void,
  setErro: (e: string | null) => void,
  enviar: (corpo: unknown) => Promise<RespostaCobrancaRecorrente>,
  mensagem: (r: RespostaCobrancaRecorrente) => string,
  depois: (r: RespostaCobrancaRecorrente) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: enviar,
    onSuccess: (r) => {
      notifications.show({ color: 'green', message: mensagem(r) });
      void queryClient.invalidateQueries({ queryKey: ['listagem', recursoConta(tipo)] });
      void queryClient.invalidateQueries({ queryKey: [recursoConta(tipo)] });
      void queryClient.invalidateQueries({ queryKey: ['cobranca-recorrente', tipo, r.cobranca.id] });
      depois(r);
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErros(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });
}

/** O número digitado (o dia, os meses), ou `null` vazio ou inválido. */
const inteiro = (t: string): number | null => (/^\d{1,3}$/.test(t.trim()) ? Number(t.trim()) : null);

function CriarCobranca(p: {
  tipo: TipoContaFinanceira;
  inicial?: InicialCobranca;
  aoFechar: () => void;
  aoGravar?: (r: RespostaCobrancaRecorrente) => void;
}) {
  const eu = useEu();
  const opcoes = useOpcoesContas(p.tipo);
  const hoje = hojeLocal();
  const i = p.inicial;
  const [pessoaId, setPessoaId] = useState<string | null>(i?.pessoaId ?? null);
  const [descricaoModelo, setDescricao] = useState(
    i?.descricao ? `${i.descricao} {{mes}}/{{ano}}`.slice(0, 150) : 'Mensalidade {{mes}}/{{ano}}',
  );
  const [valor, setValor] = useState(i?.valor ?? '');
  const [dia, setDia] = useState(String(i?.diaVencimento ?? Number(hoje.slice(8, 10))));
  const [primeiroMes, setPrimeiroMes] = useState(proximoMes(hoje));
  const [terminoTipo, setTerminoTipo] = useState<TerminoCobrancaRecorrente>('apos_n_meses');
  const [terminoMeses, setTerminoMeses] = useState(String(TERMINO_MESES_PADRAO));
  const [terminoData, setTerminoData] = useState('');
  const [lojaId, setLojaId] = useState<string | null>(i?.lojaId ?? eu.lojas[0]?.id ?? null);
  const [planoContasId, setPlanoContasId] = useState<string | null>(i?.planoContasId ?? null);
  const [formaPagamentoId, setFormaPagamentoId] = useState<string | null>(i?.formaPagamentoId ?? null);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);

  const planos = (opcoes.data?.planos ?? [])
    .filter((x) => x.id === planoContasId || planoAceitoNaConta(x, p.tipo, lojaId))
    .map((x) => ({ value: x.id, label: `${x.codigo} - ${x.nome}` }));
  const formas = (opcoes.data?.formas ?? [])
    .filter((f) => f.id === formaPagamentoId || formaAceitaNaConta(f))
    .map((f) => ({ value: f.id, label: f.descricao }));
  const lojas = eu.lojas.map((l) => ({ value: l.id, label: `${l.codigo} - ${l.nome}` }));
  const [pessoa, setPessoa] = useState<PessoaOpcao | null>(i?.pessoa ?? null);

  const corpo = {
    pessoaId,
    descricaoModelo,
    valor: textoDecimal(valor) ?? valor,
    diaVencimento: inteiro(dia),
    primeiroMes,
    terminoTipo,
    terminoMeses: terminoTipo === 'apos_n_meses' ? inteiro(terminoMeses) : null,
    terminoData: terminoTipo === 'em_data' ? terminoData || null : null,
    planoContasId,
    lojaId,
    formaPagamentoId,
  };
  const valido = validarDigitado(cobrancaRecorrenteSchema, corpo);
  const quantos = valido.success ? mesesDaCobranca(valido.data) : null;
  const resumo = !valido.success
    ? null
    : quantos === null
      ? `Gera as contas de ${rotuloCompetencia(valido.data.primeiroMes)} até ${MESES_A_FRENTE_COBRANCA} meses à frente de hoje, e uma por mês depois disso, até você encerrar.`
      : `Gera ${quantos} conta(s) de uma vez, de ${rotuloCompetencia(valido.data.primeiroMes)} em diante, de ${reais(valido.data.valor)} cada.`;

  const gravar = useGravarCobranca(
    p.tipo,
    setErros,
    setErro,
    (c) => apiErp.post<RespostaCobrancaRecorrente>(apiCobrancas(p.tipo), c),
    (r) => `Recorrência criada: ${r.contas} conta(s) gerada(s).`,
    (r) => {
      p.aoGravar?.(r);
      p.aoFechar();
    },
  );

  function salvar() {
    setErro(null);
    if (!valido.success) {
      setErros(errosDoZod(valido.error));
      return;
    }
    setErros({});
    gravar.mutate(corpo);
  }

  return (
    <Stack gap="sm">
      <Grid>
        <Grid.Col span={12}>
          <SeletorPessoa
            label={ROTULO_TIPO_CONTA[p.tipo].pessoa}
            required
            value={pessoaId}
            pessoa={pessoa}
            onChange={(id, escolhida) => {
              setPessoaId(id);
              setPessoa(escolhida);
            }}
            error={erros.pessoaId}
          />
        </Grid.Col>
        <Grid.Col span={12}>
          <TextInput
            label="Descrição"
            description="{{mes}} vira o mês (01 a 12) e {{ano}} o ano de cada conta"
            required
            maxLength={150}
            value={descricaoModelo}
            onChange={(e) => setDescricao(e.currentTarget.value)}
            error={erros.descricaoModelo}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 6, sm: 4 }}>
          <TextInput
            label="Valor"
            required
            inputMode="decimal"
            value={valor}
            onChange={(e) => setValor(e.currentTarget.value)}
            error={erros.valor}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 6, sm: 4 }}>
          <TextInput
            label="Dia do vencimento"
            description="31 cai no último dia do mês"
            required
            inputMode="numeric"
            maxLength={2}
            value={dia}
            onChange={(e) => setDia(e.currentTarget.value)}
            error={erros.diaVencimento}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <TextInput
            label="Primeiro mês"
            type="month"
            required
            value={primeiroMes}
            onChange={(e) => setPrimeiroMes(e.currentTarget.value)}
            error={erros.primeiroMes}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          <Select
            label="Término"
            required
            allowDeselect={false}
            data={TERMINOS_COBRANCA_RECORRENTE.map((t) => ({ value: t, label: ROTULOS_TERMINO_COBRANCA[t] }))}
            value={terminoTipo}
            onChange={(t) => t && setTerminoTipo(t as TerminoCobrancaRecorrente)}
            error={erros.terminoTipo}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 6 }}>
          {terminoTipo === 'apos_n_meses' && (
            <TextInput
              label="Quantidade de meses"
              required
              inputMode="numeric"
              maxLength={3}
              value={terminoMeses}
              onChange={(e) => setTerminoMeses(e.currentTarget.value)}
              error={erros.terminoMeses}
            />
          )}
          {terminoTipo === 'em_data' && (
            <TextInput
              label="Data de término"
              type="date"
              required
              value={terminoData}
              onChange={(e) => setTerminoData(e.currentTarget.value)}
              error={erros.terminoData}
            />
          )}
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 4 }}>
          <Select
            label="Loja"
            required
            data={lojas}
            value={lojaId}
            onChange={setLojaId}
            allowDeselect={false}
            error={erros.lojaId}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 8 }}>
          <Select
            label="Plano de contas"
            required
            searchable
            data={planos}
            value={planoContasId}
            onChange={setPlanoContasId}
            placeholder={opcoes.isPending ? 'Carregando…' : 'Código ou nome'}
            error={erros.planoContasId}
          />
        </Grid.Col>
        <Grid.Col span={12}>
          <Select
            label={p.tipo === 'receber' ? 'Forma de pagamento' : 'Forma de pagamento prevista'}
            clearable
            searchable
            data={formas}
            value={formaPagamentoId}
            onChange={setFormaPagamentoId}
            error={erros.formaPagamentoId}
          />
        </Grid.Col>
        {p.tipo === 'receber' && (
          <Grid.Col span={12}>
            <Checkbox
              label="Enviar cobrança automaticamente"
              description="Chega na Fase 7 (o envio por e-mail e WhatsApp)"
              disabled
              checked={false}
              onChange={() => undefined}
            />
          </Grid.Col>
        )}
      </Grid>
      {resumo && (
        <Text size="sm" c="dimmed" data-testid="cobranca-resumo">
          {resumo}
        </Text>
      )}
      {erro && <Alert color="red">{erro}</Alert>}
      <Group justify="flex-end">
        <Button variant="default" onClick={p.aoFechar}>
          Cancelar
        </Button>
        <Button onClick={salvar} loading={gravar.isPending}>
          {ROTULO_COBRANCA_RECORRENTE[p.tipo].acao}
        </Button>
      </Group>
    </Stack>
  );
}

function MudarCobranca(p: {
  tipo: TipoContaFinanceira;
  modo: 'alterar' | 'encerrar';
  cobrancaId: string;
  aoFechar: () => void;
  aoGravar?: (r: RespostaCobrancaRecorrente) => void;
}) {
  const hoje = hojeLocal();
  const cobranca = useQuery({
    queryKey: ['cobranca-recorrente', p.tipo, p.cobrancaId],
    queryFn: ({ signal }) =>
      apiErp.get<CobrancaRecorrenteDetalhe>(`${apiCobrancas(p.tipo)}/${segmento(p.cobrancaId)}`, {
        sinal: signal,
      }),
  });
  const [valor, setValor] = useState('');
  const [aPartirDe, setAPartirDe] = useState(proximoMes(hoje));
  const [motivo, setMotivo] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);

  const gravar = useGravarCobranca(
    p.tipo,
    setErros,
    setErro,
    (c) =>
      p.modo === 'alterar'
        ? apiErp.put<RespostaCobrancaRecorrente>(`${apiCobrancas(p.tipo)}/${segmento(p.cobrancaId)}`, c)
        : apiErp.post<RespostaCobrancaRecorrente>(
            `${apiCobrancas(p.tipo)}/${segmento(p.cobrancaId)}/encerrar`,
            c,
          ),
    (r) =>
      (p.modo === 'alterar'
        ? `Valor alterado em ${r.contas} conta(s)${r.ignoradas ? `; ${r.ignoradas} paga(s), fora de Em aberto ou de loja sem acesso ficaram como estavam` : ''}`
        : `Recorrência encerrada: ${r.contas} conta(s) cancelada(s)${r.ignoradas ? `; ${r.ignoradas} com pagamento ou de loja sem acesso ficaram` : ''}`) +
      (r.geradas
        ? `; ${r.geradas} mês(es) antes de ${rotuloCompetencia(aPartirDe)} lançado(s) com o valor de antes.`
        : '.'),
    (r) => {
      p.aoGravar?.(r);
      p.aoFechar();
    },
  );

  const c = cobranca.data;
  if (cobranca.isPending) return <Loader size="sm" />;
  if (!c)
    return (
      <Alert color="red">{(cobranca.error as Error | null)?.message ?? 'Recorrência não encontrada.'}</Alert>
    );

  function salvar() {
    setErro(null);
    const corpo =
      p.modo === 'alterar'
        ? { versao: c!.versao, valor: textoDecimal(valor) ?? valor, aPartirDe }
        : { versao: c!.versao, aPartirDe, motivo };
    const r = validarDigitado(
      p.modo === 'alterar' ? alteracaoValorCobrancaSchema : encerramentoCobrancaSchema,
      corpo,
    );
    if (!r.success) {
      setErros(errosDoZod(r.error));
      return;
    }
    setErros({});
    gravar.mutate(corpo);
  }

  const encerrada = c.status === 'encerrada';
  return (
    <Stack gap="sm">
      <Text size="sm" data-testid="cobranca-atual">
        {c.descricaoModelo} · {c.pessoaNome} · {reais(c.valor)} todo dia {c.diaVencimento} ·{' '}
        {ROTULOS_TERMINO_COBRANCA[c.terminoTipo]}
        {c.ultimaCompetenciaGerada ? ` · gerada até ${rotuloCompetencia(c.ultimaCompetenciaGerada)}` : ''}
      </Text>
      {encerrada ? (
        <Alert color="gray">A recorrência já foi encerrada: ela não gera nem muda mais.</Alert>
      ) : (
        <Grid>
          {p.modo === 'alterar' && (
            <Grid.Col span={{ base: 6 }}>
              <TextInput
                label="Valor novo"
                required
                inputMode="decimal"
                value={valor}
                onChange={(e) => setValor(e.currentTarget.value)}
                error={erros.valor}
              />
            </Grid.Col>
          )}
          <Grid.Col span={{ base: 6 }}>
            <TextInput
              label="A partir de"
              type="month"
              required
              min={hoje.slice(0, 7)}
              value={aPartirDe}
              onChange={(e) => setAPartirDe(e.currentTarget.value)}
              error={erros.aPartirDe}
            />
          </Grid.Col>
          {p.modo === 'encerrar' && (
            <Grid.Col span={12}>
              <Textarea
                label="Motivo"
                required
                autosize
                minRows={2}
                maxLength={200}
                value={motivo}
                onChange={(e) => setMotivo(e.currentTarget.value)}
                error={erros.motivo}
              />
            </Grid.Col>
          )}
          <Grid.Col span={12}>
            <Text size="sm" c="dimmed">
              {p.modo === 'alterar'
                ? 'Mudam as contas desse mês em diante (do mês atual em diante) que estão em aberto e sem pagamento; as próximas nascem com o valor novo, e os meses antes dele que ainda não foram lançados nascem com o valor de agora.'
                : 'As contas desse mês em diante (do mês atual em diante) que estão em aberto e sem pagamento são canceladas, e os meses antes dele que ainda não foram lançados são lançados antes; a recorrência não gera mais.'}
            </Text>
          </Grid.Col>
        </Grid>
      )}
      {erro && <Alert color="red">{erro}</Alert>}
      <Group justify="flex-end">
        <Button variant="default" onClick={p.aoFechar}>
          {encerrada ? 'Fechar' : 'Cancelar'}
        </Button>
        {!encerrada && (
          <Button
            color={p.modo === 'encerrar' ? 'red' : undefined}
            onClick={salvar}
            loading={gravar.isPending}
          >
            {p.modo === 'alterar' ? 'Alterar valor' : 'Encerrar recorrência'}
          </Button>
        )}
      </Group>
    </Stack>
  );
}
