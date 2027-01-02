import {
  FORMAS_DEVOLUCAO_CANCELAMENTO,
  modulosCode128B,
  SILENCIO_CODE128,
  MOTIVO_CANCELAMENTO_VENDA_MAX,
  MOTIVO_CANCELAMENTO_VENDA_MIN,
  ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO,
  type CancelarVendaEntrada,
  type FormaDevolucaoCancelamento,
  type PreviaCancelamentoVenda,
  type RespostaCancelarVenda,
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
  Text,
  Textarea,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconBan, IconInfoCircle, IconPrinter } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { formatarData, formatarDataHora } from '../../util/formato';
import { reais } from './comum';

/**
 * Modal "Cancelar venda" (ERP 15.4.3; Fase 3, F3-B11; D112, D113): lê a prévia da API (`GET /vendas/:id/cancelamento`)
 * e mostra o bloqueio (sessão ainda aberta: "cancele no caixa"; o caixa já cancelou e não sincronizou; venda com troca
 * ou com documento fiscal) ou o formulário: o motivo (15 a 255, como no caixa), a forma de devolução ao cliente na
 * venda de caixa fechado (lançada no financeiro integrado, F4-B17: no dinheiro do cofre, a conta corrente de onde ele
 * sai, por padrão a de destino da sangria da loja) e os avisos do caixa de origem — offline ou com eventos pendentes
 * pede o "estou ciente"; abaixo da versão que lê a projeção, só informa. Com pagamento em vale (F3-B42; D215), "R$ X
 * voltam ao vale" e a forma só para o resto ("Devolver R$ Y ao cliente"): a venda paga só com vale não pede forma.
 *
 * Desde o F3-B50 (D230), a forma **vale** emite um vale-compra do caixa 00 com o resto, quando a prévia a oferece (só
 * com a versão do caixa que lê o vale do ERP anunciada; antes disso fica desabilitada): o cliente é pedido acima de
 * `pdv.vale_exige_cliente_acima` quando a venda não tem cliente. Gravado, o modal mostra o vale com os 4 dígitos de
 * conferência **uma única vez** (não ficam no cache da venda nem em outra tela) e o "Imprimir vale" abre a impressão
 * pelo navegador; fechou sem imprimir, cancela-se o vale e emite-se um avulso no caixa.
 *
 * Desde o F3-B52b, a baixa interna (`baixaInterna` da prévia; PDV 16.14) troca o texto da devolução por "A mercadoria
 * volta ao estoque; não há dinheiro a devolver." e nunca pede a forma de devolução (a API não a exige).
 */
export function ModalCancelarVenda({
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
  const [motivo, setMotivo] = useState('');
  const [forma, setForma] = useState<FormaDevolucaoCancelamento | null>(null);
  const [ciente, setCiente] = useState(false);
  const [clienteValeId, setClienteValeId] = useState<string | null>(null);
  const [contaDevolucaoId, setContaDevolucaoId] = useState<string | null>(null);
  const [emitido, setEmitido] = useState<ValeEmitidoErp | null>(null);
  const previa = useQuery({
    queryKey: ['venda-cancelamento', venda.id],
    queryFn: ({ signal }) =>
      apiErp.get<PreviaCancelamentoVenda>(`/vendas/${segmento(venda.id)}/cancelamento`, { sinal: signal }),
    enabled: aberto,
    staleTime: 0,
  });
  const fechar = () => {
    setMotivo('');
    setForma(null);
    setCiente(false);
    setClienteValeId(null);
    setContaDevolucaoId(null);
    setEmitido(null);
    cancelar.reset();
    aoFechar();
  };
  const cancelar = useMutation({
    mutationFn: () =>
      apiErp.post<RespostaCancelarVenda>(`/vendas/${segmento(venda.id)}/cancelar`, {
        motivo,
        formaDevolucao: p?.exigeFormaDevolucao ? forma : null,
        confirmarAvisos: ciente,
        clienteValeId: pedeCliente ? clienteValeId : null,
        // Nula = a conta padrão da loja (a API confere a escolhida).
        contaCorrenteDevolucaoId: pedeConta ? contaDevolucaoId : null,
      } satisfies CancelarVendaEntrada),
    onSuccess: ({ valeEmitido, ...detalhe }) => {
      // O vale emitido (com os 4 dígitos) fica só no estado do modal, fora do cache da venda.
      queryClient.setQueryData<VendaDetalhe>(['venda', venda.id], detalhe);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vales'] });
      void queryClient.invalidateQueries({ queryKey: ['auditoria', 'vendas', venda.id] });
      notifications.show({ color: 'green', message: `Venda ${venda.numeroExibicao} cancelada.` });
      if (valeEmitido) setEmitido(valeEmitido);
      else fechar();
    },
    onError: (e) => {
      // A situação mudou entre a prévia e a gravação (novo aviso, o cancelamento do caixa chegou, outro usuário já
      // cancelou): relê a prévia e também o detalhe e a listagem atrás do modal, senão a página continua com a venda
      // "Finalizada" e o botão "Cancelar venda" até recarregar (o QueryClient não relê ao fechar o modal).
      if (e instanceof ErroRequisicao && (e.status === 409 || (e.status === 422 && !e.campos))) {
        setCiente(false);
        void previa.refetch();
        void queryClient.invalidateQueries({ queryKey: ['venda', venda.id] });
        void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      }
    },
  });
  const p = previa.data;
  const pedeCliente = forma === 'vale' && !!p?.vale?.exigeCliente && !p.vale.clienteId;
  // F4-B17: a conta do dinheiro do cofre, só com o financeiro integrado (a prévia traz as contas).
  const pedeConta = forma === 'dinheiro_cofre' && (p?.contasDevolucao.length ?? 0) > 0;
  const tamanho = motivo.trim().length;
  const motivoValido = tamanho >= MOTIVO_CANCELAMENTO_VENDA_MIN && tamanho <= MOTIVO_CANCELAMENTO_VENDA_MAX;
  const exigeCiencia = p?.avisos.some((a) => a.exigeConfirmacao) ?? false;
  const pronto =
    !!p?.podeCancelar &&
    motivoValido &&
    (!p.exigeFormaDevolucao || forma !== null) &&
    (!pedeCliente || clienteValeId !== null) &&
    (!exigeCiencia || ciente);
  const erro = cancelar.error as Error | null;
  const erroCampos = cancelar.error instanceof ErroRequisicao ? cancelar.error.campos : undefined;
  return (
    <Modal opened={aberto} onClose={fechar} title={`Cancelar a venda ${venda.numeroExibicao}`} size="lg">
      {emitido ? (
        <ValeEmitido vale={emitido} aoFechar={fechar} />
      ) : previa.isError ? (
        <Alert color="red">{(previa.error as Error).message}</Alert>
      ) : !p ? (
        <Skeleton h={160} />
      ) : p.bloqueio ? (
        <Stack>
          <Alert color="red" icon={<IconBan size={18} />} title="Esta venda não pode ser cancelada aqui">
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
          {p.baixaInterna ? (
            <Text size="sm" data-testid="cancelar-baixa-interna">
              Esta é uma baixa interna (avaria ou consumo da loja), não uma venda. A mercadoria volta ao
              estoque; não há dinheiro a devolver. O caixa de origem fica sabendo pela sincronização.
            </Text>
          ) : (
            <Text size="sm">
              O cancelamento devolve ao estoque o que a venda baixou, ao custo da venda
              {p.devolveVazios ? ', e os cascos vazios que o cliente trouxe voltam para ele' : ''}. O caixa de
              origem fica sabendo pela sincronização.
            </Text>
          )}
          {p.cascosARecolher > 0 && (
            <Alert color="yellow" icon={<IconInfoCircle size={16} />} p="xs" data-testid="cascos-a-recolher">
              Recolher {p.cascosARecolher.toLocaleString('pt-BR')}{' '}
              {p.cascosARecolher === 1 ? 'casco emprestado' : 'cascos emprestados'} do cliente: o empréstimo
              (comodato) volta com o cancelamento e o saldo de cascos dele é abatido.
            </Alert>
          )}
          {Number(p.valorVoltaAoVale) > 0 && (
            <Alert color="blue" icon={<IconInfoCircle size={16} />} p="xs" data-testid="volta-ao-vale">
              {reais(p.valorVoltaAoVale)} voltam ao vale do cliente: o valor pago com vale volta ao saldo dele
              {Number(p.valorADevolver) > 0
                ? ` e só o resto (${reais(p.valorADevolver)}) é devolvido de outra forma.`
                : ', e não há nada a devolver de outra forma.'}
            </Alert>
          )}
          {Number(p.valorValeCancelado) > 0 && (
            <Alert color="orange" icon={<IconAlertTriangle size={16} />} p="xs" data-testid="vale-cancelado">
              {reais(p.valorValeCancelado)} foram pagos com um vale que já foi cancelado: o valor não volta a
              ele (nenhum caixa o aceita mais) e entra na devolução ao cliente
              {p.exigeFormaDevolucao ? ` (${reais(p.valorADevolver)})` : ''}.
            </Alert>
          )}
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
          {p.exigeFormaDevolucao && (
            <Radio.Group
              label="Como a devolução ao cliente foi feita"
              description={
                `Devolver ${reais(p.valorADevolver)} ao cliente: o caixa já foi fechado, então a devolução é feita ` +
                'fora dele. Com o financeiro integrado, a devolução entra em "Devoluções de vendas": o dinheiro sai ' +
                'da conta escolhida (por padrão, o cofre da loja) e o PIX da conta do PIX; o estorno no cartão ' +
                'cancela o que a adquirente ainda ia pagar (o que ela já pagou vira uma conta a pagar a ela); o vale ' +
                'não lança, ele carrega o valor.'
              }
              required
              value={forma}
              onChange={(v) => setForma(v as FormaDevolucaoCancelamento)}
              error={erroCampos?.formaDevolucao?.[0]}
            >
              <Stack gap={6} mt="xs">
                {FORMAS_DEVOLUCAO_CANCELAMENTO.map((f) => {
                  const disponivel = p.formasDevolucao.includes(f);
                  return (
                    <Radio
                      key={f}
                      value={f}
                      disabled={!disponivel}
                      label={
                        disponivel
                          ? ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO[f]
                          : `${ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO[f]} (disponível quando os caixas forem atualizados para a versão que lê os vales do ERP)`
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
          {forma === 'vale' && p.vale && (
            <Alert color="blue" icon={<IconInfoCircle size={16} />} p="xs" data-testid="vale-a-emitir">
              Será emitido um vale-compra de {reais(p.valorADevolver)}, válido por {p.vale.validadeDias} dias
              {p.vale.clienteNome ? `, no nome de ${p.vale.clienteNome}` : ''}
              {p.vale.exigeConferencia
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
              label="Estou ciente: se o caixa também cancelou esta venda, confiro a devolução em dobro pelo alerta."
              checked={ciente}
              onChange={(e) => setCiente(e.currentTarget.checked)}
            />
          )}
          {erro && !erroCampos && (
            <Alert color="red" p="xs">
              {erro.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={fechar}>
              Voltar
            </Button>
            <Button
              color="red"
              leftSection={<IconBan size={16} />}
              disabled={!pronto}
              loading={cancelar.isPending}
              onClick={() => cancelar.mutate()}
            >
              Cancelar venda
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

/** Escapa o texto para o HTML da janela de impressão do vale. */
const html = (t: string) =>
  t.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Largura do módulo do código de barras do vale no papel (0,33 mm, a do crachá: o código inteiro cabe em 72 mm). */
const MODULO_VALE_MM = 0.33;

/**
 * O Code128 do código do vale em SVG (texto, para a janela de impressão), com a zona de silêncio: o mesmo desenho do
 * crachá (`CodigoBarras`), para o leitor do caixa bipar o vale do ERP como bipa o do caixa (`LayoutVale`).
 */
export function svgCode128Vale(codigo: string): string {
  const modulos = modulosCode128B(codigo);
  const total = modulos.length + 2 * SILENCIO_CODE128;
  const barras: string[] = [];
  for (let i = 0; i < modulos.length; i++) {
    if (modulos[i] !== '1') continue;
    let fim = i;
    while (modulos[fim + 1] === '1') fim++;
    barras.push(`<rect x="${SILENCIO_CODE128 + i}" y="0" width="${fim - i + 1}" height="10"/>`);
    i = fim;
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Código de barras ${html(codigo)}" ` +
    `data-modulos="${modulos}" viewBox="0 0 ${total} 10" preserveAspectRatio="none" shape-rendering="crispEdges" ` +
    `style="width:${(total * MODULO_VALE_MM).toFixed(2)}mm;height:12mm;display:block;margin:2mm auto">` +
    `${barras.join('')}</svg>`
  );
}

/**
 * Imprime o vale pelo navegador numa janela própria (a página do ERP não tem rota com os dígitos: eles não vão a URL,
 * histórico nem log); a janela se fecha depois da impressão. O conteúdo é o do vale do caixa (PDV › impressões,
 * `LayoutVale`): o código em texto e em Code128, o valor, a validade, o cliente, os 4 dígitos, a frase de bloqueio
 * (`vendas.vale_frase_bloqueio`) e o rodapé (`vendas.vale_rodape`) da loja. Todo texto vai escapado (`html`). O título
 * segue o tipo do vale: "VALE-TROCA" no da devolução feita no ERP (F3-B59), "VALE-COMPRA" no do cancelamento.
 */
export function imprimirVale(v: ValeEmitidoErp) {
  const janela = window.open('', '_blank', 'width=420,height=600');
  if (!janela) {
    notifications.show({
      color: 'red',
      message: 'O navegador bloqueou a janela de impressão. Libere os pop-ups.',
    });
    return;
  }
  janela.document
    .write(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Vale ${html(v.codigo)}</title>
<style>body{font-family:monospace;width:72mm;margin:4mm auto;font-size:13px}h1{font-size:16px;text-align:center}
.grande{font-size:20px;font-weight:bold;text-align:center;letter-spacing:2px}p{margin:4px 0}
.centro{text-align:center;white-space:pre-line}</style></head><body>
<h1>${v.tipo === 'vale_troca' ? 'VALE-TROCA' : 'VALE-COMPRA'}</h1><p>${html(v.lojaNome)}</p>${svgCode128Vale(v.codigo)}<p class="grande">${html(v.codigo)}</p>
<p>Valor: <b>${html(reais(v.valor))}</b></p><p>Válido até: ${html(formatarData(v.validade))}</p>
${v.pessoaNome ? `<p>Cliente: ${html(v.pessoaNome)}</p>` : ''}
${v.conferencia ? `<p>Conferência: <b>${html(v.conferencia)}</b></p>` : ''}
${v.fraseBloqueio ? `<p class="centro"><b>${html(v.fraseBloqueio)}</b></p>` : ''}
<p>Emitido em ${html(formatarDataHora(v.emitidoEm))}</p>
${v.rodape ? `<p class="centro">${html(v.rodape)}</p>` : ''}</body></html>`);
  janela.document.close();
  janela.focus();
  janela.print();
  janela.close();
}

/**
 * O vale emitido no cancelamento (vale-compra) ou na devolução (vale-troca, F3-B59): os 4 dígitos uma única vez, com o
 * "Imprimir vale". `semImprimir` é o que fazer se o vale não sair impresso (no cancelamento, cancelar o vale e emitir um
 * avulso no caixa; na devolução, cancelar a devolução, que cancela o vale, e refazê-la).
 */
export function ValeEmitido({
  vale: v,
  aoFechar,
  semImprimir = 'Fechou sem imprimir? Cancele o vale em Vendas › Vales e emita um avulso no caixa.',
}: {
  vale: ValeEmitidoErp;
  aoFechar: () => void;
  semImprimir?: string;
}) {
  return (
    <Stack data-testid="vale-emitido">
      <Alert color="green" icon={<IconInfoCircle size={18} />} title={`Vale ${v.codigo} emitido`}>
        <Text size="sm">
          {v.tipo === 'vale_troca' ? 'Vale-troca' : 'Vale-compra'} de <b>{reais(v.valor)}</b>, válido até{' '}
          {formatarData(v.validade)}
          {v.pessoaNome ? `, no nome de ${v.pessoaNome}` : ''}.
        </Text>
        {v.conferencia && (
          <Text size="sm" mt={4}>
            Conferência: <b data-testid="conferencia-vale">{v.conferencia}</b>. Imprima agora: este código não
            aparece de novo. {semImprimir}
          </Text>
        )}
      </Alert>
      <Group justify="flex-end">
        <Button variant="default" onClick={aoFechar}>
          Fechar
        </Button>
        <Button leftSection={<IconPrinter size={16} />} onClick={() => imprimirVale(v)}>
          Imprimir vale
        </Button>
      </Group>
    </Stack>
  );
}
