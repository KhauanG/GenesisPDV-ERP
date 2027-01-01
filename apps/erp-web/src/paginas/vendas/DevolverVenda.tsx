import {
  dec,
  decTexto,
  divisaoDaDevolucao,
  gruposDeKitIncompletos,
  MOTIVO_CANCELAMENTO_VENDA_MAX,
  MOTIVO_CANCELAMENTO_VENDA_MIN,
  RESOLUCOES_DEVOLUCAO_ERP,
  ROTULOS_RESOLUCAO_DEVOLUCAO_ERP,
  valorDevolvidoDoItem,
  type CancelarDevolucao,
  type DevolucaoGravada,
  type DevolverVendaEntrada,
  type PreviaDevolucaoVenda,
  type ResolucaoDevolucaoErp,
  type RespostaDevolverVenda,
  type TrocaDetalhe,
  type ValeEmitidoErp,
  type VendaDetalhe,
} from '@genesis/shared';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Modal,
  Radio,
  Select,
  Skeleton,
  Stack,
  Table,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowBackUp, IconBan, IconInfoCircle } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal, textoDecimal } from '../../componentes/grade/decimal';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { novoUuid } from '../../util/uuid';
import { ValeEmitido } from './CancelarVenda';
import { reais } from './comum';

const qtd = (v: string) => formatarDecimal(Number(v), 3);

/**
 * A quantidade da API ("1200.000") como o campo a lê: com vírgula, sem zeros à direita e **sem o ponto de milhar**
 * ("1200", "1,5"), porque "1.200" é ambíguo e o próprio modal o recusa (README do ERP › decisão 109).
 */
const quantidadeParaCampo = (v: string): string =>
  (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v).replace('.', ',');

/**
 * Trocar o id da devolução só quando a API recusou de vez (4xx: nada foi gravado). Sem resposta (status 0, a rede
 * caiu) ou com 5xx (o proxy, ou a leitura do detalhe depois do commit), a devolução pode estar gravada: o id fica, e o
 * mesmo pedido de novo devolve a gravada (`jaExistia`) em vez de devolver e emitir o vale outra vez.
 */
const recusaDefinitiva = (e: unknown): boolean =>
  e instanceof ErroRequisicao && e.status >= 400 && e.status < 500;

/** A linha da devolução como o modal a guarda: a quantidade digitada (pt-BR) e o destino. */
interface Linha {
  quantidade: string;
  destino: 'estoque' | 'avaria';
}

/**
 * A quantidade digitada em pt-BR, com ponto, para as contas e para a API; `null` vazio ou inválido ("1.500" é ambíguo:
 * escreva 1,5 ou 1500).
 */
const quantidadeDigitada = (t: string): string | null => {
  const q = textoDecimal(t);
  return q !== null && /^\d{1,9}(\.\d{1,3})?$/.test(q) ? q : null;
};

/**
 * Modal "Devolver itens" (ERP 15.4.3, "Devolução feita no ERP"; Fase 3, F3-B59; D230, D245, F3-Q45; README do ERP ›
 * decisão 129): lê a prévia (`GET /vendas/:id/devolucoes/previa`) e mostra o bloqueio (sessão do caixa ainda aberta:
 * "faça a troca no caixa"; venda cancelada; cancelamento do caixa pendente; nada mais a devolver) ou o formulário: a
 * quantidade e o destino (estoque ou avaria) de cada item, com o valor pela regra do restante (o do caixa), o motivo (15
 * a 255) e a resolução — vale-troca (quando a prévia o oferece) ou dinheiro (com o financeiro integrado, a saída do cofre
 * da loja em "Devoluções de vendas", F4-B17). O combo volta
 * inteiro, na mesma proporção, com `pdv.troca_kit_parcial` desligada; a linha "só o valor" (produzido, serviço) não
 * volta ao estoque. Os avisos do caixa de origem pedem o "Estou ciente". Na venda do ERP com parte a prazo (README da
 * API › decisão 287), o valor devolvido abate primeiro o a prazo ainda não abatido (`valorAPrazo` da prévia) e só o
 * resto volta ao cliente: o modal mostra as duas partes, e com nada a devolver não pede a resolução nem emite vale (só
 * a mercadoria entra).
 *
 * O id da devolução nasce ao abrir o modal e só muda com a recusa da API (4xx) ou ao fechar: o clique repetido (ou a
 * resposta perdida, a rede caída, o 5xx) não devolve duas vezes. Gravado com vale, o modal mostra o vale com os 4
 * dígitos **uma única vez** ("Imprima agora: este código não aparece de novo") e não fecha por Esc nem clique fora; se o
 * vale não sair impresso, cancela-se a devolução (no bloco Trocas, o vale não usado é cancelado junto) e refaz-se. A
 * repetição que acha a devolução já gravada com vale (`jaExistia`, sem os dígitos) diz isso no modal.
 */
export function ModalDevolverVenda({
  venda,
  aberto,
  aoFechar,
}: {
  venda: VendaDetalhe;
  aberto: boolean;
  aoFechar: () => void;
}) {
  const queryClient = useQueryClient();
  const pode = usePode();
  const [idDevolucao, setIdDevolucao] = useState(novoUuid);
  const [linhas, setLinhas] = useState<Record<string, Linha>>({});
  const [motivo, setMotivo] = useState('');
  const [resolucao, setResolucao] = useState<ResolucaoDevolucaoErp | null>(null);
  const [ciente, setCiente] = useState(false);
  const [clienteValeId, setClienteValeId] = useState<string | null>(null);
  const [contaDevolucaoId, setContaDevolucaoId] = useState<string | null>(null);
  const [emitido, setEmitido] = useState<ValeEmitidoErp | null>(null);
  // A repetição que voltou com `jaExistia` e vale-troca: o vale existe, mas os 4 dígitos não voltam de novo.
  const [valeSemDigitos, setValeSemDigitos] = useState<DevolucaoGravada | null>(null);
  // A API pediu a resolução (422 em `campos.resolucao`) com a prévia dizendo que nada voltava: outra devolução da venda
  // foi cancelada entre a prévia e a gravação. A escolha aparece até a prévia relida ou a mudança dos itens.
  const [resolucaoPedida, setResolucaoPedida] = useState(false);
  const previa = useQuery({
    queryKey: ['venda-devolucao', venda.id],
    queryFn: ({ signal }) =>
      apiErp.get<PreviaDevolucaoVenda>(`/vendas/${segmento(venda.id)}/devolucoes/previa`, { sinal: signal }),
    enabled: aberto,
    staleTime: 0,
  });
  const p = previa.data;
  const fechar = () => {
    setIdDevolucao(novoUuid());
    setLinhas({});
    setMotivo('');
    setResolucao(null);
    setCiente(false);
    setClienteValeId(null);
    setContaDevolucaoId(null);
    setEmitido(null);
    setValeSemDigitos(null);
    setResolucaoPedida(false);
    devolver.reset();
    aoFechar();
  };

  // As linhas escolhidas (quantidade maior que zero), com o valor de cada uma pela regra do restante.
  const escolhidas = (p?.itens ?? []).flatMap((i) => {
    const l = linhas[i.itemVendaId];
    const q = l ? quantidadeDigitada(l.quantidade) : null;
    if (!l || q === null || !dec(q).gt(0)) return [];
    return [{ item: i, quantidade: q, destino: l.destino, valor: valorDevolvidoDoItem(i, q) }];
  });
  const invalidas = (p?.itens ?? []).filter((i) => {
    const l = linhas[i.itemVendaId];
    if (!l || !l.quantidade.trim()) return false;
    const q = quantidadeDigitada(l.quantidade);
    return q === null || dec(q).gt(i.devolvivel);
  });
  const total = decTexto(
    escolhidas.reduce((s, e) => s.plus(e.valor), dec(0)),
    2,
  );
  // Decisão 287 da API (a conta do shared, a mesma da gravação): o a prazo ainda não abatido sai primeiro.
  const { abateAPrazo, volta } = divisaoDaDevolucao(total, p?.valorAPrazo ?? '0');
  const abate = dec(abateAPrazo).gt(0);
  const comValor = dec(volta).gt(0);
  const pedeResolucao = comValor || resolucaoPedida;
  const combosIncompletos =
    p && !p.kitParcial
      ? gruposDeKitIncompletos(
          p.itens.map((i) => ({
            itemVendaId: i.itemVendaId,
            kitGrupoId: i.kitGrupoId,
            quantidade: i.quantidade,
            oferecida: true,
          })),
          escolhidas.map((e) => ({ itemVendaId: e.item.itemVendaId, quantidade: e.quantidade })),
        )
      : [];
  const comVale = comValor && resolucao === 'vale_troca' && !!p?.vale;
  const pedeCliente =
    comVale &&
    !p!.vale!.clienteId &&
    dec(p!.vale!.exigeClienteAcima).gt(0) &&
    dec(volta).gt(p!.vale!.exigeClienteAcima);
  // F4-B17: a conta de onde sai o dinheiro devolvido, só com o financeiro integrado (a prévia traz as contas).
  const pedeConta = pedeResolucao && resolucao === 'dinheiro' && (p?.contasDevolucao.length ?? 0) > 0;
  const tamanho = motivo.trim().length;
  const motivoValido = tamanho >= MOTIVO_CANCELAMENTO_VENDA_MIN && tamanho <= MOTIVO_CANCELAMENTO_VENDA_MAX;
  const exigeCiencia = p?.avisos.some((a) => a.exigeConfirmacao) ?? false;
  const pronto =
    !!p?.podeDevolver &&
    escolhidas.length > 0 &&
    invalidas.length === 0 &&
    combosIncompletos.length === 0 &&
    motivoValido &&
    (!pedeResolucao || resolucao !== null) &&
    (!pedeCliente || clienteValeId !== null) &&
    (!exigeCiencia || ciente);

  const devolver = useMutation({
    mutationFn: () =>
      apiErp.post<RespostaDevolverVenda>(`/vendas/${segmento(venda.id)}/devolucoes`, {
        id: idDevolucao,
        motivo,
        // Com nada a devolver (o a prazo cobriu o valor), a resolução não vai: não há vale nem dinheiro.
        resolucao: pedeResolucao ? resolucao : null,
        itens: escolhidas.map((e) => ({
          itemVendaId: e.item.itemVendaId,
          quantidade: e.quantidade,
          destino: e.destino,
        })),
        confirmarAvisos: ciente,
        clienteValeId: pedeCliente ? clienteValeId : null,
        // Nula = a conta padrão da loja (a API confere a escolhida).
        contaCorrenteDevolucaoId: pedeConta ? contaDevolucaoId : null,
      } satisfies DevolverVendaEntrada),
    onSuccess: ({ valeEmitido, devolucaoGravada, ...detalhe }) => {
      // O vale emitido (com os 4 dígitos) fica só no estado do modal, fora do cache da venda.
      queryClient.setQueryData<VendaDetalhe>(['venda', venda.id], detalhe);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vales'] });
      void queryClient.invalidateQueries({ queryKey: ['auditoria', 'vendas', venda.id] });
      notifications.show({
        color: 'green',
        message: `Devolução ${devolucaoGravada.codigo ?? ''} de ${reais(devolucaoGravada.valorTotal)} ${
          devolucaoGravada.jaExistia ? 'já estava gravada' : 'gravada'
        }${
          dec(devolucaoGravada.valorAPrazoAbatido).gt(0)
            ? ` (${reais(devolucaoGravada.valorAPrazoAbatido)} abatidos do a prazo; ${reais(devolucaoGravada.valorADevolver)} voltam ao cliente)`
            : ''
        }.`,
      });
      if (valeEmitido) setEmitido(valeEmitido);
      // A primeira resposta se perdeu e a repetição achou a devolução gravada: com vale, o modal fica com o aviso.
      else if (devolucaoGravada.jaExistia && devolucaoGravada.resolucao === 'vale_troca')
        setValeSemDigitos(devolucaoGravada);
      else fechar();
    },
    onError: (e) => {
      // A situação mudou entre a prévia e a gravação (outra devolução, a troca do caixa chegou, novo aviso): relê a
      // prévia e o detalhe atrás do modal.
      // O 422 da resolução com a prévia dizendo que nada voltava é o mesmo caso: o a prazo ainda não abatido mudou.
      const pediuResolucao = e instanceof ErroRequisicao && e.status === 422 && !!e.campos?.resolucao;
      if (
        e instanceof ErroRequisicao &&
        (e.status === 409 || (e.status === 422 && !e.campos) || pediuResolucao)
      ) {
        setCiente(false);
        void previa.refetch();
        void queryClient.invalidateQueries({ queryKey: ['venda', venda.id] });
      }
      if (pediuResolucao) setResolucaoPedida(true);
      // A API recusou (4xx): nada foi gravado, e o próximo pedido leva outro id. Sem resposta (a rede caiu) ou com 5xx,
      // o id fica: o mesmo pedido de novo devolve a devolução gravada, se a primeira chegou.
      if (recusaDefinitiva(e)) setIdDevolucao(novoUuid());
    },
  });
  const erro = devolver.error as Error | null;
  const erroCampos = devolver.error instanceof ErroRequisicao ? devolver.error.campos : undefined;
  const alterar = (id: string, mudanca: Partial<Linha>) => {
    setResolucaoPedida(false);
    setLinhas((atual) => ({
      ...atual,
      [id]: { quantidade: '', destino: 'estoque', ...atual[id], ...mudanca },
    }));
  };

  // Com o vale na tela (os 4 dígitos uma vez só), o modal não fecha por Esc, clique fora nem X: só pelo "Fechar".
  const segurar = !!emitido || !!valeSemDigitos;
  return (
    <Modal
      opened={aberto}
      onClose={fechar}
      title={`Devolver itens da venda ${venda.numeroExibicao}`}
      size="xl"
      closeOnEscape={!segurar}
      closeOnClickOutside={!segurar}
      withCloseButton={!segurar}
    >
      {emitido ? (
        <ValeEmitido
          vale={emitido}
          aoFechar={fechar}
          semImprimir="Se o vale não sair impresso, cancele esta devolução no bloco Trocas da venda (o vale, ainda não usado, é cancelado junto) e faça-a de novo."
        />
      ) : valeSemDigitos ? (
        <Stack data-testid="vale-sem-digitos">
          <Alert
            color="orange"
            icon={<IconAlertTriangle size={18} />}
            title={`A devolução ${valeSemDigitos.codigo ?? ''} já tinha sido gravada`}
          >
            O vale-troca de {reais(valeSemDigitos.valorADevolver)} foi emitido na primeira vez, e o código de
            conferência do vale não aparece de novo. Se o vale não foi impresso, cancele esta devolução no
            bloco Trocas da venda (o vale, ainda não usado, é cancelado junto) e faça-a de novo.
          </Alert>
          <Group justify="flex-end">
            <Button variant="default" onClick={fechar}>
              Fechar
            </Button>
          </Group>
        </Stack>
      ) : previa.isError ? (
        <Alert color="red">{(previa.error as Error).message}</Alert>
      ) : !p ? (
        <Skeleton h={160} />
      ) : p.bloqueio ? (
        <Stack>
          <Alert color="red" icon={<IconBan size={18} />} title="Esta venda não pode ser devolvida aqui">
            {p.bloqueio.mensagem}
          </Alert>
          <Group justify="flex-end">
            <Button variant="default" onClick={fechar}>
              Fechar
            </Button>
          </Group>
        </Stack>
      ) : (
        <Stack>
          <Text size="sm">
            A mercadoria devolvida volta ao estoque da loja (ou à avaria), ao custo da venda. O caixa de
            origem fica sabendo pela sincronização.
            {!p.kitParcial && ' O combo volta inteiro, na mesma proporção do vendido.'}
          </Text>
          {p.avisos.map((a) => (
            <Alert
              key={a.codigo}
              color={a.exigeConfirmacao ? 'orange' : 'yellow'}
              icon={a.exigeConfirmacao ? <IconAlertTriangle size={16} /> : <IconInfoCircle size={16} />}
              p="xs"
            >
              {a.mensagem}
            </Alert>
          ))}
          <Table.ScrollContainer minWidth={680}>
            <Table aria-label="Itens a devolver">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Produto</Table.Th>
                  <Table.Th ta="right">Vendido</Table.Th>
                  <Table.Th ta="right">Já devolvido</Table.Th>
                  <Table.Th w={130}>Devolver</Table.Th>
                  <Table.Th w={130}>Destino</Table.Th>
                  <Table.Th ta="right">Valor</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {p.itens.map((i) => {
                  const l = linhas[i.itemVendaId];
                  const escolhida = escolhidas.find((e) => e.item.itemVendaId === i.itemVendaId);
                  const invalida = invalidas.includes(i);
                  const nada = !dec(i.devolvivel).gt(0);
                  return (
                    <Table.Tr key={i.itemVendaId}>
                      <Table.Td>
                        {i.produtoCodigo ? `${i.produtoCodigo} - ` : ''}
                        {i.descricao}
                        {i.kitDescricao && (
                          <Text size="xs" c="dimmed">
                            Combo {i.kitDescricao}
                          </Text>
                        )}
                        {i.soValor && (
                          <Text size="xs" c="dimmed">
                            Só o valor volta (não há estoque próprio a devolver)
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td ta="right">
                        {qtd(i.quantidade)} {i.unidade}
                      </Table.Td>
                      <Table.Td ta="right">{qtd(i.quantidadeDevolvida)}</Table.Td>
                      <Table.Td>
                        <Group gap={4} wrap="nowrap">
                          <TextInput
                            size="xs"
                            aria-label={`Quantidade a devolver de ${i.descricao}`}
                            placeholder="0"
                            disabled={nada}
                            value={l?.quantidade ?? ''}
                            onChange={(e) => alterar(i.itemVendaId, { quantidade: e.currentTarget.value })}
                            error={
                              invalida
                                ? `Até ${qtd(i.devolvivel)}`
                                : erroCampos?.[`itens.${escolhidas.indexOf(escolhida!)}.quantidade`]?.[0]
                            }
                          />
                          {!nada && (
                            <Button
                              size="compact-xs"
                              variant="subtle"
                              aria-label={`Devolver tudo de ${i.descricao}`}
                              onClick={() =>
                                alterar(i.itemVendaId, {
                                  quantidade: quantidadeParaCampo(i.devolvivel),
                                })
                              }
                            >
                              Tudo
                            </Button>
                          )}
                        </Group>
                      </Table.Td>
                      <Table.Td>
                        <Select
                          size="xs"
                          aria-label={`Destino de ${i.descricao}`}
                          data={[
                            { value: 'estoque', label: 'Estoque' },
                            { value: 'avaria', label: 'Avaria' },
                          ]}
                          allowDeselect={false}
                          disabled={nada}
                          value={l?.destino ?? 'estoque'}
                          onChange={(v) =>
                            alterar(i.itemVendaId, { destino: (v ?? 'estoque') as Linha['destino'] })
                          }
                        />
                      </Table.Td>
                      <Table.Td ta="right">{escolhida ? reais(escolhida.valor) : '—'}</Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {/* Com o a prazo abatendo, o valor da mercadoria não é o que volta ao cliente: os dois aparecem com nome próprio. */}
          <Text size="sm" ta="right" data-testid="total-devolucao">
            {abate ? (
              <>
                Valor da mercadoria devolvida: <b>{reais(total)}</b> · Volta ao cliente: <b>{reais(volta)}</b>
              </>
            ) : (
              <>
                Total a devolver: <b>{reais(total)}</b>
              </>
            )}
          </Text>
          {dec(p.valorAPrazo).gt(0) && (
            <Alert color="blue" icon={<IconInfoCircle size={16} />} p="xs" data-testid="a-prazo-devolucao">
              Esta venda tem {reais(p.valorAPrazo)} a prazo ainda não pagos: o valor devolvido abate primeiro
              essa parte (não volta ao cliente nem vira vale; as parcelas são acertadas no financeiro).
              {escolhidas.length > 0 && (
                <>
                  {' '}
                  Abate do a prazo: <b>{reais(abateAPrazo)}</b>; volta ao cliente: <b>{reais(volta)}</b>.
                </>
              )}
            </Alert>
          )}
          {combosIncompletos.length > 0 && (
            <Alert
              color="orange"
              icon={<IconAlertTriangle size={16} />}
              p="xs"
              data-testid="combo-incompleto"
            >
              O combo volta inteiro: devolva todos os itens dele na mesma proporção do vendido (a loja não
              permite a troca parcial de combo).
            </Alert>
          )}
          <Textarea
            label="Motivo da devolução"
            description={`De ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres (${tamanho}).`}
            required
            autosize
            minRows={2}
            maxLength={MOTIVO_CANCELAMENTO_VENDA_MAX}
            value={motivo}
            onChange={(e) => setMotivo(e.currentTarget.value)}
            error={erroCampos?.motivo?.[0]}
          />
          {abate && !pedeResolucao ? (
            <Text size="sm" data-testid="nada-a-devolver">
              Nada volta ao cliente: o valor inteiro abate o a prazo da venda. Não há vale nem dinheiro; só a
              mercadoria entra no estoque.
            </Text>
          ) : (
            <Radio.Group
              label="Como o valor volta ao cliente"
              required
              value={resolucao}
              onChange={(v) => setResolucao(v as ResolucaoDevolucaoErp)}
              error={erroCampos?.resolucao?.[0]}
            >
              <Stack gap={6} mt="xs">
                {RESOLUCOES_DEVOLUCAO_ERP.map((r) => {
                  const disponivel = p.resolucoes.includes(r);
                  return (
                    <Radio
                      key={r}
                      value={r}
                      disabled={!disponivel}
                      label={
                        !disponivel
                          ? `${ROTULOS_RESOLUCAO_DEVOLUCAO_ERP[r]} (disponível quando os caixas forem atualizados para a versão que lê os vales do ERP)`
                          : r === 'dinheiro'
                            ? `${ROTULOS_RESOLUCAO_DEVOLUCAO_ERP[r]}: com o financeiro integrado, sai da conta escolhida, por padrão o cofre da loja`
                            : ROTULOS_RESOLUCAO_DEVOLUCAO_ERP[r]
                      }
                    />
                  );
                })}
              </Stack>
            </Radio.Group>
          )}
          {pedeConta && (
            <Select
              label="Conta de onde sai o dinheiro"
              description="O dinheiro devolvido sai desta conta corrente no financeiro."
              placeholder="A padrão da loja (destino da sangria, senão a Caixa – loja)"
              data={p.contasDevolucao.map((c) => ({ value: c.id, label: c.descricao }))}
              value={contaDevolucaoId ?? p.contaDevolucaoPadraoId}
              onChange={(id) => setContaDevolucaoId(id)}
              searchable
              allowDeselect={false}
              error={erroCampos?.contaCorrenteDevolucaoId?.[0]}
            />
          )}
          {comVale && (
            <Alert color="blue" icon={<IconInfoCircle size={16} />} p="xs" data-testid="vale-a-emitir">
              Será emitido um vale-troca de {reais(volta)}, válido por {p.vale!.validadeDias} dias
              {p.vale!.clienteNome ? `, no nome de ${p.vale!.clienteNome}` : ''}
              {p.vale!.exigeConferencia
                ? ', com os 4 dígitos de conferência (mostrados só uma vez, para imprimir)'
                : ''}
              .
            </Alert>
          )}
          {pedeCliente && (
            <SeletorPessoa
              label="Cliente do vale"
              description={`Obrigatório para vale acima de ${reais(p.vale!.exigeClienteAcima)}.`}
              required
              disabled={!pode('pessoas.ver')}
              placeholder={
                pode('pessoas.ver') ? 'Nome, código ou CPF/CNPJ' : 'Sem permissão para buscar pessoas'
              }
              value={clienteValeId}
              onChange={(id) => setClienteValeId(id)}
              error={erroCampos?.clienteValeId?.[0]}
            />
          )}
          {exigeCiencia && (
            <Checkbox
              label="Estou ciente: se o caixa também trocar estes itens, confiro a devolução em dobro pelo alerta."
              checked={ciente}
              onChange={(e) => setCiente(e.currentTarget.checked)}
            />
          )}
          {erro && (!erroCampos || Object.keys(erroCampos).some((c) => c.startsWith('itens.'))) && (
            <Alert color="red" p="xs">
              {erro.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={fechar}>
              Voltar
            </Button>
            <Button
              leftSection={<IconArrowBackUp size={16} />}
              disabled={!pronto}
              loading={devolver.isPending}
              onClick={() => devolver.mutate()}
            >
              {abate
                ? comValor
                  ? `Devolver ${reais(volta)}`
                  : 'Devolver os itens'
                : `Devolver ${reais(total)}`}
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

/**
 * Cancelar a devolução feita no ERP (F3-B59; no bloco Trocas da venda, `vendas.cancelar`): o motivo (15 a 255); a API
 * estorna a entrada no estoque, devolve a quantidade e a situação da venda e cancela o vale da devolução, e recusa
 * (409) com o vale já usado ou reservado num caixa.
 */
export function ModalCancelarDevolucao({
  troca,
  aberto,
  aoFechar,
}: {
  troca: TrocaDetalhe;
  aberto: boolean;
  aoFechar: () => void;
}) {
  const queryClient = useQueryClient();
  const [motivo, setMotivo] = useState('');
  const vendaId = troca.vendaOrigemId!;
  const fechar = () => {
    setMotivo('');
    cancelar.reset();
    aoFechar();
  };
  const cancelar = useMutation({
    mutationFn: () =>
      apiErp.post<VendaDetalhe>(`/vendas/${segmento(vendaId)}/devolucoes/${segmento(troca.id)}/cancelar`, {
        motivo,
      } satisfies CancelarDevolucao),
    onSuccess: (detalhe) => {
      queryClient.setQueryData<VendaDetalhe>(['venda', vendaId], detalhe);
      void queryClient.invalidateQueries({ queryKey: ['troca', troca.id] });
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vales'] });
      notifications.show({ color: 'green', message: `Devolução ${troca.codigo ?? ''} cancelada.` });
      fechar();
    },
  });
  const tamanho = motivo.trim().length;
  const motivoValido = tamanho >= MOTIVO_CANCELAMENTO_VENDA_MIN && tamanho <= MOTIVO_CANCELAMENTO_VENDA_MAX;
  const erroCampos = cancelar.error instanceof ErroRequisicao ? cancelar.error.campos : undefined;
  return (
    <Modal opened={aberto} onClose={fechar} title={`Cancelar a devolução ${troca.codigo ?? ''}`} size="md">
      <Stack>
        <Text size="sm">
          A mercadoria sai de novo do estoque, a quantidade volta à venda
          {troca.valeId ? ' e o vale da devolução é cancelado (só se ainda não foi usado)' : ''}.
          {troca.resolucao === 'dinheiro' && dec(troca.valorTotal).gt(dec(troca.valorAPrazoAbatido ?? '0'))
            ? ' O dinheiro devolvido ao cliente fica por sua conta acertar.'
            : ''}
          {dec(troca.valorAPrazoAbatido ?? '0').gt(0)
            ? ` Os ${reais(troca.valorAPrazoAbatido!)} que ela abateu voltam ao a prazo da venda.`
            : ''}
        </Text>
        <Textarea
          label="Motivo do cancelamento"
          description={`De ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres (${tamanho}).`}
          required
          autosize
          minRows={2}
          maxLength={MOTIVO_CANCELAMENTO_VENDA_MAX}
          data-autofocus
          value={motivo}
          onChange={(e) => setMotivo(e.currentTarget.value)}
          error={erroCampos?.motivo?.[0]}
        />
        {cancelar.error && !erroCampos && (
          <Alert color="red" p="xs">
            {(cancelar.error as Error).message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={fechar}>
            Voltar
          </Button>
          <Button
            color="red"
            leftSection={<IconBan size={16} />}
            disabled={!motivoValido}
            loading={cancelar.isPending}
            onClick={() => cancelar.mutate()}
          >
            Cancelar devolução
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
