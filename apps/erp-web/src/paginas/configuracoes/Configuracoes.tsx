import {
  ACOES_ATALHO_ESSENCIAIS,
  NUMERO_VENDA_MAXIMO,
  normalizarTeclaAtalho,
  VERSAO_PDV_R3,
  type AtalhoPdv,
  type NumeracaoVendaErp,
} from '@genesis/shared';
import {
  Alert,
  Button,
  Group,
  Loader,
  NumberInput,
  Paper,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDocumentTitle } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconDeviceFloppy, IconRestore } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { AvisoSaida, useAvisarPendente } from '../../componentes/AvisoSaida';
import { SeletorLoja } from '../../componentes/seletores';
import { CamposConfiguracoes } from './CamposConfiguracoes';
import {
  ABA_FINANCEIRO,
  ABA_GERAL,
  ABA_PARAMETROS,
  ABA_PDV,
  ABA_VENDAS,
  ID_TABELA_ATALHOS,
  ROTULOS_ACOES_ATALHO,
} from './rotulos';
import { TemplatesDocumentos } from './TemplatesDocumentos';

const ROTA = '/cadastros/configuracoes';
const ABAS = ['geral', 'parametros', 'pdv', 'vendas', 'orcamentos', 'financeiro'] as const;

/**
 * Cadastros › Configurações (ERP 9): abas Geral, Parâmetros (PDV), PDV com a tabela de atalhos, Vendas com o "Nº da
 * próxima venda" por loja (F3-B12) e os templates da impressão da venda e do recibo, Orçamentos com os templates do
 * orçamento (F3-B55) e Financeiro com as chaves da ERP 9.7 e os templates dos recibos da baixa e do e-mail (F4-B6).
 */
export function Configuracoes() {
  useDocumentTitle('Configurações · GenesisPDV');
  const { aba } = useParams();
  const navigate = useNavigate();
  const pode = usePode();
  const somenteLeitura = !pode('configuracoes.editar');
  // Cada bloco tem o próprio Gravar e guarda a própria edição; trocar de aba o desmonta, então também pergunta.
  const [campos, setCampos] = useState(false);
  const [outro, setOutro] = useState(false);
  // Os templates têm estado próprio: dividem a aba Vendas com o "Nº da próxima venda" e um não limpa o aviso do outro.
  const [templates, setTemplates] = useState(false);
  const ativa = (ABAS as readonly string[]).includes(aba ?? '') ? aba! : 'geral';
  return (
    <Stack gap="md">
      <Title order={2} size="h3">
        Configurações
      </Title>
      {somenteLeitura && (
        <Alert color="gray" variant="light">
          Somente leitura: você não tem permissão para alterar as configurações.
        </Alert>
      )}
      <Tabs
        value={ativa}
        onChange={(v) => v && navigate(`${ROTA}/${v}`, { replace: true })}
        keepMounted={false}
      >
        <Tabs.List mb="md">
          <Tabs.Tab value="geral">Geral</Tabs.Tab>
          <Tabs.Tab value="parametros">Parâmetros</Tabs.Tab>
          <Tabs.Tab value="pdv">PDV</Tabs.Tab>
          <Tabs.Tab value="vendas">Vendas</Tabs.Tab>
          <Tabs.Tab value="orcamentos">Orçamentos</Tabs.Tab>
          <Tabs.Tab value="financeiro">Financeiro</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="geral">
          <CamposConfiguracoes itens={ABA_GERAL} somenteLeitura={somenteLeitura} aoPendente={setCampos} />
        </Tabs.Panel>
        <Tabs.Panel value="parametros">
          <CamposConfiguracoes
            itens={ABA_PARAMETROS}
            somenteLeitura={somenteLeitura}
            aoPendente={setCampos}
          />
        </Tabs.Panel>
        <Tabs.Panel value="pdv">
          <Stack gap="lg">
            <CamposConfiguracoes itens={ABA_PDV} somenteLeitura={somenteLeitura} aoPendente={setCampos} />
            <TabelaAtalhos somenteLeitura={somenteLeitura} aoPendente={setOutro} />
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="vendas">
          <Stack gap="lg">
            <CamposConfiguracoes itens={ABA_VENDAS} somenteLeitura={somenteLeitura} aoPendente={setCampos} />
            <ProximaVendaErp somenteLeitura={somenteLeitura} aoPendente={setOutro} />
            <TemplatesDocumentos
              tipos={['impressao_venda', 'recibo_venda']}
              titulo="Templates de impressão da venda e do recibo"
              ajuda={
                'O Imprimir da venda do ERP usa o template padrão de "Impressão da venda" da loja (ou o de todas as ' +
                'lojas); o recibo não fiscal, o de "Recibo de venda". Os caixas ainda não leem estes templates.'
              }
              somenteLeitura={somenteLeitura}
              aoPendente={setTemplates}
            />
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="orcamentos">
          <TemplatesDocumentos
            tipos={['orcamento_logado', 'orcamento_nao_logado']}
            titulo="Templates de orçamento"
            ajuda={
              'O de "impressão e envio" é o do Imprimir/PDF do orçamento; para mandar ao cliente, use o "Copiar texto" ' +
              'e cole no WhatsApp. Por ora o orçamento não vai por e-mail nem por link (decisão D116): o do "link ' +
              'público" fica guardado, sem uso, até o envio voltar. Vale o padrão da loja, senão o de todas as lojas. ' +
              'O de "impressão e envio" também sai na impressora térmica do caixa, no orçamento salvo lá (a ' +
              'pré-visualização mostra como); o padrão de fábrica, sem edição, sai no layout próprio do caixa.'
            }
            somenteLeitura={somenteLeitura}
            aoPendente={setTemplates}
          />
        </Tabs.Panel>
        <Tabs.Panel value="financeiro">
          <Stack gap="lg">
            <CamposConfiguracoes
              itens={ABA_FINANCEIRO}
              somenteLeitura={somenteLeitura}
              aoPendente={setCampos}
            />
            <TemplatesDocumentos
              tipos={['recibo_receber', 'recibo_pagar', 'email_cliente']}
              titulo="Templates dos recibos e do e-mail ao cliente"
              ajuda={
                'O "Imprimir recibo" da baixa de contas a receber usa o template padrão de "Recibo de contas a ' +
                'receber" da loja da conta (ou o de todas as lojas), e o da baixa de contas a pagar, o de "Recibo de ' +
                'contas a pagar". O "E-mail ao cliente" fica guardado, sem envio por ora: a cobrança por e-mail vem ' +
                'com o boleto e o WhatsApp (Fase 7).'
              }
              somenteLeitura={somenteLeitura}
              aoPendente={setTemplates}
            />
          </Stack>
        </Tabs.Panel>
      </Tabs>
      <Text size="xs" c="dimmed">
        As abas Ordem de Serviço, Fiscal, Tributação e CFOP&apos;s entram com as fases que usam essas
        configurações. Valores por loja: Lojas › Parâmetros.
      </Text>
      <AvisoSaida
        ativo={campos || outro || templates}
        texto="Há configurações não gravadas nesta aba. Se sair agora, elas serão perdidas."
      />
    </Stack>
  );
}

/**
 * "Nº da próxima venda" das vendas do ERP, por loja (ERP 9.10; F3-B12): o contador do caixa 0. Só se edita com
 * "Numeração própria" ligada (e gravada); a API recusa o número que não passa do último usado.
 */
export function ProximaVendaErp({
  somenteLeitura,
  aoPendente,
}: {
  somenteLeitura?: boolean;
  aoPendente?: (pendente: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [lojaId, setLojaId] = useState<string | null>(null);
  const [valor, setValor] = useState<number | ''>('');
  const [erro, setErro] = useState<string | null>(null);
  useAvisarPendente(valor !== '', aoPendente);
  // Sob 'configuracoes': gravar "Numeração própria" no bloco acima invalida e relê esta também.
  const chave = ['configuracoes', 'numeracao-venda-erp', lojaId];
  const dados = useQuery({
    queryKey: chave,
    queryFn: () => apiErp.get<NumeracaoVendaErp>(`/lojas/${lojaId}/numeracao-venda-erp`),
    enabled: !!lojaId,
  });
  const gravar = useMutation({
    mutationFn: (proximoNumero: number) =>
      apiErp.put<NumeracaoVendaErp>(`/lojas/${lojaId}/numeracao-venda-erp`, { proximoNumero }),
    onSuccess: (r) => {
      queryClient.setQueryData(chave, r);
      setValor('');
      setErro(null);
      notifications.show({ color: 'green', message: `Próxima venda do ERP: nº ${r.proximoNumero}` });
    },
    onError: (e) => {
      setErro(
        e instanceof ErroRequisicao ? (e.campos?.proximoNumero?.[0] ?? e.message) : (e as Error).message,
      );
    },
  });
  const d = dados.data;
  const editavel = !somenteLeitura && !!d?.numeracaoPropria;
  return (
    <Paper withBorder p="sm">
      <Title order={5} mb="xs">
        Nº da próxima venda (vendas do ERP)
      </Title>
      <Group align="flex-end" gap="sm">
        <SeletorLoja
          label="Loja"
          w={260}
          size="xs"
          value={lojaId}
          onChange={(id) => {
            setLojaId(id);
            setValor('');
            setErro(null);
          }}
        />
        {d && (
          <>
            <NumberInput
              label="Nº da próxima venda"
              size="xs"
              w={180}
              allowDecimal={false}
              // Sem prender ao mínimo: o número menor que o último usado volta com a mensagem da API.
              min={1}
              max={NUMERO_VENDA_MAXIMO}
              clampBehavior="none"
              placeholder={String(d.proximoNumero)}
              value={valor}
              disabled={!editavel}
              error={erro}
              onChange={(v) => {
                setValor(typeof v === 'number' ? v : '');
                setErro(null);
              }}
            />
            {editavel && (
              <Button
                size="xs"
                leftSection={<IconDeviceFloppy size={14} />}
                disabled={valor === ''}
                loading={gravar.isPending}
                onClick={() => valor !== '' && gravar.mutate(valor)}
              >
                Gravar número
              </Button>
            )}
          </>
        )}
      </Group>
      {dados.isError && (
        <Alert color="red" mt="xs">
          {(dados.error as Error).message}
        </Alert>
      )}
      <Text size="xs" c="dimmed" mt="xs">
        {!lojaId
          ? 'Escolha a loja.'
          : d
            ? d.numeracaoPropria
              ? `Último número usado: ${d.ultimoNumero}. O próximo tem de ser maior que ele.`
              : `Próxima venda: nº ${d.proximoNumero}, na sequência. Para definir o número, ligue "Numeração própria" e grave.`
            : null}
      </Text>
    </Paper>
  );
}

type Linha = Omit<AtalhoPdv, 'id'> & { erro?: string };

/** Valida as teclas na tela (mesmas regras da API, PDV 28.3): formato e tecla única entre habilitados. */
export function validarAtalhos(linhas: Linha[]): Linha[] {
  const usadas = new Map<string, string>();
  return linhas.map((l) => {
    const tecla = normalizarTeclaAtalho(l.tecla);
    if (!tecla) return { ...l, erro: 'Tecla inválida (F1–F12, Ctrl/Alt + letra ou número)' };
    if (l.habilitado) {
      const outra = usadas.get(tecla.toLowerCase());
      if (outra) return { ...l, erro: `Tecla já usada em ${ROTULOS_ACOES_ATALHO[outra] ?? outra}` };
      usadas.set(tecla.toLowerCase(), l.acao);
    }
    return { ...l, tecla, erro: undefined };
  });
}

/** Tabela de atalhos do PDV (ERP 9.9): tecla, habilitado e ordem; Restaurar padrão. */
export function TabelaAtalhos({
  somenteLeitura,
  aoPendente,
}: {
  somenteLeitura?: boolean;
  aoPendente?: (pendente: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const dados = useQuery({
    queryKey: ['atalhos-pdv'],
    queryFn: () => apiErp.get<AtalhoPdv[]>('/atalhos-pdv'),
  });
  // `null` = sem edição: mostra o que veio do servidor.
  const [edicao, setEdicao] = useState<Linha[] | null>(null);
  // As essenciais (Concluir venda, Funções) ficam sempre ligadas: uma linha antiga desligada sai ligada no próximo gravar.
  const gravadas: Linha[] = (dados.data ?? []).map(({ id: _id, ...l }) => ({
    ...l,
    habilitado: l.habilitado || ACOES_ATALHO_ESSENCIAIS.includes(l.acao),
  }));
  const linhas: Linha[] = edicao ?? gravadas;
  const semErro = (ls: Linha[]) => JSON.stringify(ls.map((l) => ({ ...l, erro: undefined })));
  useAvisarPendente(!!edicao && semErro(edicao) !== semErro(gravadas), aoPendente);
  const setLinhas = (f: Linha[] | ((ls: Linha[]) => Linha[])) =>
    setEdicao(typeof f === 'function' ? f(linhas) : f);

  const aoGravar = (r: AtalhoPdv[]) => {
    queryClient.setQueryData(['atalhos-pdv'], r);
    setEdicao(null);
    notifications.show({ color: 'green', message: 'Atalhos gravados' });
  };
  const aoErro = (e: unknown) => {
    const campos = e instanceof ErroRequisicao ? e.campos : undefined;
    if (campos) {
      setLinhas((ls) => ls.map((l, i) => ({ ...l, erro: campos[`itens.${i}.tecla`]?.[0] ?? l.erro })));
    }
    notifications.show({ color: 'red', message: (e as Error).message });
  };
  const gravar = useMutation({
    mutationFn: (itens: Linha[]) =>
      apiErp.put<AtalhoPdv[]>('/atalhos-pdv', { itens: itens.map(({ erro: _e, ...l }) => l) }),
    onSuccess: aoGravar,
    onError: aoErro,
  });
  const restaurar = useMutation({
    mutationFn: () => apiErp.post<AtalhoPdv[]>('/atalhos-pdv/restaurar-padrao'),
    onSuccess: aoGravar,
    onError: aoErro,
  });

  function salvar() {
    const validadas = validarAtalhos(linhas);
    setLinhas(validadas);
    if (validadas.some((l) => l.erro)) return;
    gravar.mutate(validadas);
  }

  const mudar = (i: number, campo: keyof Linha, valor: unknown) =>
    setLinhas((ls) => ls.map((l, j) => (j === i ? { ...l, [campo]: valor, erro: undefined } : l)));

  // F3-B74: o botão do aviso do F9 ocupado chega com a âncora da tabela; rola até ela quando a lista carregar.
  const { hash } = useLocation();
  const carregada = !!dados.data;
  useEffect(() => {
    if (carregada && hash === `#${ID_TABELA_ATALHOS}`) {
      document.getElementById(ID_TABELA_ATALHOS)?.scrollIntoView?.({ behavior: 'smooth' });
    }
  }, [carregada, hash]);

  if (dados.isPending) return <Loader />;
  if (dados.isError) return <Alert color="red">{(dados.error as Error).message}</Alert>;
  return (
    <Paper withBorder p="sm" id={ID_TABELA_ATALHOS}>
      <Group justify="space-between" mb="xs">
        <Title order={5}>Atalhos do PDV</Title>
        {!somenteLeitura && (
          <Group gap="xs">
            <Button
              variant="default"
              size="xs"
              leftSection={<IconRestore size={14} />}
              loading={restaurar.isPending}
              onClick={() =>
                modals.openConfirmModal({
                  title: 'Restaurar padrão',
                  children: (
                    <Text size="sm">Voltar todas as teclas, a ordem e o habilitado para o padrão?</Text>
                  ),
                  labels: { confirm: 'Restaurar', cancel: 'Cancelar' },
                  onConfirm: () => restaurar.mutate(),
                })
              }
            >
              Restaurar padrão
            </Button>
            <Button
              size="xs"
              leftSection={<IconDeviceFloppy size={14} />}
              loading={gravar.isPending}
              onClick={salvar}
            >
              Gravar atalhos
            </Button>
          </Group>
        )}
      </Group>
      {/* F3-B13 (README do ERP › decisão 92): o caixa só aplica a tabela a partir da R3; a ação que a versão dele ainda
          não tem fica fora da barra e a tecla só bipa; as essenciais (ACOES_ATALHO_ESSENCIAIS) não se desligam. */}
      <Text size="xs" c="dimmed" mb="xs">
        O caixa aplica esta tabela a partir do PDV {VERSAO_PDV_R3}, depois da sincronização; os caixas mais
        antigos continuam com as teclas fixas. A ordem é a dos botões na barra do caixa. Uma ação que a versão
        do caixa ainda não tem fica fora da barra, e a tecla dela só emite um bipe. Concluir venda e Menu de
        funções não podem ser desabilitadas: sem elas o caixa não conclui a venda nem faz sangria ou
        fechamento. O ⚙ Central continua no fim da barra mesmo com a Central do PDV desabilitada (é a opção 8
        do menu de funções). Alt+F4, Ctrl+Alt+Del e Ctrl+Alt+T (tema do caixa) não podem ser usadas.
      </Text>
      <Table striped verticalSpacing={4}>
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Ação</Table.Th>
            <Table.Th w={200}>Atalho</Table.Th>
            <Table.Th w={110}>Habilitado</Table.Th>
            <Table.Th w={110}>Ordem</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {linhas.map((l, i) => (
            <Table.Tr key={l.acao}>
              <Table.Td>
                <Text size="sm">{ROTULOS_ACOES_ATALHO[l.acao] ?? l.acao}</Text>
              </Table.Td>
              <Table.Td>
                <TextInput
                  size="xs"
                  aria-label={`Tecla de ${ROTULOS_ACOES_ATALHO[l.acao] ?? l.acao}`}
                  value={l.tecla}
                  disabled={somenteLeitura}
                  error={l.erro}
                  onChange={(e) => mudar(i, 'tecla', e.currentTarget.value)}
                />
              </Table.Td>
              <Table.Td>
                <Switch
                  aria-label={`Habilitar ${ROTULOS_ACOES_ATALHO[l.acao] ?? l.acao}`}
                  checked={l.habilitado}
                  disabled={somenteLeitura || ACOES_ATALHO_ESSENCIAIS.includes(l.acao)}
                  title={
                    ACOES_ATALHO_ESSENCIAIS.includes(l.acao)
                      ? 'Sempre habilitada: o caixa precisa dela'
                      : undefined
                  }
                  onChange={(e) => mudar(i, 'habilitado', e.currentTarget.checked)}
                />
              </Table.Td>
              <Table.Td>
                <NumberInput
                  size="xs"
                  min={0}
                  max={999}
                  allowDecimal={false}
                  value={l.ordem}
                  disabled={somenteLeitura}
                  onChange={(v) => mudar(i, 'ordem', Number(v) || 0)}
                />
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}
