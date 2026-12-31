import {
  dec,
  formaAceitaNaConta,
  planoAceitoNaConta,
  renegociacaoSchema,
  totalRenegociacao,
  validarDigitado,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { Alert, Button, Grid, Group, Modal, Select, Stack, Text, TextInput, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { useEu } from '../../auth/sessao';
import { dataParaGrade, textoDecimal } from '../../componentes/grade/decimal';
import { errosDaApi, errosDoZod } from '../../util/erros';
import { reais } from '../vendas/comum';
import { API_CONTAS, hojeLocal, recursoConta, ROTA_CONTAS, useOpcoesContas } from './contas-comum';
import {
  errosDaLinha,
  faltaParaOTotal,
  GeradorParcelas,
  GradeParcelas,
  linhaVazia,
  parcelaParaCorpo,
  paraCampo,
  type LinhaParcela,
} from './GradeParcelas';

/** O que a renegociação precisa de cada parcela (a linha da listagem já serve). */
export interface ParcelaParaRenegociar {
  parcelaId: string;
  contaCodigo: number;
  numero: number;
  quantidadeParcelas: number;
  saldo: string;
  lojaId: string;
  planoContasId: string;
  pessoaNome: string | null;
}

/**
 * O modal **Renegociar** (Fase 4, F4-B9; ERP 14.2 "Renegociação"; README do ERP › decisão 142; `*.criar` e
 * `*.editar`): as parcelas em aberto ou parcialmente pagas da mesma pessoa viram uma conta nova (origem
 * `renegociacao`). O total é Σ saldos + juros − desconto (`totalRenegociacao`, em decimal); as parcelas novas, geradas
 * a partir dele e editáveis, têm de fechar com ele (a falta aparece em vermelho e a gravação espera). Gravada, a tela
 * abre a conta nova.
 */
export function ModalRenegociacao(p: {
  tipo: TipoContaFinanceira;
  parcelas: ParcelaParaRenegociar[];
  aoFechar: () => void;
  aoRenegociar?: () => void;
}) {
  const eu = useEu();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const opcoes = useOpcoesContas(p.tipo);
  const hoje = hojeLocal();
  const primeira = p.parcelas[0]!;
  const [descricao, setDescricao] = useState(
    `Renegociação: ${p.parcelas.map((x) => `${x.contaCodigo} ${x.numero}/${x.quantidadeParcelas}`).join(', ')}`.slice(
      0,
      150,
    ),
  );
  const [documento, setDocumento] = useState('');
  const [lojaId, setLojaId] = useState<string | null>(primeira.lojaId);
  const [planoContasId, setPlanoContasId] = useState<string | null>(primeira.planoContasId);
  const [formaPagamentoId, setFormaPagamentoId] = useState<string | null>(null);
  const [observacoes, setObservacoes] = useState('');
  const [juros, setJuros] = useState('');
  const [desconto, setDesconto] = useState('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [mostrarErros, setMostrarErros] = useState(false);

  const jurosDec = textoDecimal(juros) ?? '0';
  const descontoDec = textoDecimal(desconto) ?? '0';
  const total = totalRenegociacao(
    p.parcelas.map((x) => x.saldo),
    jurosDec,
    descontoDec,
  );
  const [linhas, setLinhas] = useState<LinhaParcela[]>(() => [
    { ...linhaVazia(dataParaGrade(hoje)), valor: paraCampo(total) },
  ]);
  // Os juros e o desconto mudam o total: a parcela única acompanha (com várias, gere de novo ou ajuste à mão).
  const [totalVisto, setTotalVisto] = useState(total);
  if (totalVisto !== total) {
    setTotalVisto(total);
    if (linhas.length === 1) setLinhas([{ ...linhas[0]!, valor: paraCampo(total) }]);
  }
  const falta = faltaParaOTotal(linhas, total);

  const planos = (opcoes.data?.planos ?? [])
    .filter((x) => x.id === planoContasId || planoAceitoNaConta(x, p.tipo, lojaId))
    .map((x) => ({ value: x.id, label: `${x.codigo} - ${x.nome}` }));
  const formas = (opcoes.data?.formas ?? [])
    .filter(formaAceitaNaConta)
    .map((f) => ({ value: f.id, label: f.descricao }));
  const lojas = eu.lojas.map((l) => ({ value: l.id, label: `${l.codigo} - ${l.nome}` }));

  const gravar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<{ id: string; codigo: number; total: string }>(
        `${API_CONTAS[p.tipo]}/renegociacoes`,
        corpo,
      ),
    onSuccess: (r) => {
      notifications.show({
        color: 'green',
        message: `Renegociado na conta ${r.codigo} (${reais(r.total)}).`,
      });
      void queryClient.invalidateQueries({ queryKey: ['listagem', recursoConta(p.tipo)] });
      void queryClient.invalidateQueries({ queryKey: [recursoConta(p.tipo)] });
      p.aoRenegociar?.();
      p.aoFechar();
      navigate(`${ROTA_CONTAS[p.tipo]}/${r.id}`);
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErros(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });

  function salvar() {
    setErro(null);
    setMostrarErros(true);
    if (linhas.some((l) => Object.keys(errosDaLinha(l)).length > 0)) return;
    if (falta !== null && !dec(falta).isZero()) {
      setErro('A soma das parcelas novas não fecha com o total da renegociação.');
      return;
    }
    const corpo = {
      parcelaIds: p.parcelas.map((x) => x.parcelaId),
      descricao,
      documento,
      lojaId,
      planoContasId,
      dataLancamento: hoje,
      competencia: hoje.slice(0, 7),
      formaPagamentoId,
      observacoes,
      juros: jurosDec,
      desconto: descontoDec,
      parcelas: linhas.map(parcelaParaCorpo),
    };
    const r = validarDigitado(renegociacaoSchema, corpo);
    if (!r.success) {
      setErros(errosDoZod(r.error));
      return;
    }
    setErros({});
    gravar.mutate(corpo);
  }

  return (
    <Modal opened onClose={p.aoFechar} title="Renegociar parcelas" centered size="xl">
      <Stack gap="sm">
        <Text size="sm">
          {p.parcelas.length} parcela(s){primeira.pessoaNome ? ` de ${primeira.pessoaNome}` : ''}, saldo{' '}
          <b>
            {reais(
              totalRenegociacao(
                p.parcelas.map((x) => x.saldo),
                '0',
                '0',
              ),
            )}
          </b>
          . As antigas ficam Renegociadas, com o vínculo para a conta nova.
        </Text>
        <Grid>
          <Grid.Col span={{ base: 12, sm: 8 }}>
            <TextInput
              label="Descrição"
              required
              maxLength={150}
              value={descricao}
              onChange={(e) => setDescricao(e.currentTarget.value)}
              error={erros.descricao}
            />
          </Grid.Col>
          <Grid.Col span={{ base: 12, sm: 4 }}>
            <TextInput
              label="Nº documento"
              maxLength={40}
              value={documento}
              onChange={(e) => setDocumento(e.currentTarget.value)}
              error={erros.documento}
            />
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
              error={erros.planoContasId}
            />
          </Grid.Col>
          <Grid.Col span={{ base: 6, sm: 3 }}>
            <TextInput
              label="Juros"
              inputMode="decimal"
              value={juros}
              onChange={(e) => setJuros(e.currentTarget.value)}
              error={erros.juros}
            />
          </Grid.Col>
          <Grid.Col span={{ base: 6, sm: 3 }}>
            <TextInput
              label="Desconto"
              inputMode="decimal"
              value={desconto}
              onChange={(e) => setDesconto(e.currentTarget.value)}
              error={erros.desconto}
            />
          </Grid.Col>
          {p.tipo === 'receber' && (
            <Grid.Col span={{ base: 12, sm: 6 }}>
              <Select
                label="Forma de pagamento"
                description="Sem ela, herda a forma de crédito das parcelas"
                clearable
                data={formas}
                value={formaPagamentoId}
                onChange={setFormaPagamentoId}
                error={erros.formaPagamentoId}
              />
            </Grid.Col>
          )}
        </Grid>
        <GeradorParcelas
          key={total}
          vencimentoPadrao={hoje}
          totalPadrao={paraCampo(total)}
          somenteTotal
          aoGerar={(novas) => setLinhas(novas)}
        />
        <GradeParcelas
          tipo={p.tipo}
          linhas={linhas}
          aoMudar={setLinhas}
          totalEsperado={total}
          valoresEditaveis
          mostrarErros={mostrarErros}
          hoje={hoje}
        />
        {erros.parcelas && (
          <Text c="red" size="sm">
            {erros.parcelas}
          </Text>
        )}
        <Textarea
          label="Observações"
          autosize
          minRows={2}
          maxLength={2000}
          value={observacoes}
          onChange={(e) => setObservacoes(e.currentTarget.value)}
        />
        {erro && <Alert color="red">{erro}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={p.aoFechar}>
            Cancelar
          </Button>
          <Button onClick={salvar} loading={gravar.isPending}>
            Renegociar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
