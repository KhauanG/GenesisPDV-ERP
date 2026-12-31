import {
  alteracaoContaSchema,
  dec,
  formaAceitaNaConta,
  gravacaoContaSchema,
  planoAceitoNaConta,
  RECURSO_CONTAS,
  ROTULO_COBRANCA_RECORRENTE,
  ROTULO_TIPO_CONTA,
  ROTULOS_ORIGEM_FILTRO_CONTA,
  ROTULOS_SITUACAO_PARCELA,
  type AnexoConta,
  type ContaFinanceiraDetalhe,
  type OrigemContaFinanceira,
  type PessoaOpcao,
  type TipoContaFinanceira,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Grid,
  Select,
  Stack,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { useCadastro } from '../../componentes/cadastro';
import { FormularioEntidade } from '../../componentes/FormularioEntidade';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { useLojaContexto } from '../../layout/lojaContexto';
import { NaoEncontrado } from '../Erros';
import { reais } from '../vendas/comum';
import { AnexosConta } from './AnexosConta';
import { API_CONTAS, hojeLocal, ROTA_CONTAS, useOpcoesContas } from './contas-comum';
import {
  errosDaLinha,
  faltaParaOTotal,
  GeradorParcelas,
  GradeParcelas,
  juntarGeradas,
  linhasDoDetalhe,
  linhaVazia,
  parcelaParaCorpo,
  type LinhaParcela,
} from './GradeParcelas';
import { ModalCobrancaMensal, type ModoCobranca } from './ModalCobrancaMensal';
import { ModalRenegociacao } from './ModalRenegociacao';
import { ParcelasConta, parcelaBaixavel } from './ParcelasConta';

/**
 * O formulário das contas a pagar e a receber (Fase 4, F4-B9; ERP 14.2, 14.3, 14.5; README do ERP › decisão 142): o
 * cabeçalho, a grade de parcelas (a parcela única ou o gerador das múltiplas), os anexos e, na conta gravada, a aba
 * **Parcelas e baixas** (Baixar, Estornar baixa, Cancelar parcela, Imprimir recibo). A origem automática (o
 * recebimento, a nota, a venda, o caixa) trava pessoa, loja, forma, descrição, documento, datas e os valores das
 * parcelas: mudam o plano, as observações e o vencimento, o código e a observação das parcelas (a API confere de novo).
 * A duplicidade provável (409 `DUPLICIDADE_PROVAVEL`) pede a confirmação e grava de novo com ela; os avisos do código de
 * barras/PIX voltam da gravação e aparecem como aviso. A recorrência mensal (F4-B10; README do ERP › decisão 143): na
 * conta nova, **Criar cobranças mensais** (receber) ou **Repetir mensalmente** (pagar) abre o modal com o que já foi
 * digitado; na conta gerada por uma recorrência, **Alterar valor da recorrência** e **Encerrar recorrência**.
 */

interface Valores extends Record<string, unknown> {
  pessoaId: string | null;
  descricao: string;
  documento: string;
  lojaId: string | null;
  planoContasId: string | null;
  dataLancamento: string;
  /** `aaaa-mm`. */
  competencia: string;
  formaPagamentoId: string | null;
  observacoes: string;
  parcelas: LinhaParcela[];
  anexos: AnexoConta[];
}

/** A pessoa gravada no seletor (o nome vem do detalhe; o seletor não pede a API para mostrá-la). */
const pessoaDoDetalhe = (d: ContaFinanceiraDetalhe | undefined): PessoaOpcao | null =>
  d?.pessoaId
    ? {
        id: d.pessoaId,
        codigo: 0,
        tipo: 'PJ',
        nome: d.pessoaNome ?? '',
        apelido: null,
        cpfCnpj: null,
        ativa: true,
        excluida: false,
      }
    : null;

const ABAS_DO_ERRO = (campos: Record<string, string>) =>
  Object.keys(campos).some((c) => c === 'anexoIds' || c.startsWith('anexoIds.')) ? 'anexos' : 'dados';

export function FormularioConta({ tipo }: { tipo: TipoContaFinanceira }) {
  const { id, aba } = useParams();
  const pode = usePode();
  const eu = useEu();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { lojaId: lojaContexto } = useLojaContexto();
  const recurso = RECURSO_CONTAS[tipo];
  const rota = ROTA_CONTAS[tipo];
  const rotulos = ROTULO_TIPO_CONTA[tipo];
  const hoje = hojeLocal();
  const opcoes = useOpcoesContas(tipo);
  const confirmarDuplicidade = useRef(false);
  const [multiplas, setMultiplas] = useState(false);
  const [totalEsperado, setTotalEsperado] = useState<string | null>(null);
  const [mostrarErros, setMostrarErros] = useState(false);
  const [renegociar, setRenegociar] = useState(false);
  const [cobranca, setCobranca] = useState<ModoCobranca | null>(null);
  const [pessoaEscolhida, setPessoaEscolhida] = useState<PessoaOpcao | null>(null);
  // A recorrência criada da conta nova: volta à lista depois do render que desliga o aviso de saída (o `navigate` no
  // mesmo passo do `resetDirty` ainda acharia o formulário sujo e perguntaria "Descartar alterações?").
  const [voltarALista, setVoltarALista] = useState(false);
  useEffect(() => {
    if (voltarALista) navigate(rota);
  }, [voltarALista, navigate, rota]);
  // A aba vai na rota da conta gravada (`/:id/parcelas`); na nova (`/novo`, sem aba na rota), fica na tela.
  const [abaNova, setAbaNova] = useState('dados');
  const abaAtiva = id ? (aba === 'parcelas' || aba === 'anexos' ? aba : 'dados') : abaNova;
  const setAba = (a: string) =>
    id ? navigate(`${rota}/${id}${a === 'dados' ? '' : `/${a}`}`, { replace: true }) : setAbaNova(a);

  const form = useForm<Valores>({
    mode: 'controlled',
    initialValues: {
      pessoaId: null,
      descricao: '',
      documento: '',
      lojaId: lojaContexto ?? eu.lojas[0]?.id ?? null,
      planoContasId: null,
      dataLancamento: hoje,
      competencia: hoje.slice(0, 7),
      formaPagamentoId: null,
      observacoes: '',
      // O vencimento da parcela única abre vazio: o código de barras colado preenche o vencimento vazio (ERP 14.5).
      parcelas: [linhaVazia()],
      anexos: [],
    },
  });

  const c = useCadastro<ContaFinanceiraDetalhe, Valores>({
    api: API_CONTAS[tipo],
    rota,
    recurso,
    id,
    form,
    paraValores: (d) => ({
      pessoaId: d.pessoaId,
      descricao: d.descricao,
      documento: d.documento ?? '',
      lojaId: d.lojaId,
      planoContasId: d.planoContasId,
      dataLancamento: d.dataLancamento,
      competencia: d.competencia.slice(0, 7),
      formaPagamentoId: d.formaPagamentoId,
      observacoes: d.observacoes ?? '',
      parcelas: linhasDoDetalhe(d.parcelas),
      anexos: d.anexos,
    }),
    paraCorpo: (v) => ({
      pessoaId: v.pessoaId,
      descricao: v.descricao,
      documento: v.documento,
      lojaId: v.lojaId,
      planoContasId: v.planoContasId,
      dataLancamento: v.dataLancamento,
      competencia: v.competencia,
      formaPagamentoId: v.formaPagamentoId,
      observacoes: v.observacoes,
      parcelas: v.parcelas.map(parcelaParaCorpo),
      anexoIds: v.anexos.map((a) => a.id),
      confirmarDuplicidade: confirmarDuplicidade.current,
    }),
    schemaCriar: gravacaoContaSchema,
    schemaAlterar: alteracaoContaSchema,
    aoErroCampos: (campos) => setAba(ABAS_DO_ERRO(campos)),
    aoGravar: (d) => {
      setTotalEsperado(null);
      setMultiplas(false);
      setMostrarErros(false);
      for (const a of d.avisos ?? []) notifications.show({ color: 'yellow', title: 'Atenção', message: a });
    },
  });

  // A duplicidade provável: a API pede a confirmação (409 DUPLICIDADE_PROVAVEL) e a tela pergunta antes de gravar de novo.
  useEffect(() => {
    const e = c.erro;
    if (!(e instanceof ErroRequisicao) || e.corpo.detalhes?.codigo !== 'DUPLICIDADE_PROVAVEL') return;
    modals.openConfirmModal({
      title: 'Conta parecida já lançada',
      children: <Text size="sm">{e.message}</Text>,
      labels: { confirm: 'Lançar mesmo assim', cancel: 'Cancelar' },
      onConfirm: () => {
        confirmarDuplicidade.current = true;
        c.salvar();
        confirmarDuplicidade.current = false;
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.erro]);

  const desfazer = useMutation({
    mutationFn: () => apiErp.post(`${API_CONTAS[tipo]}/${segmento(id)}/desfazer-renegociacao`, {}),
    onSuccess: () => {
      form.resetDirty();
      notifications.show({ color: 'green', message: 'Renegociação desfeita: as parcelas antigas voltaram.' });
      void queryClient.invalidateQueries({ queryKey: ['listagem', recurso] });
      void queryClient.invalidateQueries({ queryKey: [recurso] });
      navigate(rota);
    },
    onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
  });

  if (c.naoEncontrado) return <NaoEncontrado inicio={rota} />;
  const d = c.registro.data;
  const v = form.getValues();
  const travadoOrigem = !c.novo && !!d && !d.edicao.valores;
  const somenteLeitura = !pode(c.novo ? `${recurso}.criar` : `${recurso}.editar`);
  const falta = faltaParaOTotal(v.parcelas, totalEsperado);
  const naoFecha = falta !== null && !dec(falta).isZero();

  const lojas = eu.lojas.map((l) => ({
    value: l.id,
    label: `${l.codigo} - ${l.nome}${l.treino ? ' (treino)' : ''}`,
  }));
  if (d && !lojas.some((l) => l.value === d.lojaId)) lojas.push({ value: d.lojaId, label: d.lojaNome });
  const planos = (opcoes.data?.planos ?? [])
    .filter((p) => p.id === v.planoContasId || planoAceitoNaConta(p, tipo, v.lojaId))
    .map((p) => ({ value: p.id, label: `${p.codigo} - ${p.nome}` }));
  if (d && !planos.some((p) => p.value === d.planoContasId))
    planos.push({ value: d.planoContasId, label: `${d.planoContasCodigo} - ${d.planoContasNome}` });
  const formas = (opcoes.data?.formas ?? [])
    .filter((f) => f.id === v.formaPagamentoId || formaAceitaNaConta(f))
    .map((f) => ({ value: f.id, label: f.descricao }));
  if (d?.formaPagamentoId && !formas.some((f) => f.value === d.formaPagamentoId))
    formas.push({ value: d.formaPagamentoId, label: d.formaPagamentoDescricao ?? 'Forma' });

  function salvar() {
    setMostrarErros(true);
    const comErro = v.parcelas.some((l) => Object.keys(errosDaLinha(l)).length > 0);
    if (comErro || naoFecha) {
      setAba('dados');
      if (naoFecha)
        notifications.show({
          color: 'red',
          message: 'A soma das parcelas não fecha com o total: ajuste antes de gravar.',
        });
      return;
    }
    c.salvar();
  }

  const abertas = (d?.parcelas ?? []).filter(parcelaBaixavel);
  const podeRenegociar =
    !!d && !!d.pessoaId && abertas.length > 0 && pode(`${recurso}.criar`) && pode(`${recurso}.editar`);
  const podeRecorrencia = c.novo && pode(`${recurso}.criar`);
  const recorrenciaId = d?.cobrancaRecorrenteId ?? null;
  const podeAlterarRecorrencia = !!recorrenciaId && pode(`${recurso}.editar`);
  const podeEncerrarRecorrencia = podeAlterarRecorrencia && pode(`${recurso}.excluir`);
  const podeDesfazer =
    !!d && d.origem === 'renegociacao' && pode(`${recurso}.criar`) && pode(`${recurso}.editar`);
  const podeExcluir =
    !c.novo &&
    !!d &&
    pode(`${recurso}.excluir`) &&
    d.edicao.excluir &&
    !d.parcelas.some((p) => p.comBaixa || p.situacao === 'renegociada');
  const errosParcelas = Object.entries(form.errors)
    .filter(([k]) => k === 'parcelas' || k.startsWith('parcelas.'))
    .map(([k, m]) => {
      const i = /^parcelas\.(\d+)/.exec(k)?.[1];
      return i === undefined ? String(m) : `Parcela ${Number(i) + 1}: ${String(m)}`;
    });

  const situacao = d
    ? (() => {
        const s = d.parcelas.map((p) => p.situacaoExibida);
        const atrasada = s.includes('atrasada');
        if (atrasada) return { rotulo: ROTULOS_SITUACAO_PARCELA.atrasada, cor: 'red' };
        if (s.every((x) => x === 'quitada' || x === 'cancelada' || x === 'renegociada'))
          return { rotulo: 'Encerrada', cor: 'green' };
        return { rotulo: 'Em aberto', cor: 'blue' };
      })()
    : null;

  const dados = (
    <Grid>
      {travadoOrigem && d && (
        <Grid.Col span={12}>
          <Alert color="blue" variant="light">
            Conta de origem automática ({rotuloOrigem(d.origem)}): a pessoa, a loja, os valores e as datas vêm
            do documento de origem. Mudam o plano de contas, as observações e o vencimento, o código e a
            observação das parcelas; para mudar os valores, estorne o documento de origem.
          </Alert>
        </Grid.Col>
      )}
      {d?.vendaId && (
        <Grid.Col span={12}>
          <Text size="sm">
            Venda:{' '}
            {pode('vendas.ver') ? (
              <Anchor component={Link} to={`/vendas/${d.vendaId}`}>
                {d.vendaNumeroExibicao ?? 'abrir'}
              </Anchor>
            ) : (
              (d.vendaNumeroExibicao ?? '—')
            )}
          </Text>
        </Grid.Col>
      )}
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <SeletorPessoa
          label={rotulos.pessoa}
          required={!d || !!d.pessoaId || d.edicao.pessoaLoja}
          value={v.pessoaId}
          pessoa={pessoaDoDetalhe(d)}
          onChange={(pessoaId, pessoa) => {
            form.setFieldValue('pessoaId', pessoaId);
            setPessoaEscolhida(pessoa);
          }}
          disabled={travadoOrigem}
          error={form.errors.pessoaId}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <TextInput
          label="Descrição"
          required
          maxLength={150}
          disabled={travadoOrigem}
          {...form.getInputProps('descricao')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 6, sm: 3 }}>
        <TextInput
          label="Nº documento"
          maxLength={40}
          placeholder="NF, boleto, contrato"
          disabled={travadoOrigem}
          {...form.getInputProps('documento')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 6, sm: 3 }}>
        <Select
          label="Loja"
          required
          data={lojas}
          allowDeselect={false}
          disabled={travadoOrigem}
          {...form.getInputProps('lojaId')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <Select
          label="Plano de contas"
          required
          searchable
          data={planos}
          placeholder={opcoes.isPending ? 'Carregando…' : 'Código ou nome'}
          nothingFoundMessage="Nenhum plano analítico desta loja"
          {...form.getInputProps('planoContasId')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 6, sm: 3 }}>
        <TextInput
          label="Data de lançamento"
          type="date"
          required
          disabled={travadoOrigem}
          {...form.getInputProps('dataLancamento')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 6, sm: 3 }}>
        <TextInput
          label="Competência"
          type="month"
          required
          disabled={travadoOrigem}
          {...form.getInputProps('competencia')}
        />
      </Grid.Col>
      <Grid.Col span={{ base: 12, sm: 6 }}>
        <Select
          label={tipo === 'receber' ? 'Forma de pagamento' : 'Forma de pagamento prevista'}
          clearable
          searchable
          data={formas}
          disabled={travadoOrigem}
          {...form.getInputProps('formaPagamentoId')}
        />
      </Grid.Col>
      <Grid.Col span={12}>
        <Textarea
          label="Observações"
          autosize
          minRows={2}
          maxLength={2000}
          {...form.getInputProps('observacoes')}
        />
      </Grid.Col>
      <Grid.Col span={12}>
        <Stack gap="xs">
          {!travadoOrigem && !somenteLeitura && (
            <Checkbox
              label="Lançar múltiplas parcelas"
              checked={multiplas}
              onChange={(e) => {
                setMultiplas(e.currentTarget.checked);
                if (!e.currentTarget.checked) setTotalEsperado(null);
              }}
            />
          )}
          {multiplas && (
            <GeradorParcelas
              vencimentoPadrao={hoje}
              aoGerar={(novas, total) => {
                // As parcelas fixas (com baixa) não saem nem mudam de posição: ficam as linhas até a última fixa,
                // como estão, e as geradas trocam as que vêm depois (`juntarGeradas`).
                const j = juntarGeradas(v.parcelas, novas);
                form.setFieldValue('parcelas', j.linhas);
                setTotalEsperado(j.mantidas ? null : total);
                if (j.abertasMantidas)
                  notifications.show({
                    color: 'yellow',
                    title: 'Atenção',
                    message: `As parcelas até a ${j.mantidas} ficam como estão: a parcela com baixa ou fora de Em aberto não sai nem muda de lugar, e as geradas entram depois dela.`,
                  });
              }}
            />
          )}
          <GradeParcelas
            tipo={tipo}
            linhas={v.parcelas}
            aoMudar={(linhas) => form.setFieldValue('parcelas', linhas)}
            totalEsperado={totalEsperado}
            valoresEditaveis={!travadoOrigem}
            comSituacao={!c.novo}
            mostrarErros={mostrarErros}
            somenteLeitura={somenteLeitura}
            hoje={hoje}
            aoRecusar={(m) => notifications.show({ color: 'red', message: m })}
          />
          {errosParcelas.length > 0 && (
            <Alert color="red" variant="light">
              {errosParcelas.map((m) => (
                <Text key={m} size="sm">
                  {m}
                </Text>
              ))}
            </Alert>
          )}
          {!c.novo && d && (
            <Text size="sm" c="dimmed">
              Valor total gravado: {reais(d.valorTotal)}
            </Text>
          )}
        </Stack>
      </Grid.Col>
    </Grid>
  );

  return (
    <>
      <FormularioEntidade
        titulo={c.novo ? `Nova conta a ${tipo}` : d ? `Conta ${d.codigo} – ${d.descricao}` : 'Conta'}
        codigo={d?.codigo}
        situacao={situacao}
        alteradoEm={d?.atualizadoEm}
        alteradoPor={d?.atualizadoPorNome}
        carregando={!c.novo && c.registro.isPending}
        salvando={c.salvando}
        somenteLeitura={somenteLeitura}
        sujo={form.isDirty() && !voltarALista}
        rotaVoltar={rota}
        rotaNovo={!c.novo && pode(`${recurso}.criar`) ? `${rota}/novo` : undefined}
        aoSalvar={salvar}
        aoExcluir={podeExcluir ? c.excluir : undefined}
        erro={
          c.erro instanceof ErroRequisicao && c.erro.corpo.detalhes?.codigo === 'DUPLICIDADE_PROVAVEL'
            ? null
            : c.erro
        }
        aoRecarregar={c.recarregar}
        // As baixas, o cancelamento e a renegociação ficam na trilha da conta (o registro é a conta).
        historico={d ? { entidade: 'contas_financeiras', registroId: d.id } : undefined}
        acoesExtras={
          <>
            {podeRecorrencia && (
              <Button variant="default" onClick={() => setCobranca('criar')}>
                {ROTULO_COBRANCA_RECORRENTE[tipo].acao}
              </Button>
            )}
            {podeAlterarRecorrencia && (
              <Button variant="default" onClick={() => setCobranca('alterar')}>
                Alterar valor da recorrência
              </Button>
            )}
            {podeEncerrarRecorrencia && (
              <Button variant="default" color="red" onClick={() => setCobranca('encerrar')}>
                Encerrar recorrência
              </Button>
            )}
            {podeRenegociar && (
              <Button variant="default" onClick={() => setRenegociar(true)}>
                Renegociar
              </Button>
            )}
            {podeDesfazer && (
              <Button
                variant="default"
                color="red"
                loading={desfazer.isPending}
                onClick={() =>
                  modals.openConfirmModal({
                    title: 'Desfazer a renegociação',
                    children: (
                      <Text size="sm">
                        Esta conta é excluída e as parcelas renegociadas voltam à situação pelas baixas que
                        tinham.
                      </Text>
                    ),
                    labels: { confirm: 'Desfazer', cancel: 'Voltar' },
                    confirmProps: { color: 'red' },
                    onConfirm: () => desfazer.mutate(),
                  })
                }
              >
                Desfazer renegociação
              </Button>
            )}
          </>
        }
        abaAtiva={abaAtiva}
        aoMudarAba={setAba}
        abas={[
          {
            valor: 'dados',
            rotulo: 'Dados',
            comErro: Object.keys(form.errors).some((k) => k !== 'anexoIds') || (mostrarErros && naoFecha),
            conteudo: dados,
          },
          ...(d
            ? [
                {
                  valor: 'parcelas',
                  rotulo: 'Parcelas e baixas',
                  consulta: true,
                  conteudo: <ParcelasConta tipo={tipo} conta={d} aoMudar={c.aplicar} />,
                },
              ]
            : []),
          {
            valor: 'anexos',
            rotulo: `Anexos${v.anexos.length ? ` (${v.anexos.length})` : ''}`,
            comErro: !!form.errors.anexoIds,
            conteudo: (
              <AnexosConta
                tipo={tipo}
                lojaId={v.lojaId}
                anexos={v.anexos}
                aoMudar={(anexos) => form.setFieldValue('anexos', anexos)}
                somenteLeitura={somenteLeitura}
              />
            ),
          },
        ]}
      />
      {cobranca && (
        <ModalCobrancaMensal
          tipo={tipo}
          modo={cobranca}
          cobrancaId={recorrenciaId}
          inicial={{
            pessoaId: v.pessoaId,
            pessoa: pessoaEscolhida?.id === v.pessoaId ? pessoaEscolhida : pessoaDoDetalhe(d),
            descricao: v.descricao.trim(),
            valor: v.parcelas[0]?.valor ?? '',
            diaVencimento: diaDaGrade(v.parcelas[0]?.vencimento),
            lojaId: v.lojaId,
            planoContasId: v.planoContasId,
            formaPagamentoId: v.formaPagamentoId,
          }}
          aoFechar={() => setCobranca(null)}
          aoGravar={() => {
            if (cobranca !== 'criar') {
              // O valor ou a situação da conta aberta pode ter mudado (e a versão dela).
              c.recarregar();
              return;
            }
            // As contas nasceram da recorrência: a conta digitada não é gravada à parte.
            form.resetDirty();
            setVoltarALista(true);
          }}
        />
      )}
      {renegociar && d && (
        <ModalRenegociacao
          tipo={tipo}
          parcelas={abertas.map((p) => ({
            parcelaId: p.id,
            contaCodigo: d.codigo,
            numero: p.numero,
            quantidadeParcelas: p.quantidadeParcelas,
            saldo: p.saldo,
            lojaId: d.lojaId,
            planoContasId: d.planoContasId,
            pessoaNome: d.pessoaNome,
          }))}
          aoFechar={() => setRenegociar(false)}
        />
      )}
    </>
  );
}

/** O dia do vencimento digitado na grade (`dd/mm/aaaa`), o padrão do dia da recorrência. */
function diaDaGrade(vencimento: string | undefined): number | null {
  const dia = /^(\d{2})\/\d{2}\/\d{4}$/.exec(vencimento ?? '')?.[1];
  return dia ? Number(dia) : null;
}

/** O rótulo da origem gravada (as do filtro; as outras automáticas são "Integração"). */
function rotuloOrigem(origem: OrigemContaFinanceira): string {
  const rotulos = ROTULOS_ORIGEM_FILTRO_CONTA as Record<string, string>;
  if (origem === 'venda') return 'Venda';
  return rotulos[origem] ?? ROTULOS_ORIGEM_FILTRO_CONTA.integracao;
}

export function FormularioContaPagar() {
  return <FormularioConta tipo="pagar" />;
}

export function FormularioContaReceber() {
  return <FormularioConta tipo="receber" />;
}
