import {
  conferirParcelasNota,
  hojeNoFuso,
  PARCELAS_MAXIMO_NOTA_ENTRADA,
  type NotaEntradaDetalhe,
  type ReferenciaFinanceiroNota,
} from '@genesis/shared';
import { Alert, Button, Checkbox, Group, Modal, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconCash, IconDeviceFloppy, IconInfoCircle } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { dataDaGrade, dataParaGrade, textoDecimal } from '../../componentes/grade/decimal';
import { errosDaApi } from '../../util/erros';
import { formatarData } from '../../util/formato';
import { errosDaLinha, linhaVazia, paraCampo, type LinhaParcela } from '../financeiro/GradeParcelas';
import { reais } from '../vendas/comum';
import {
  BlocoFinanceiroEntrada,
  financeiroDoDetalhe,
  financeiroVazio,
  parcelaUnicaPadrao,
  ResumoFinanceiroEntrada,
  type ValoresFinanceiroEntrada,
} from './FinanceiroEntrada';

/**
 * A aba Financeiro da NF-e de fornecedor (Fase 4, F4-B14; ERP 13.4; README do ERP › decisão 147), no lugar da aba
 * Duplicatas: a grade nasce das duplicatas do XML (`cobr/dup`: número, vencimento e valor; "Gerar financeiro" marcado
 * quando há duplicata, o plano "Compra de mercadorias"), é editável (número, vencimento, valor e código de barras/PIX;
 * até 120 parcelas) e é gravada com "Salvar financeiro" (`PUT /notas-entrada/:id/financeiro`, com "Contas a pagar:
 * Criar"; sem ela, quem importa a nota completa só o vencimento que falta, D301 (A)); as duplicatas ficam abaixo como a
 * cópia do XML, que não muda. Sem duplicata, a caixa marcada começa pela
 * parcela única do recebimento manual (F4-B13: hoje + 30; o gerador de 1 a 60). A duplicata sem vencimento fica vazia
 * na grade, com a sugestão da emissão + 30 dias (F4-Q8 = D301 (A)), e a soma é conferida com o líquido da fatura
 * (`cobr/fat/vLiq`) ou o total da nota: diferente, a tela avisa com a diferença e o Movimentar pede a confirmação (a
 * conta fica com a soma das parcelas). Por salvar, a aba avisa a pendência (`aoPendente`) e o Movimentar espera. Na
 * nota movimentada ou estornada, a conta gerada (`ResumoFinanceiroEntrada`) e, sem conta, o "Gerar financeiro"
 * (F4-Q7 = D300 (A)) com a grade das duplicatas.
 */

/** As parcelas como o contrato da NF-e espera: o vencimento vazio vai `null` (a duplicata sem `dVenc`). */
export function parcelasNotaParaCorpo(linhas: readonly LinhaParcela[]) {
  return linhas.map((l) => ({
    vencimento: dataDaGrade(l.vencimento) ?? (l.vencimento.trim() ? l.vencimento : null),
    valor: textoDecimal(l.valor) ?? l.valor,
    codigoBarrasPix: l.codigoBarrasPix.trim() || null,
    documento: (l.documento ?? '').trim() || null,
  }));
}

/** O bloco no corpo do `PUT /financeiro` (sem a versão); desmarcado, só `gerar: false`. */
export function financeiroNotaParaCorpo(v: ValoresFinanceiroEntrada) {
  if (!v.gerar) return { gerar: false };
  return {
    gerar: true,
    planoContasId: v.planoContasId,
    formaPagamentoId: v.formaPagamentoId,
    parcelas: parcelasNotaParaCorpo(v.parcelas),
  };
}

/**
 * O que impede a gravação: nenhuma parcela, mais de 120 ou uma linha com erro. O vencimento **vazio** grava (a
 * duplicata sem a data; o Movimentar o pede), e a soma diferente da referência também (só pede confirmação).
 */
export function problemaFinanceiroNota(v: ValoresFinanceiroEntrada): string | null {
  if (!v.gerar) return null;
  if (!v.parcelas.length) return 'Informe as parcelas do financeiro.';
  if (v.parcelas.length > PARCELAS_MAXIMO_NOTA_ENTRADA)
    return `Até ${PARCELAS_MAXIMO_NOTA_ENTRADA} parcelas no financeiro.`;
  const comErro = v.parcelas.some((l) => {
    const e = errosDaLinha(l);
    if (dataDaGrade(l.vencimento) === null) delete e.vencimento;
    return Object.keys(e).length > 0;
  });
  return comErro ? 'Confira as parcelas do financeiro destacadas.' : null;
}

/** A conferência da grade (a mesma da API): o vencimento que falta e a soma contra a referência. */
export function conferenciaDaGrade(v: ValoresFinanceiroEntrada, referencia: ReferenciaFinanceiroNota) {
  return conferirParcelasNota(
    v.parcelas.map((l) => ({
      vencimento: dataDaGrade(l.vencimento) ?? null,
      valor: textoDecimal(l.valor) ?? '0',
    })),
    referencia,
  );
}

/** As parcelas sem vencimento com a sugestão (a emissão + 30 dias). */
function comVencimentoSugerido(v: ValoresFinanceiroEntrada, sugerido: string): ValoresFinanceiroEntrada {
  return {
    ...v,
    parcelas: v.parcelas.map((l) =>
      l.vencimento.trim() ? l : { ...l, vencimento: dataParaGrade(sugerido) },
    ),
  };
}

/** A grade das duplicatas do XML (o "Gerar financeiro" da nota movimentada começa por ela). */
function linhasDasDuplicatas(nota: NotaEntradaDetalhe): LinhaParcela[] {
  return nota.duplicatas.map((d) => ({
    ...linhaVazia(d.vencimento ? dataParaGrade(d.vencimento) : ''),
    valor: paraCampo(d.valor),
    documento: d.numero ?? '',
  }));
}

/** O que a grade diz da referência e do que falta (vencimento, soma), acima da grade. */
function AvisosGrade({
  nota,
  valor,
  aoPreencher,
}: {
  nota: NotaEntradaDetalhe;
  valor: ValoresFinanceiroEntrada;
  /** Preenche os vencimentos vazios com a sugestão; ausente = só lendo. */
  aoPreencher?: () => void;
}) {
  const f = nota.financeiro;
  const conf = conferenciaDaGrade(valor, f.referencia);
  return (
    <Stack gap="xs">
      <Text size="sm" data-testid="referencia-financeiro">
        A soma das parcelas confere com {f.referencia.rotulo}: <b>{reais(f.referencia.valor)}</b>
        {f.fatura &&
          ` (fatura ${f.fatura.numero ?? 'sem número'}: original ${f.fatura.valorOriginal ? reais(f.fatura.valorOriginal) : '—'}, desconto ${f.fatura.valorDesconto ? reais(f.fatura.valorDesconto) : '—'})`}
        .
      </Text>
      {!f.faturaLida && (
        <Alert color="yellow" variant="light" p="xs">
          O XML guardado não pôde ser lido agora: a soma foi conferida com o total da nota. O Movimentar
          confere de novo com a fatura do XML.
        </Alert>
      )}
      {conf.semVencimento.length > 0 && (
        <Alert
          color="yellow"
          variant="light"
          icon={<IconAlertTriangle size={18} />}
          data-testid="aviso-sem-vencimento"
        >
          <Stack gap={6}>
            <Text size="sm">
              {conf.problema} Sugestão: a emissão + 30 dias ({formatarData(f.vencimentoSugerido)}).
            </Text>
            {aoPreencher && (
              <Group>
                <Button size="xs" variant="light" onClick={aoPreencher}>
                  Usar {formatarData(f.vencimentoSugerido)} nas parcelas sem vencimento
                </Button>
              </Group>
            )}
          </Stack>
        </Alert>
      )}
      {conf.divergencia && (
        <Alert
          color="yellow"
          variant="light"
          icon={<IconAlertTriangle size={18} />}
          data-testid="aviso-divergencia"
        >
          {conf.divergencia.replace(
            'Confirme para lançar',
            'O Movimentar pede a confirmação e, confirmado, lança',
          )}
        </Alert>
      )}
    </Stack>
  );
}

/**
 * Os vencimentos que faltam, para quem importa a nota sem "Contas a pagar: Criar" (D301 (A): o estoquista confere o
 * boleto do fornecedor e completa a data): a grade fica só para ler, e só as parcelas que vieram sem vencimento ganham o
 * campo da data (a API aceita só isso dele, README da API › decisão 321).
 */
function CompletarVencimentos({
  valor,
  posicoes,
  aoMudar,
  mostrarErros,
}: {
  valor: ValoresFinanceiroEntrada;
  /** As posições (0, 1…) das parcelas sem vencimento no bloco em vigor. */
  posicoes: readonly number[];
  aoMudar: (v: ValoresFinanceiroEntrada) => void;
  mostrarErros: boolean;
}) {
  const mudar = (i: number, vencimento: string) =>
    aoMudar({ ...valor, parcelas: valor.parcelas.map((l, j) => (j === i ? { ...l, vencimento } : l)) });
  return (
    <Stack gap={6} data-testid="completar-vencimentos">
      <Text size="sm">
        Sem "Contas a pagar: Criar", você completa só o vencimento que veio faltando no XML (confira o boleto
        do fornecedor); o resto da grade vai como está.
      </Text>
      <Group gap="sm" align="flex-start">
        {posicoes.map((i) => {
          const l = valor.parcelas[i]!;
          const invalida = !!l.vencimento.trim() && dataDaGrade(l.vencimento) === undefined;
          return (
            <TextInput
              key={l.chave}
              size="xs"
              w={190}
              label={`Vencimento da parcela ${i + 1}${l.documento ? ` (dup. ${l.documento})` : ''}`}
              description={reais(textoDecimal(l.valor) ?? '0')}
              placeholder="dd/mm/aaaa"
              value={l.vencimento}
              onChange={(e) => mudar(i, e.currentTarget.value)}
              error={mostrarErros && invalida ? 'Data inválida (dd/mm/aaaa)' : undefined}
            />
          );
        })}
      </Group>
    </Stack>
  );
}

/** As duplicatas como vieram no XML (a cópia que não muda). */
function TabelaDuplicatas({ nota }: { nota: NotaEntradaDetalhe }) {
  return (
    <Stack gap={4}>
      <Title order={4} size="h6">
        Duplicatas do XML ({nota.duplicatas.length})
      </Title>
      {nota.duplicatas.length ? (
        <Table striped aria-label="Duplicatas da nota" maw={560}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>#</Table.Th>
              <Table.Th>Número</Table.Th>
              <Table.Th>Vencimento</Table.Th>
              <Table.Th ta="right">Valor</Table.Th>
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {nota.duplicatas.map((d) => (
              <Table.Tr key={d.sequencia}>
                <Table.Td>{d.sequencia}</Table.Td>
                <Table.Td>{d.numero ?? '—'}</Table.Td>
                <Table.Td>{formatarData(d.vencimento)}</Table.Td>
                <Table.Td ta="right">{reais(d.valor)}</Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      ) : (
        <Text c="dimmed" size="sm">
          A nota não tem duplicatas (cobr/dup): o financeiro, se houver, é a condição informada acima.
        </Text>
      )}
      <Text size="xs" c="dimmed">
        A cópia do XML não muda: o que vira a conta a pagar é a grade do financeiro.
      </Text>
    </Stack>
  );
}

export function AbaFinanceiroNota({
  nota,
  aoPendente,
}: {
  nota: NotaEntradaDetalhe;
  /** A grade mexida e não salva (o Movimentar usa só a gravada). */
  aoPendente: (pendente: boolean) => void;
}) {
  const pode = usePode();
  const queryClient = useQueryClient();
  const f = nota.financeiro;
  const aberta = nota.status === 'pendente' || nota.status === 'pronta';
  const podeImportar = pode('notas_entrada.importar');
  const editavel = aberta && podeImportar && pode('contas_pagar.criar');
  const inicial = financeiroDoDetalhe(f);
  // Sem `contas_pagar.criar`, quem importa completa só os vencimentos que faltam (D301 (A)).
  const semVencimento =
    aberta && podeImportar && !editavel && inicial.gerar
      ? inicial.parcelas.flatMap((l, i) => (l.vencimento.trim() ? [] : [i]))
      : [];
  const completando = semVencimento.length > 0;
  const assinaturaGravada = JSON.stringify(financeiroNotaParaCorpo(inicial));
  const [valor, setValor] = useState<ValoresFinanceiroEntrada>(inicial);
  // O bloco da API mudou (gravado, movimentado): a grade volta a ele.
  const [base, setBase] = useState(assinaturaGravada);
  if (base !== assinaturaGravada) {
    setBase(assinaturaGravada);
    setValor(inicial);
  }
  const [mostrarErros, setMostrarErros] = useState(false);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [gerando, setGerando] = useState(false);
  const sujo =
    (editavel || completando) && JSON.stringify(financeiroNotaParaCorpo(valor)) !== assinaturaGravada;
  useEffect(() => aoPendente(sujo), [sujo, aoPendente]);
  useEffect(() => () => aoPendente(false), [aoPendente]);
  const problema = problemaFinanceiroNota(valor);

  const salvar = useMutation({
    mutationFn: () =>
      apiErp.put<NotaEntradaDetalhe>(`/notas-entrada/${nota.id}/financeiro`, {
        versao: nota.versao,
        ...financeiroNotaParaCorpo(valor),
      }),
    onSuccess: (d) => {
      setErros({});
      setMostrarErros(false);
      queryClient.setQueryData(['nota-entrada', nota.id], d);
      notifications.show({ color: 'green', message: 'Financeiro da NF-e salvo' });
    },
    onError: (e) => setErros(e instanceof ErroRequisicao ? errosDaApi(e.campos) : {}),
  });

  const preencherVencimentos = () => setValor(comVencimentoSugerido(valor, f.vencimentoSugerido));

  if (!aberta && nota.status !== 'ignorada') {
    const semConta = !f.conta || f.conta.cancelada;
    return (
      <Stack gap="md" data-testid="aba-financeiro-nota">
        <ResumoFinanceiroEntrada financeiro={f} estornado={nota.status === 'estornada'} />
        {nota.status === 'movimentada' && semConta && pode('contas_pagar.criar') && (
          <Group>
            <Button variant="default" leftSection={<IconCash size={16} />} onClick={() => setGerando(true)}>
              Gerar financeiro
            </Button>
          </Group>
        )}
        <TabelaDuplicatas nota={nota} />
        {nota.status === 'movimentada' && (
          <ModalGerarFinanceiroNota aberto={gerando} aoFechar={() => setGerando(false)} nota={nota} />
        )}
      </Stack>
    );
  }

  return (
    <Stack gap="md" data-testid="aba-financeiro-nota">
      {f.sugerido && f.gerar && (
        <Alert color="blue" variant="light" icon={<IconInfoCircle size={18} />} p="xs">
          A grade nasceu das duplicatas do XML: é o que vira a conta a pagar no Movimentar, se ninguém a
          mudar.
        </Alert>
      )}
      {valor.gerar && (
        <AvisosGrade
          nota={nota}
          valor={valor}
          aoPreencher={editavel || completando ? preencherVencimentos : undefined}
        />
      )}
      {completando && (
        <CompletarVencimentos
          valor={valor}
          posicoes={semVencimento}
          aoMudar={setValor}
          mostrarErros={mostrarErros}
        />
      )}
      <BlocoFinanceiroEntrada
        valor={valor}
        aoMudar={setValor}
        totalGeral={f.referencia.valor}
        rotuloTotal={`${f.referencia.origem === 'fatura' ? 'Líquido da fatura' : 'Total da nota'}: ${reais(f.referencia.valor)}`}
        lojaId={nota.lojaId}
        hoje={hojeNoFuso()}
        somenteLeitura={!editavel}
        gravado={f}
        mostrarErros={mostrarErros}
        erros={erros}
        comDocumento
        conferir={problemaFinanceiroNota}
      />
      {(editavel || completando) && (
        <Group justify="flex-end">
          {salvar.error && !Object.keys(erros).length && (
            <Text c="red" size="sm" role="alert">
              {(salvar.error as Error).message}
            </Text>
          )}
          <Button
            leftSection={<IconDeviceFloppy size={16} />}
            disabled={!sujo}
            loading={salvar.isPending}
            onClick={() => {
              setMostrarErros(true);
              if (!problema) salvar.mutate();
            }}
          >
            Salvar financeiro
          </Button>
        </Group>
      )}
      <TabelaDuplicatas nota={nota} />
    </Stack>
  );
}

/**
 * O "Gerar financeiro" da NF-e movimentada sem conta, ou com a conta toda cancelada (F4-Q7 = D300 (A);
 * `contas_pagar.criar`): a grade começa pelas duplicatas do XML (sem duplicata, a parcela única de hoje + 30 com a
 * referência), e a soma diferente da referência pede a caixa "Lançar com a soma das parcelas" (F4-Q8 = D301 (A)).
 */
export function ModalGerarFinanceiroNota({
  aberto,
  aoFechar,
  nota,
}: {
  aberto: boolean;
  aoFechar: () => void;
  nota: NotaEntradaDetalhe;
}) {
  const queryClient = useQueryClient();
  const f = nota.financeiro;
  const hoje = hojeNoFuso();
  const inicial = (): ValoresFinanceiroEntrada => ({
    ...financeiroVazio(),
    gerar: true,
    parcelas: nota.duplicatas.length
      ? linhasDasDuplicatas(nota)
      : parcelaUnicaPadrao(f.referencia.valor, hoje),
  });
  const [valor, setValor] = useState<ValoresFinanceiroEntrada>(inicial);
  const [mostrarErros, setMostrarErros] = useState(false);
  const [confirmado, setConfirmado] = useState(false);
  const [erro, setErro] = useState<{ mensagem: string; campos?: Record<string, string> } | null>(null);
  /** A divergência que a API apontou (a referência dela pode ser outra: o XML relido). */
  const [divergenciaApi, setDivergenciaApi] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const conf = conferenciaDaGrade(valor, f.referencia);
  const problema = problemaFinanceiroNota(valor) ?? conf.problema;
  const divergencia = conf.divergencia ?? divergenciaApi;

  async function gerar() {
    setMostrarErros(true);
    if (problema || (divergencia && !confirmado)) return;
    setGerando(true);
    try {
      const d = await apiErp.post<NotaEntradaDetalhe>(`/notas-entrada/${nota.id}/gerar-financeiro`, {
        versao: nota.versao,
        planoContasId: valor.planoContasId,
        formaPagamentoId: valor.formaPagamentoId,
        parcelas: parcelasNotaParaCorpo(valor.parcelas),
        confirmarDivergencia: confirmado,
      });
      queryClient.setQueryData(['nota-entrada', nota.id], d);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'contas_pagar'] });
      notifications.show({
        color: 'green',
        message: `Conta a pagar Nº ${d.financeiro.conta?.codigo ?? ''} gerada`,
      });
      setValor(inicial());
      setMostrarErros(false);
      setConfirmado(false);
      setErro(null);
      aoFechar();
    } catch (e) {
      if (e instanceof ErroRequisicao && e.campos?.confirmarDivergencia) setDivergenciaApi(e.message);
      setErro(
        e instanceof ErroRequisicao
          ? { mensagem: e.message, ...(e.campos ? { campos: errosDaApi(e.campos) } : {}) }
          : { mensagem: (e as Error).message },
      );
    } finally {
      setGerando(false);
    }
  }

  return (
    <Modal opened={aberto} onClose={aoFechar} title="Gerar financeiro" size="xl">
      <Stack>
        <Alert color="blue" variant="light" icon={<IconInfoCircle size={18} />}>
          {f.conta?.cancelada
            ? `A conta a pagar Nº ${f.conta.codigo} foi toda cancelada: as parcelas abaixo viram a conta nova do fornecedor (Financeiro › Contas a pagar), e a cancelada sai da lista.`
            : 'A NF-e já foi movimentada sem a conta a pagar: as parcelas abaixo (as duplicatas do XML) viram a conta do fornecedor (Financeiro › Contas a pagar).'}
        </Alert>
        {/* A pergunta da divergência a caixa abaixo já mostra. */}
        {erro && !erro.campos?.confirmarDivergencia && (
          <Alert color="red" role="alert">
            {erro.mensagem}
          </Alert>
        )}
        <AvisosGrade
          nota={nota}
          valor={valor}
          aoPreencher={() => setValor(comVencimentoSugerido(valor, f.vencimentoSugerido))}
        />
        <BlocoFinanceiroEntrada
          valor={valor}
          aoMudar={(v) => {
            setValor(v);
            setConfirmado(false);
            setDivergenciaApi(null);
          }}
          totalGeral={f.referencia.valor}
          rotuloTotal={`${f.referencia.origem === 'fatura' ? 'Líquido da fatura' : 'Total da nota'}: ${reais(f.referencia.valor)}`}
          lojaId={nota.lojaId}
          hoje={hoje}
          somenteLeitura={false}
          mostrarErros={mostrarErros}
          erros={erro?.campos}
          semMarcar
          comDocumento
          conferir={(v) => problemaFinanceiroNota(v) ?? conferenciaDaGrade(v, f.referencia).problema}
        />
        {divergencia && (
          <Checkbox
            label="Lançar a conta a pagar com a soma das parcelas"
            description={divergenciaApi && !conf.divergencia ? divergenciaApi : undefined}
            checked={confirmado}
            onChange={(e) => setConfirmado(e.currentTarget.checked)}
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={aoFechar}>
            Cancelar
          </Button>
          <Button
            leftSection={<IconCash size={16} />}
            loading={gerando}
            disabled={(mostrarErros && !!problema) || (!!divergencia && !confirmado)}
            onClick={() => void gerar()}
          >
            Gerar a conta a pagar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
