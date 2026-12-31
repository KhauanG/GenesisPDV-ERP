import {
  CHAVE_INTEGRACAO_LIGADA,
  CHAVES_TIPO_PRODUTO,
  CODIGO_TERMINAIS_DESATUALIZADOS,
  CHAVE_BALANCA_TAMANHO_CODIGO,
  CHAVE_BALANCA_TAMANHO_VALOR,
  faixaConfiguracao,
  layoutBalancaCabe,
  MENSAGEM_LAYOUT_BALANCA,
  temVersaoPdv,
  type ChaveComTerminaisDesatualizados,
  type ContaCorrenteConfiguracao,
  type RespostaTerminaisDesatualizados,
  type RespostaTerminaisSemGuardaVariacoes,
  type TerminalDesatualizado,
  type ValorConfiguracao,
} from '@genesis/shared';
import {
  Alert,
  Badge,
  Button,
  Group,
  List,
  Loader,
  Modal,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
  Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBuildingStore, IconDeviceFloppy } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useImperativeHandle, useMemo, useState, type Ref } from 'react';
import { useNavigate } from 'react-router';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao, query } from '../../api/http';
import { CHAVE_TIPOS_HABILITADOS } from '../../api/produtos';
import { useAvisarPendente } from '../../componentes/AvisoSaida';
import { ID_TABELA_ATALHOS, ROTULOS_ACOES_ATALHO, type RotuloConfiguracao, type TipoCampo } from './rotulos';

/** Valor de tela → valor do catálogo (dinheiro "1500.00", percentual "3.5", inteiro, nulo quando vazio). */
export function paraCatalogo(tipo: TipoCampo, v: unknown): unknown {
  if (v === '' || v === undefined || v === null) return null;
  if (tipo === 'dinheiro') return Number(v).toFixed(2);
  if (tipo === 'pct') return String(Number(Number(v).toFixed(4)));
  if (tipo === 'int') return Math.trunc(Number(v));
  return v;
}

/** F2-B34 (D44): ligar esta chave com caixa anterior à guarda das variações pede confirmação. */
const CHAVE_VARIACOES = CHAVES_TIPO_PRODUTO.com_variacoes!;

/** F3-B74 (PDV 24.1): a pergunta do início da venda só aparece com as duas chaves ligadas. */
export const CHAVE_ORCAMENTO_PDV = 'pdv.orcamento_pdv';
export const CHAVE_SOLICITA_ID_ORCAMENTO = 'vendas.solicita_id_orcamento';

/** A rota da aba PDV das Configurações, com a âncora da tabela de atalhos (o botão do aviso do F9 ocupado). */
export const ROTA_TABELA_ATALHOS = `/cadastros/configuracoes/pdv#${ID_TABELA_ATALHOS}`;

/** O que a confirmação mostra: os terminais antigos, ou o erro da consulta (a gravação continua possível). */
type AvisoVariacoes = { resposta: RespostaTerminaisSemGuardaVariacoes } | { erro: string };

/** "Loja – caixa 01 (versão 0.13.0)", como no modal das variações. */
export function descreverTerminal(t: TerminalDesatualizado): string {
  return (
    `${t.lojaNome ?? 'Loja'} – caixa ${String(t.numeroCaixa).padStart(2, '0')}` +
    `${t.descricao ? ` (${t.descricao})` : ''}: versão ${t.versaoApp ?? 'desconhecida'}`
  );
}

/**
 * F3-B12: "Tem efeito a partir do PDV x.y; N caixas desatualizados: …" (só com caixa desatualizado); a chave com trava
 * diz sempre que só liga com todos os caixas na versão. `null` = nada a dizer.
 */
export function textoVersaoChave(r: ChaveComTerminaisDesatualizados): string | null {
  const n = r.terminais.length + r.outrasLojas + (r.semDetalhes ?? 0);
  const lista = [
    ...r.terminais.map(descreverTerminal),
    ...(r.semDetalhes ? [`${r.semDetalhes} das suas lojas (os detalhes pedem "PDVs/Terminais: Ver")`] : []),
    ...(r.outrasLojas ? [`${r.outrasLojas} de outras lojas, fora do seu acesso`] : []),
  ].join('; ');
  const trava = r.trava ? `Só liga com todos os caixas ativos no PDV ${r.versaoMinima} ou mais novo. ` : '';
  if (!n) return trava ? trava.trim() : null;
  return `${trava}Tem efeito a partir do PDV ${r.versaoMinima}; ${n} caixa(s) desatualizado(s): ${lista}`;
}

const exibir = (tipo: TipoCampo, v: unknown): unknown => {
  if (v === null || v === undefined) return tipo === 'bool' ? false : '';
  if (tipo === 'dinheiro' || tipo === 'pct') return Number(v);
  return v;
};

/** "Conta fora do seu acesso": a conta gravada que o usuário não vê (a sem loja, para quem não tem todas as lojas). */
export const CONTA_FORA_DO_ACESSO = 'Conta fora do seu acesso';

/**
 * As opções do seletor de conta corrente (F4-B6): as ativas e, se for o valor gravado, a inativa marcada; o valor que não
 * está na lista (a conta que o usuário não vê) aparece com o aviso, nunca como o id cru.
 */
export function opcoesContaCorrente(
  contas: ContaCorrenteConfiguracao[] | undefined,
  atual: string,
): Array<{ value: string; label: string }> {
  const dados = (contas ?? [])
    .filter((c) => c.ativa || c.id === atual)
    .map((c) => ({ value: c.id, label: c.ativa ? c.descricao : `${c.descricao} (inativa)` }));
  if (atual && !dados.some((d) => d.value === atual))
    dados.push({ value: atual, label: contas ? CONTA_FORA_DO_ACESSO : 'Carregando…' });
  return dados;
}

function Campo({
  def,
  valor,
  aoMudar,
  desabilitado,
  contas,
}: {
  def: RotuloConfiguracao;
  valor: unknown;
  aoMudar: (v: unknown) => void;
  desabilitado?: boolean;
  /** As contas do seletor "conta corrente" (`undefined` enquanto carrega). */
  contas?: ContaCorrenteConfiguracao[];
}) {
  const t = def.tipo;
  const comum = { 'aria-label': def.rotulo, disabled: desabilitado, size: 'xs' as const };
  if (t === 'bool')
    return <Switch {...comum} checked={!!valor} onChange={(e) => aoMudar(e.currentTarget.checked)} />;
  if (t === 'int') {
    // A faixa do catálogo (F3-B12: as da ERP 9.3.1); a API confere de novo.
    const faixa = faixaConfiguracao(def.chave);
    return (
      <NumberInput
        {...comum}
        w={140}
        allowDecimal={false}
        min={faixa?.min ?? 0}
        max={faixa?.max}
        value={valor as number | ''}
        onChange={aoMudar}
      />
    );
  }
  if (t === 'dinheiro')
    return (
      <NumberInput
        {...comum}
        w={160}
        min={0}
        decimalScale={2}
        fixedDecimalScale
        decimalSeparator=","
        thousandSeparator="."
        prefix="R$ "
        value={valor as number | ''}
        onChange={aoMudar}
      />
    );
  if (t === 'pct')
    return (
      <NumberInput
        {...comum}
        w={120}
        min={0}
        max={def.maximo ?? 100}
        decimalScale={4}
        decimalSeparator=","
        suffix=" %"
        value={valor as number | ''}
        onChange={aoMudar}
      />
    );
  if (t === 'hora')
    return (
      <TextInput
        {...comum}
        w={100}
        placeholder="hh:mm"
        value={String(valor ?? '')}
        onChange={(e) => aoMudar(e.currentTarget.value)}
      />
    );
  if (t === 'texto')
    return (
      <TextInput
        {...comum}
        w={160}
        value={String(valor ?? '')}
        onChange={(e) => aoMudar(e.currentTarget.value)}
      />
    );
  if (t === 'contaCorrente') {
    const atual = String(valor ?? '');
    return (
      <Select
        {...comum}
        w={220}
        clearable
        searchable
        placeholder="Nenhuma"
        nothingFoundMessage="Nenhuma conta corrente"
        data={opcoesContaCorrente(contas, atual)}
        value={atual || null}
        onChange={(v) => aoMudar(v ?? '')}
      />
    );
  }
  return (
    <Select
      {...comum}
      w={220}
      allowDeselect={false}
      data={t.opcoes.map(([value, label]) => ({ value, label }))}
      value={String(valor ?? '')}
      onChange={aoMudar}
    />
  );
}

export interface AcoesConfiguracoes {
  gravar: () => void;
}

/**
 * Bloco de configurações com o próprio Gravar (ERP 9: cada aba grava separado). Sem `lojaId` edita o valor da
 * empresa (🏬 = alguma loja sobrepõe); com `lojaId` é a aba Parâmetros da loja (10.3.9): Herdar × Personalizar.
 */
export function CamposConfiguracoes({
  itens,
  lojaId,
  somenteLeitura,
  aoPendente,
  acoes,
}: {
  itens: RotuloConfiguracao[];
  lojaId?: string;
  somenteLeitura?: boolean;
  /** Há edição sem gravar (a tela pergunta antes de sair; README do ERP › decisão 115). */
  aoPendente?: (pendente: boolean) => void;
  /** O "Gravar" do bloco para o "Salvar" da tela que o hospeda (Lojas › Parâmetros). */
  acoes?: Ref<AcoesConfiguracoes>;
}) {
  const queryClient = useQueryClient();
  const grupos = [...new Set(itens.map((i) => i.chave.split('.')[0]))].join(',');
  const chave = ['configuracoes', grupos, lojaId ?? null];
  const dados = useQuery({
    queryKey: chave,
    queryFn: () => apiErp.get<ValorConfiguracao[]>(`/configuracoes${query({ grupos, lojaId })}`),
  });
  const porChave = useMemo(() => new Map((dados.data ?? []).map((v) => [v.chave, v])), [dados.data]);
  const visiveis = itens.filter((i) => porChave.has(i.chave));
  // F3-B12: os caixas abaixo da versão que dá efeito a cada chave da aba (na loja, só os dela).
  const chavesComVersao = visiveis.filter((i) => temVersaoPdv(i.chave)).map((i) => i.chave);
  const versoes = useQuery({
    queryKey: ['configuracoes', 'terminais-desatualizados', chavesComVersao.join(','), lojaId ?? null],
    queryFn: () =>
      apiErp.get<RespostaTerminaisDesatualizados>(
        `/configuracoes/terminais-desatualizados${query({ chave: chavesComVersao.join(','), lojaId })}`,
      ),
    enabled: chavesComVersao.length > 0,
  });
  // F4-B6: o seletor "conta corrente" (a conta de destino da sangria): as contas da loja e as sem loja (na empresa, só
  // estas), como a API as aceita.
  const comContaCorrente = visiveis.some((i) => i.tipo === 'contaCorrente');
  const contas = useQuery({
    queryKey: ['configuracoes', 'contas-correntes', lojaId ?? null],
    queryFn: () =>
      apiErp.get<ContaCorrenteConfiguracao[]>(`/configuracoes/contas-correntes${query({ lojaId })}`),
    enabled: comContaCorrente,
  });
  // F4-B6 (Padrões do plano da Fase 4, "Chaves congeladas"): a integração ligada (a chave vem com o grupo financeiro).
  const integracaoLigada = porChave.get(CHAVE_INTEGRACAO_LIGADA)?.valor === true;
  const congelada = (i: RotuloConfiguracao) => !!i.congelaComIntegracao && integracaoLigada;
  const versaoPorChave = useMemo(
    () => new Map((versoes.data?.chaves ?? []).map((c) => [c.chave, c])),
    [versoes.data],
  );
  // O 422 da trava dura (F3-B12): a lista dos caixas que impedem ligar, num modal.
  const [travadas, setTravadas] = useState<ChaveComTerminaisDesatualizados[] | null>(null);
  // F3-B74: "Orçamento PDV" gravada com a tecla do F9 em uso por outra ação (a resposta do PUT diz qual).
  const [atalhoOcupado, setAtalhoOcupado] = useState<{ tecla: string; acao: string } | null>(null);
  const navigate = useNavigate();

  const inicial = useMemo(() => {
    const valores: Record<string, unknown> = {};
    const personalizado: Record<string, boolean> = {};
    for (const i of itens) {
      const v = porChave.get(i.chave);
      if (!v) continue;
      valores[i.chave] = exibir(i.tipo, v.valor);
      personalizado[i.chave] = v.valorLoja !== undefined;
    }
    return { valores, personalizado };
  }, [itens, porChave]);
  // Só as edições ficam no estado; o resto vem do servidor (gravou → limpa e relê).
  const [edicoesValores, setValores] = useState<Record<string, unknown>>({});
  const [edicoesPersonalizado, setPersonalizado] = useState<Record<string, boolean>>({});
  const [erros, setErros] = useState<Record<string, string>>({});
  const valores = { ...inicial.valores, ...edicoesValores };
  const personalizado = { ...inicial.personalizado, ...edicoesPersonalizado };

  /** O usuário mexeu no campo (o gravado fora da faixa não é edição dele). */
  const editada = (i: RotuloConfiguracao) =>
    (!!lojaId && personalizado[i.chave] !== inicial.personalizado[i.chave]) ||
    JSON.stringify(paraCatalogo(i.tipo, valores[i.chave])) !==
      JSON.stringify(paraCatalogo(i.tipo, inicial.valores[i.chave]));
  const alteradas = itens.filter((i) => {
    const info = porChave.get(i.chave);
    if (!info) return false;
    // O gravado fora da faixa (F3-B12) conta como alteração: o exibido (o padrão na empresa, o "Herdar" na loja) é o
    // que já vale, e sem isto não haveria como gravá-lo para apagar a linha inválida e o aviso.
    if ((lojaId ? info.foraDaFaixa?.loja : info.foraDaFaixa?.empresa) !== undefined) return true;
    return editada(i);
  });
  useAvisarPendente(!somenteLeitura && visiveis.some(editada), aoPendente);

  /** O valor que o campo mostra (o herdado da empresa na loja que herda; senão o da tela, com a edição). */
  const exibido = (c: string): unknown => {
    const i = itens.find((x) => x.chave === c);
    const info = porChave.get(c);
    if (!i || !info) return undefined;
    return lojaId && !personalizado[c] ? exibir(i.tipo, info.valorEmpresa ?? info.padrao) : valores[c];
  };
  // F3-B74 (PDV 24.1): "Solicita o número do orçamento" ligada com "Orçamento PDV" desligada na chave em vigor (a da
  // empresa, ou a da loja): a pergunta não aparece nos caixas. Fora deste bloco, a outra chave vem da API.
  const comSolicita = visiveis.some((i) => i.chave === CHAVE_SOLICITA_ID_ORCAMENTO);
  const orcamentoAqui = porChave.has(CHAVE_ORCAMENTO_PDV);
  const orcamentoPdv = useQuery({
    queryKey: ['configuracoes', 'orcamento-pdv', lojaId ?? null],
    queryFn: async () => {
      const lista = await apiErp.get<ValorConfiguracao[]>(
        `/configuracoes${query({ grupos: 'pdv', lojaId })}`,
      );
      return lista.find((v) => v.chave === CHAVE_ORCAMENTO_PDV)?.valor ?? null;
    },
    enabled: comSolicita && !orcamentoAqui,
  });
  const orcamentoEmVigor = orcamentoAqui ? exibido(CHAVE_ORCAMENTO_PDV) : orcamentoPdv.data;
  const perguntaSemOrcamento =
    comSolicita && exibido(CHAVE_SOLICITA_ID_ORCAMENTO) === true && orcamentoEmVigor === false;

  const gravar = useMutation({
    mutationFn: async () => {
      const corpo: Record<string, unknown> = {};
      for (const i of alteradas) {
        corpo[i.chave] = lojaId && !personalizado[i.chave] ? null : paraCatalogo(i.tipo, valores[i.chave]);
      }
      const resposta = await apiErp.put<ValorConfiguracao[]>('/configuracoes', {
        lojaId: lojaId ?? null,
        valores: corpo,
      });
      return {
        gravadas: Object.keys(corpo),
        ocupado: resposta.find((v) => v.atalhoOcupado)?.atalhoOcupado ?? null,
      };
    },
    onSuccess: ({ gravadas, ocupado }) => {
      if (ocupado) setAtalhoOcupado(ocupado);
      setErros({});
      setValores({});
      setPersonalizado({});
      void queryClient.invalidateQueries({ queryKey: ['configuracoes'] });
      // Chave de tipo de produto (F2-B1) ou do bloco Fornecedores (F2-B13): o cadastro guarda as duas por 5 min; relê já.
      const chavesTipo = [...Object.values(CHAVES_TIPO_PRODUTO), 'geral.produto_usa_fornecedores'];
      if (gravadas.some((c) => chavesTipo.includes(c))) {
        void queryClient.invalidateQueries({ queryKey: CHAVE_TIPOS_HABILITADOS });
      }
      notifications.show({ color: 'green', message: 'Configurações gravadas' });
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) {
        setErros(Object.fromEntries(Object.entries(e.campos).map(([k, v]) => [k, v[0] ?? ''])));
      }
      const detalhes = e instanceof ErroRequisicao ? e.corpo.detalhes : undefined;
      if (detalhes?.codigo === CODIGO_TERMINAIS_DESATUALIZADOS && Array.isArray(detalhes.chaves)) {
        setTravadas(detalhes.chaves as ChaveComTerminaisDesatualizados[]);
        void queryClient.invalidateQueries({ queryKey: ['configuracoes', 'terminais-desatualizados'] });
      }
      notifications.show({ color: 'red', message: (e as Error).message });
    },
  });

  // F2-B34 (D44): "Cadastrar produtos Com variações" ligada com caixa anterior à R1 do PDV vende o pai (preço e saldo
  // dele) quando o operador passa o código da variação; a tela confere antes de gravar e pede confirmação.
  const [avisoVariacoes, setAvisoVariacoes] = useState<AvisoVariacoes | null>(null);
  const [conferindo, setConferindo] = useState(false);
  const ligaVariacoes =
    !lojaId && alteradas.some((i) => i.chave === CHAVE_VARIACOES) && valores[CHAVE_VARIACOES] === true;
  const aoGravar = async () => {
    // F3-B21 (PDV 10.6; 10.10, regra 4): código 6 + valor 6 não cabe nos 13 dígitos do EAN da etiqueta de balança (o
    // caixa não leria etiqueta); o valor que vale aqui (o da loja ou o herdado) é conferido antes de gravar, como na API.
    const codigo = itens.find((i) => i.chave === CHAVE_BALANCA_TAMANHO_CODIGO);
    const valor = itens.find((i) => i.chave === CHAVE_BALANCA_TAMANHO_VALOR);
    if (codigo && valor && alteradas.some((i) => i === codigo || i === valor)) {
      const c = Number(paraCatalogo(codigo.tipo, valores[codigo.chave]));
      const v = Number(paraCatalogo(valor.tipo, valores[valor.chave]));
      if (Number.isInteger(c) && Number.isInteger(v) && !layoutBalancaCabe(c, v)) {
        setErros({ [codigo.chave]: MENSAGEM_LAYOUT_BALANCA, [valor.chave]: MENSAGEM_LAYOUT_BALANCA });
        return;
      }
    }
    if (!ligaVariacoes) return gravar.mutate();
    setConferindo(true);
    try {
      const resposta = await apiErp.get<RespostaTerminaisSemGuardaVariacoes>(
        '/configuracoes/terminais-sem-guarda-variacoes',
      );
      if (resposta.terminais.length || resposta.outrasLojas) setAvisoVariacoes({ resposta });
      else gravar.mutate();
    } catch (e) {
      setAvisoVariacoes({ erro: (e as Error).message });
    } finally {
      setConferindo(false);
    }
  };

  useImperativeHandle(acoes, () => ({ gravar: () => void aoGravar() }));

  if (dados.isPending) return <Loader />;
  if (dados.isError) return <Alert color="red">{(dados.error as Error).message}</Alert>;
  const blocos = [...new Set(visiveis.map((i) => i.bloco))];

  return (
    <Stack gap="md">
      {blocos.map((bloco) => (
        <Paper key={bloco} withBorder p="sm">
          <Title order={5} mb="xs">
            {bloco}
          </Title>
          <Table verticalSpacing={4}>
            <Table.Tbody>
              {visiveis
                .filter((i) => i.bloco === bloco)
                .map((i) => {
                  const info = porChave.get(i.chave)!;
                  const herdando = !!lojaId && !personalizado[i.chave];
                  const versao = versaoPorChave.get(i.chave);
                  const textoVersao = versao ? textoVersaoChave(versao) : null;
                  const foraDaFaixa = lojaId ? info.foraDaFaixa?.loja : info.foraDaFaixa?.empresa;
                  const faixa = faixaConfiguracao(i.chave);
                  return (
                    <Table.Tr key={i.chave} data-chave={i.chave}>
                      <Table.Td>
                        <Group gap={6} wrap="nowrap">
                          <Text size="sm">{i.rotulo}</Text>
                          {i.fut && (
                            <Badge size="xs" variant="outline" color="gray">
                              módulo futuro
                            </Badge>
                          )}
                          {i.fase && (
                            <Badge size="xs" variant="outline" color="gray">
                              {i.fase}
                            </Badge>
                          )}
                          {i.semEfeito && (
                            <Tooltip label={i.semEfeito} multiline w={260}>
                              <Badge size="xs" variant="outline" color="yellow">
                                sem efeito ainda
                              </Badge>
                            </Tooltip>
                          )}
                          {!lojaId && info.lojasSobrepondo > 0 && (
                            <Tooltip
                              label={`${info.lojasSobrepondo} loja(s) com valor próprio (Lojas › Parâmetros)`}
                            >
                              <IconBuildingStore size={16} aria-label="Sobreposto por loja" />
                            </Tooltip>
                          )}
                        </Group>
                        {i.ajuda && (
                          <Text size="xs" c="dimmed">
                            {i.ajuda}
                          </Text>
                        )}
                        {textoVersao && (
                          <Text size="xs" c={versao?.trava ? 'orange' : 'dimmed'} data-versao-chave={i.chave}>
                            {textoVersao}
                          </Text>
                        )}
                        {foraDaFaixa !== undefined && (
                          <Text size="xs" c="orange">
                            {`O valor gravado ${String(foraDaFaixa)} está fora da faixa${
                              faixa ? ` ${faixa.min}–${faixa.max}` : ''
                            } e não vale: vale o ${lojaId ? 'da empresa' : 'padrão'}. Gravar apaga o valor inválido (com o valor exibido ou outro válido).`}
                          </Text>
                        )}
                        {i.chave === CHAVE_SOLICITA_ID_ORCAMENTO && perguntaSemOrcamento && (
                          <Text size="xs" c="orange" data-aviso="pergunta-sem-orcamento">
                            {`A pergunta do número do orçamento não aparece nos caixas: "Orçamento PDV" está desligada ${
                              lojaId ? 'nesta loja' : 'na empresa'
                            } (aba PDV). Ligue as duas para o caixa perguntar.`}
                          </Text>
                        )}
                        {congelada(i) && (
                          <Text size="xs" c="orange" data-aviso="chave-congelada">
                            Fixa desde que a integração automática do financeiro foi ligada: o financeiro do
                            passado é refeito com ela, então não muda mais.
                          </Text>
                        )}
                        {erros[i.chave] && (
                          <Text size="xs" c="red">
                            {erros[i.chave]}
                          </Text>
                        )}
                      </Table.Td>
                      {lojaId && (
                        <Table.Td w={230}>
                          <SegmentedControl
                            size="xs"
                            disabled={somenteLeitura || !!i.fase}
                            data={[
                              { value: 'herdar', label: 'Herdar da empresa' },
                              { value: 'personalizar', label: 'Personalizar' },
                            ]}
                            value={herdando ? 'herdar' : 'personalizar'}
                            onChange={(v) =>
                              setPersonalizado((p) => ({ ...p, [i.chave]: v === 'personalizar' }))
                            }
                          />
                        </Table.Td>
                      )}
                      <Table.Td w={240}>
                        <Campo
                          def={i}
                          valor={
                            herdando ? exibir(i.tipo, info.valorEmpresa ?? info.padrao) : valores[i.chave]
                          }
                          aoMudar={(v) => setValores((s) => ({ ...s, [i.chave]: v }))}
                          desabilitado={somenteLeitura || herdando || !!i.fase || congelada(i)}
                          contas={contas.data}
                        />
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
            </Table.Tbody>
          </Table>
        </Paper>
      ))}
      {!somenteLeitura && (
        <Group justify="flex-end">
          <Text size="sm" c="dimmed">
            {alteradas.length ? `${alteradas.length} alteração(ões) não gravada(s)` : 'Sem alterações'}
          </Text>
          <Button
            leftSection={<IconDeviceFloppy size={16} />}
            disabled={!alteradas.length}
            loading={gravar.isPending || conferindo}
            onClick={() => void aoGravar()}
          >
            Gravar
          </Button>
        </Group>
      )}
      <Modal
        opened={!!atalhoOcupado}
        onClose={() => setAtalhoOcupado(null)}
        title="O atalho do orçamento não foi ligado"
        size="lg"
      >
        {atalhoOcupado && (
          <Stack gap="sm">
            <Text size="sm">
              {`"Orçamento PDV" foi gravada, mas o atalho Pedidos/orçamentos não foi ligado: a tecla ${
                atalhoOcupado.tecla
              } está em uso por "${ROTULOS_ACOES_ATALHO[atalhoOcupado.acao] ?? atalhoOcupado.acao}". Sem o atalho, o caixa não abre o orçamento pela tecla. Na tabela de atalhos, troque a tecla de uma das duas ações e ligue o Pedidos/orçamentos.`}
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setAtalhoOcupado(null)}>
                Fechar
              </Button>
              <Button
                onClick={() => {
                  setAtalhoOcupado(null);
                  void navigate(ROTA_TABELA_ATALHOS);
                  // Já na aba PDV, a navegação não remonta a tabela: rola até ela aqui também.
                  document.getElementById(ID_TABELA_ATALHOS)?.scrollIntoView?.({ behavior: 'smooth' });
                }}
              >
                Abrir a tabela de atalhos
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <Modal opened={!!travadas} onClose={() => setTravadas(null)} title="Caixas com o PDV antigo" size="lg">
        {travadas && (
          <Stack gap="sm">
            <Text size="sm">
              Esta configuração muda o preço ou o pagamento: com ela ligada, os caixas antigos cobrariam
              diferente dos novos. Atualize o PDV destes caixas, ou desative os que não estão em uso, e grave
              de novo.
            </Text>
            {travadas.map((c) => (
              <Stack key={c.chave} gap={4}>
                <Text size="sm" fw={500}>
                  {itens.find((i) => i.chave === c.chave)?.rotulo ?? c.chave}: PDV {c.versaoMinima} ou mais
                  novo
                </Text>
                <List size="sm">
                  {c.terminais.map((t) => (
                    <List.Item key={t.id}>{descreverTerminal(t)}</List.Item>
                  ))}
                  {(c.semDetalhes ?? 0) > 0 && (
                    <List.Item>{`${c.semDetalhes} caixa(s) das suas lojas (os detalhes pedem "PDVs/Terminais: Ver")`}</List.Item>
                  )}
                  {c.outrasLojas > 0 && (
                    <List.Item>{`${c.outrasLojas} caixa(s) de outras lojas, fora do seu acesso`}</List.Item>
                  )}
                </List>
              </Stack>
            ))}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setTravadas(null)}>
                Fechar
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
      <Modal
        opened={!!avisoVariacoes}
        onClose={() => setAvisoVariacoes(null)}
        title="Caixas sem a guarda das variações"
        size="lg"
      >
        {avisoVariacoes && (
          <Stack gap="sm">
            {'resposta' in avisoVariacoes ? (
              <>
                <Text size="sm">
                  Estes caixas estão com o PDV anterior à versão {avisoVariacoes.resposta.versaoMinima}: eles
                  vendem o produto com variações com o preço e o saldo do produto pai, sem escolher a
                  variação. Atualize o PDV deles antes de cadastrar variações.
                </Text>
                <List size="sm">
                  {avisoVariacoes.resposta.terminais.map((t) => (
                    <List.Item key={t.id}>
                      {t.lojaNome ?? 'Loja'} – caixa {String(t.numeroCaixa).padStart(2, '0')}
                      {t.descricao ? ` (${t.descricao})` : ''}: versão {t.versaoApp ?? 'desconhecida'}
                    </List.Item>
                  ))}
                  {/* As lojas fora do acesso do usuário (ERP 2.1) só na contagem: a chave vale para a empresa. */}
                  {avisoVariacoes.resposta.outrasLojas > 0 && (
                    <List.Item>
                      {avisoVariacoes.resposta.terminais.length ? 'E mais ' : ''}
                      {`${avisoVariacoes.resposta.outrasLojas} caixa(s) de outras lojas, fora do seu acesso`}
                    </List.Item>
                  )}
                </List>
              </>
            ) : (
              <Alert color="yellow">
                Não foi possível conferir a versão do PDV dos caixas ({avisoVariacoes.erro}). Os caixas
                anteriores à guarda das variações vendem o produto com variações com o preço e o saldo do
                produto pai.
              </Alert>
            )}
            <Group justify="flex-end">
              <Button variant="default" onClick={() => setAvisoVariacoes(null)}>
                Cancelar
              </Button>
              <Button
                color="orange"
                onClick={() => {
                  setAvisoVariacoes(null);
                  gravar.mutate();
                }}
              >
                Gravar mesmo assim
              </Button>
            </Group>
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}
