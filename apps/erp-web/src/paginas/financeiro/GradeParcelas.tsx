import {
  avisoCodigoPagamento,
  dec,
  decTexto,
  dividirParcelas,
  DIAS_QUINZENA,
  ErroRegraFinanceira,
  lerCodigoPagamento,
  PARCELAS_MAXIMO_CONTA,
  preenchimentoPeloCodigo,
  type ParcelaContaDetalhe,
  type SituacaoParcelaExibida,
  type TipoContaFinanceira,
} from '@genesis/shared';
import {
  ActionIcon,
  Alert,
  Button,
  Grid,
  Group,
  Modal,
  NumberInput,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconQrcode } from '@tabler/icons-react';
import { useState } from 'react';
import { QrCode } from '../../componentes/QrCode';
import { GradeItens, type ColunaGrade, type PropsCampoGrade } from '../../componentes/grade/GradeItens';
import { dataDaGrade, dataParaGrade, textoDecimal } from '../../componentes/grade/decimal';
import { reais } from '../vendas/comum';
import { BadgeSituacao, CopiarCodigo } from './contas-comum';

/**
 * A grade de parcelas das contas (Fase 4, F4-B9; ERP 14.2 "Parcela única" e "Lançar múltiplas parcelas", 14.5; README
 * do ERP › decisão 142): os valores ficam como o texto digitado (pt-BR) e as contas da tela são em decimal (`dec`),
 * nunca em `number`. A soma das parcelas fecha com o total esperado (o do gerador ou o da renegociação): a falta (ou a
 * sobra) aparece em vermelho e a gravação espera. A parcela **fixa** (com baixa válida ou fora de Em aberto) não muda
 * nem sai do lugar (a posição é o número dela na API). O código de barras/PIX (o pagar) preenche o valor e o vencimento
 * vazios pelo `preenchimentoPeloCodigo` e avisa a divergência pelo `avisoCodigoPagamento` (o mesmo texto da API).
 * O "Gerar financeiro?" das entradas (F4-B13; README do ERP › decisão 146) usa a grade `simples` (vencimento, valor e
 * código: sem acréscimo, desconto nem observação, que o documento não guarda) e o gerador de 1 a 60 parcelas; a da
 * NF-e (F4-B14; decisão 147) também a coluna Duplicata (`comDocumento`: o número da duplicata do XML).
 */

export interface LinhaParcela {
  chave: string;
  /** A parcela gravada (na alteração); `null` na nova. */
  id: string | null;
  /** `dd/mm/aaaa`. */
  vencimento: string;
  valor: string;
  acrescimo: string;
  desconto: string;
  codigoBarrasPix: string;
  observacao: string;
  /** O número da duplicata da NF-e (F4-B14, `comDocumento`); fora dela não existe. */
  documento?: string;
  /** Com baixa válida ou fora de Em aberto: volta como está, na mesma posição. */
  fixa: boolean;
  /** A posição gravada (0 é a primeira): a da parcela fixa não muda. */
  posicao: number | null;
  situacaoExibida: SituacaoParcelaExibida | null;
}

let sequencia = 0;
const novaChave = () => `p${++sequencia}`;

/** O decimal da API ("1234.50") no campo pt-BR ("1234,50"). */
export const paraCampo = (v: string) => v.replace('.', ',');

export function linhaVazia(vencimento = ''): LinhaParcela {
  return {
    chave: novaChave(),
    id: null,
    vencimento,
    valor: '',
    acrescimo: '',
    desconto: '',
    codigoBarrasPix: '',
    observacao: '',
    fixa: false,
    posicao: null,
    situacaoExibida: null,
  };
}

/** As parcelas gravadas na grade (a renegociada, a cancelada e a com baixa ficam fixas). */
export function linhasDoDetalhe(parcelas: readonly ParcelaContaDetalhe[]): LinhaParcela[] {
  return parcelas.map((p, i) => ({
    chave: p.id,
    id: p.id,
    vencimento: dataParaGrade(p.vencimento),
    valor: paraCampo(p.valor),
    acrescimo: paraCampo(p.acrescimo),
    desconto: paraCampo(p.desconto),
    codigoBarrasPix: p.codigoBarrasPix ?? '',
    observacao: p.observacao ?? '',
    fixa: p.situacao !== 'em_aberto' || p.comBaixa,
    posicao: i,
    situacaoExibida: p.situacaoExibida,
  }));
}

/** O decimal do campo; o vazio é zero (o acréscimo e o desconto); `null` = não é número. */
const decimalDoCampo = (t: string) => (t.trim() === '' ? '0' : textoDecimal(t));

/** O valor líquido da linha (valor + acréscimo − desconto) em decimal; `null` enquanto algum campo não é número. */
export function liquidoDaLinha(l: Pick<LinhaParcela, 'valor' | 'acrescimo' | 'desconto'>): string | null {
  const valor = textoDecimal(l.valor);
  const acrescimo = decimalDoCampo(l.acrescimo);
  const desconto = decimalDoCampo(l.desconto);
  if (valor === null || acrescimo === null || desconto === null) return null;
  return decTexto(dec(valor).plus(dec(acrescimo)).minus(dec(desconto)), 2);
}

/** A soma dos **valores** (o `valor_total` da conta, sem acréscimo nem desconto: MD 3.9.4), só das linhas legíveis. */
export function somaDosValores(linhas: readonly Pick<LinhaParcela, 'valor'>[]): string {
  return decTexto(
    linhas.reduce((s, l) => {
      const v = textoDecimal(l.valor);
      return v === null ? s : s.plus(dec(v));
    }, dec(0)),
    2,
  );
}

/** A diferença da soma para o total esperado (positiva = falta, negativa = sobra); `null` sem total esperado. */
export function faltaParaOTotal(
  linhas: readonly Pick<LinhaParcela, 'valor'>[],
  total: string | null,
): string | null {
  if (total === null) return null;
  return decTexto(dec(total).minus(dec(somaDosValores(linhas))), 2);
}

/** Os erros da linha (a fixa não é conferida: volta como veio). */
export function errosDaLinha(l: LinhaParcela): Partial<Record<keyof LinhaParcela | '_linha', string>> {
  if (l.fixa) return {};
  const e: Partial<Record<keyof LinhaParcela | '_linha', string>> = {};
  const venc = dataDaGrade(l.vencimento);
  if (!venc) e.vencimento = venc === null ? 'Informe o vencimento' : 'Data inválida: use dd/mm/aaaa';
  const valor = textoDecimal(l.valor);
  if (valor === null) e.valor = 'Informe o valor da parcela';
  else if (!dec(valor).gt(0)) e.valor = 'O valor precisa ser maior que zero';
  const acrescimo = decimalDoCampo(l.acrescimo);
  const desconto = decimalDoCampo(l.desconto);
  if (acrescimo === null || dec(acrescimo).lt(0)) e.acrescimo = 'Acréscimo inválido';
  if (desconto === null || dec(desconto).lt(0)) e.desconto = 'Desconto inválido';
  else if (valor !== null && acrescimo !== null && dec(desconto).gt(dec(valor).plus(dec(acrescimo))))
    e.desconto = 'O desconto passa do valor da parcela';
  return e;
}

/** A parcela como o `parcelaContaSchema` espera (o texto digitado vai como decimal com ponto). */
export function parcelaParaCorpo(l: LinhaParcela) {
  return {
    vencimento: dataDaGrade(l.vencimento) ?? l.vencimento,
    valor: textoDecimal(l.valor) ?? l.valor,
    acrescimo: decimalDoCampo(l.acrescimo) ?? l.acrescimo,
    desconto: decimalDoCampo(l.desconto) ?? l.desconto,
    codigoBarrasPix: l.codigoBarrasPix.trim() || null,
    observacao: l.observacao.trim() || null,
  };
}

/** O aviso do código da linha (o mesmo texto que a API devolve na gravação), com o número da posição. */
export function avisoDaLinha(l: LinhaParcela, numero: number, hoje: string): string | null {
  if (!l.codigoBarrasPix.trim()) return null;
  return avisoCodigoPagamento(
    {
      numero,
      vencimento: dataDaGrade(l.vencimento) ?? '',
      valor: textoDecimal(l.valor) ?? '0',
      acrescimo: decimalDoCampo(l.acrescimo) ?? '0',
      desconto: decimalDoCampo(l.desconto) ?? '0',
    },
    l.codigoBarrasPix,
    hoje,
  );
}

/**
 * O código colado na parcela: guarda o texto e preenche o valor e o vencimento que estão vazios (ERP 14.5). O valor
 * só quando a origem deixa mudar os valores.
 */
export function aplicarCodigo(
  l: LinhaParcela,
  codigo: string,
  hoje: string,
  valoresEditaveis: boolean,
): LinhaParcela {
  const nova = { ...l, codigoBarrasPix: codigo };
  const p = preenchimentoPeloCodigo(
    { vencimento: dataDaGrade(l.vencimento) ?? '', valor: valoresEditaveis ? l.valor : '1' },
    codigo,
    hoje,
  );
  if (p.valor) nova.valor = paraCampo(p.valor);
  if (p.vencimento) nova.vencimento = dataParaGrade(p.vencimento);
  return nova;
}

/**
 * As parcelas geradas na grade que já tem parcelas fixas: a fixa não sai nem muda de posição (a API casa as parcelas
 * pela posição; a fixa movida seria uma parcela com baixa mudada, 422 `PARCELA_COM_BAIXA`). Ficam como estão todas as
 * linhas até a **última** fixa (as em aberto antes dela também, porque tirá-las moveria a fixa) e as geradas trocam só
 * as que vêm depois. `abertasMantidas` conta as em aberto que ficaram (a tela avisa).
 */
export function juntarGeradas(
  atuais: readonly LinhaParcela[],
  geradas: readonly LinhaParcela[],
): { linhas: LinhaParcela[]; mantidas: number; abertasMantidas: number } {
  let ultimaFixa = -1;
  atuais.forEach((l, i) => {
    if (l.fixa) ultimaFixa = i;
  });
  const mantidas = atuais.slice(0, ultimaFixa + 1);
  return {
    linhas: [...mantidas, ...geradas],
    mantidas: mantidas.length,
    abertasMantidas: mantidas.filter((l) => !l.fixa).length,
  };
}

function CampoTexto({
  campo,
  valor,
  aoMudar,
  travado,
  numerico,
}: {
  campo: PropsCampoGrade;
  valor: unknown;
  aoMudar: (v: string) => void;
  travado: boolean;
  numerico?: boolean;
}) {
  const { ref, ...resto } = campo;
  return (
    <TextInput
      ref={ref as (el: HTMLInputElement | null) => void}
      {...resto}
      disabled={campo.disabled || travado}
      size="xs"
      value={String(valor ?? '')}
      onChange={(ev) => aoMudar(ev.currentTarget.value)}
      inputMode={numerico ? 'decimal' : undefined}
      styles={numerico ? { input: { textAlign: 'right' } } : undefined}
      error={campo['aria-invalid'] ? true : undefined}
    />
  );
}

export interface PropsGradeParcelas {
  tipo: TipoContaFinanceira;
  linhas: LinhaParcela[];
  aoMudar: (linhas: LinhaParcela[]) => void;
  /** O total que a soma tem de fechar (o gerador, a renegociação); `null` = a soma é o total. */
  totalEsperado: string | null;
  /** A origem deixa mudar valor, acréscimo e desconto (e a quantidade de parcelas). */
  valoresEditaveis: boolean;
  /** Mostra a coluna Situação (a conta gravada). */
  comSituacao?: boolean;
  mostrarErros?: boolean;
  somenteLeitura?: boolean;
  /** Dia de hoje (o ciclo do fator de vencimento do boleto). */
  hoje: string;
  /** A parcela fixa que sairia ou mudaria de lugar (a grade recusa e avisa). */
  aoRecusar?: (mensagem: string) => void;
  /** Só vencimento, valor e código (as entradas de mercadoria, F4-B13): sem acréscimo, desconto e observação. */
  simples?: boolean;
  /** A coluna Duplicata antes do vencimento (a NF-e de entrada, F4-B14). */
  comDocumento?: boolean;
}

export function GradeParcelas(p: PropsGradeParcelas) {
  const [qr, setQr] = useState<string | null>(null);
  const comCodigo = p.tipo === 'pagar';
  const travaValor = (l: LinhaParcela) => l.fixa || !p.valoresEditaveis;
  const alterarLinha = (chave: string, f: (l: LinhaParcela) => LinhaParcela) =>
    p.aoMudar(p.linhas.map((l) => (l.chave === chave ? f(l) : l)));

  // A parcela fixa não sai nem muda de posição: a lista nova que a mexe é recusada (a API recusaria igual).
  function aoMudar(novas: LinhaParcela[]) {
    const fixaMexida = p.linhas.find(
      (l) => l.fixa && novas.findIndex((n) => n.chave === l.chave) !== l.posicao,
    );
    if (fixaMexida) {
      p.aoRecusar?.(
        `A parcela ${(fixaMexida.posicao ?? 0) + 1} já tem baixa ou não está em aberto: não sai nem muda de lugar.`,
      );
      return;
    }
    p.aoMudar(novas);
  }

  const colunas: ColunaGrade<LinhaParcela>[] = [
    ...(p.comDocumento
      ? [
          {
            campo: 'documento',
            rotulo: 'Duplicata',
            tipo: 'texto',
            largura: 90,
            editor: ({ linha, valor, aoMudar: mudar, campo }) => (
              <CampoTexto campo={campo} valor={valor} aoMudar={mudar} travado={linha.fixa} />
            ),
          } satisfies ColunaGrade<LinhaParcela>,
        ]
      : []),
    {
      campo: 'vencimento',
      rotulo: 'Vencimento',
      tipo: 'texto',
      largura: 120,
      editor: ({ linha, valor, aoMudar: mudar, campo }) => (
        <CampoTexto campo={campo} valor={valor} aoMudar={mudar} travado={linha.fixa} />
      ),
    },
    ...(p.simples ? (['valor'] as const) : (['valor', 'acrescimo', 'desconto'] as const)).map(
      (c): ColunaGrade<LinhaParcela> => ({
        campo: c,
        rotulo: c === 'valor' ? 'Valor' : c === 'acrescimo' ? 'Acréscimo' : 'Desconto',
        tipo: 'dinheiro',
        largura: 110,
        editor: ({ linha, valor, aoMudar: mudar, campo }) => (
          <CampoTexto campo={campo} valor={valor} aoMudar={mudar} travado={travaValor(linha)} numerico />
        ),
      }),
    ),
    ...(p.simples
      ? []
      : [
          {
            campo: 'chave',
            rotulo: 'Líquido',
            tipo: 'leitura',
            largura: 110,
            formato: (l) => {
              const v = liquidoDaLinha(l);
              return v === null ? '—' : reais(v);
            },
          } satisfies ColunaGrade<LinhaParcela>,
        ]),
    ...(comCodigo
      ? [
          {
            campo: 'codigoBarrasPix',
            rotulo: 'Código de barras/PIX',
            tipo: 'texto',
            largura: 300,
            editor: ({ linha, valor, campo }) => {
              const codigo = String(valor ?? '');
              const pix = !!codigo.trim() && lerCodigoPagamento(codigo, p.hoje).tipo === 'pix';
              return (
                <Group gap={2} wrap="nowrap">
                  <CampoTexto
                    campo={campo}
                    valor={valor}
                    travado={linha.fixa}
                    aoMudar={(v) =>
                      alterarLinha(linha.chave, (l) => aplicarCodigo(l, v, p.hoje, !travaValor(l)))
                    }
                  />
                  {codigo.trim() && <CopiarCodigo codigo={codigo} />}
                  {pix && (
                    <Tooltip label="QR code do PIX" withArrow>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        aria-label="Mostrar o QR code do PIX"
                        onClick={() => setQr(codigo)}
                      >
                        <IconQrcode size={16} />
                      </ActionIcon>
                    </Tooltip>
                  )}
                </Group>
              );
            },
          } satisfies ColunaGrade<LinhaParcela>,
        ]
      : []),
    ...(p.simples
      ? []
      : [
          {
            campo: 'observacao',
            rotulo: 'Observação',
            tipo: 'texto',
            largura: 180,
            editor: ({ linha, valor, aoMudar: mudar, campo }) => (
              <CampoTexto campo={campo} valor={valor} aoMudar={mudar} travado={linha.fixa} />
            ),
          } satisfies ColunaGrade<LinhaParcela>,
        ]),
    ...(p.comSituacao
      ? [
          {
            campo: 'situacaoExibida',
            rotulo: 'Situação',
            tipo: 'leitura',
            largura: 130,
            formato: (l) => (l.situacaoExibida ? <BadgeSituacao situacao={l.situacaoExibida} /> : 'Nova'),
          } satisfies ColunaGrade<LinhaParcela>,
        ]
      : []),
  ];

  const soma = somaDosValores(p.linhas);
  const falta = faltaParaOTotal(p.linhas, p.totalEsperado);
  const avisos = comCodigo
    ? p.linhas.map((l, i) => avisoDaLinha(l, i + 1, p.hoje)).filter((a): a is string => !!a)
    : [];

  return (
    <Stack gap="xs">
      <GradeItens<LinhaParcela>
        rotulo="Parcelas"
        linhas={p.linhas}
        aoMudar={aoMudar}
        colunas={colunas}
        novaLinha={() => linhaVazia()}
        chave={(l) => l.chave}
        validar={errosDaLinha}
        mostrarErros={p.mostrarErros}
        somenteLeitura={p.somenteLeitura}
        linhasFixas={!p.valoresEditaveis}
        rotuloInserir="Inserir parcela"
      />
      <Group justify="flex-end" gap="xl" data-testid="soma-parcelas">
        <Text size="sm">
          Soma das parcelas: <b>{reais(soma)}</b>
        </Text>
        {p.totalEsperado !== null && (
          <Text size="sm">
            Total: <b>{reais(p.totalEsperado)}</b>
          </Text>
        )}
        {falta !== null && !dec(falta).isZero() && (
          <Text size="sm" c="red" fw={600} role="alert">
            {dec(falta).gt(0) ? `Falta ${reais(falta)}` : `Sobra ${reais(falta.replace(/^-/, ''))}`}
          </Text>
        )}
      </Group>
      {avisos.length > 0 && (
        <Alert color="yellow" variant="light" title="Código de barras/PIX">
          <Stack gap={2}>
            {avisos.map((a) => (
              <Text key={a} size="sm">
                {a}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}
      {qr && (
        <Modal opened onClose={() => setQr(null)} title="QR code do PIX" centered size="auto">
          <Stack align="center" gap="xs">
            <QrCode texto={qr} rotulo="QR code do PIX" tamanho={240} />
            <Text size="xs" c="dimmed">
              Aponte a câmera do app do banco para pagar.
            </Text>
          </Stack>
        </Modal>
      )}
    </Stack>
  );
}

export type IntervaloGerador = 'mensal' | 'quinzenal' | 'dias';

/**
 * O gerador de parcelas (ERP 14.2, "Lançar múltiplas parcelas"): a quantidade (2 a 120), o primeiro vencimento, o
 * intervalo (mensal no mesmo dia, quinzenal ou a cada N dias) e o valor (o total a dividir ou o valor de cada parcela).
 * A divisão é a do shared (`dividirParcelas`: os centavos que sobram vão para a primeira; o mês curto cai no último dia).
 * O das entradas de mercadoria (F4-B13) vai de 1 a 60, sem o quinzenal, e divide o total geral (`somenteTotal`).
 */
export function GeradorParcelas({
  vencimentoPadrao,
  totalPadrao = '',
  aoGerar,
  somenteTotal = false,
  minimo = 2,
  maximo = PARCELAS_MAXIMO_CONTA,
  quantidadePadrao = 2,
  semQuinzenal = false,
  rotuloTotal,
}: {
  vencimentoPadrao: string;
  totalPadrao?: string;
  /** As linhas geradas e o total que a soma tem de fechar. */
  aoGerar: (linhas: LinhaParcela[], total: string) => void;
  /** Só o total a dividir (a renegociação, que já sabe o total). */
  somenteTotal?: boolean;
  minimo?: number;
  maximo?: number;
  quantidadePadrao?: number;
  /** Só mensal e a cada N dias (ERP 13.3, o intervalo do "Gerar financeiro?"). */
  semQuinzenal?: boolean;
  /** Com `somenteTotal`, o total a dividir mostrado ao lado ("Total geral: R$ …"). */
  rotuloTotal?: string;
}) {
  const [quantidade, setQuantidade] = useState<number | string>(quantidadePadrao);
  const [primeiro, setPrimeiro] = useState(vencimentoPadrao);
  const [intervalo, setIntervalo] = useState<IntervaloGerador>('mensal');
  const [dias, setDias] = useState<number | string>(30);
  const [modo, setModo] = useState<'total' | 'parcela'>('total');
  const [valor, setValor] = useState(totalPadrao);
  const [erro, setErro] = useState<string | null>(null);

  function gerar() {
    setErro(null);
    const n = Number(quantidade);
    if (!Number.isInteger(n) || n < 1 || n > maximo) {
      setErro(`Informe de 1 a ${maximo} parcelas`);
      return;
    }
    const v = textoDecimal(somenteTotal ? totalPadrao : valor);
    if (v === null || !dec(v).gt(0)) {
      setErro('Informe o valor');
      return;
    }
    const total = decTexto(modo === 'parcela' && !somenteTotal ? dec(v).times(n) : dec(v), 2);
    try {
      const geradas = dividirParcelas(
        total,
        n,
        primeiro,
        intervalo === 'mensal'
          ? { tipo: 'mensal' }
          : intervalo === 'quinzenal'
            ? { tipo: 'quinzenal' }
            : { tipo: 'dias', dias: Number(dias) },
      );
      aoGerar(
        geradas.map((g) => ({ ...linhaVazia(dataParaGrade(g.vencimento)), valor: paraCampo(g.valor) })),
        total,
      );
    } catch (e) {
      setErro(e instanceof ErroRegraFinanceira ? e.message : (e as Error).message);
    }
  }

  return (
    <Paper withBorder p="sm" radius="md">
      <Grid align="flex-end">
        <Grid.Col span={{ base: 6, sm: 2 }}>
          <NumberInput
            label="Quantidade"
            min={minimo}
            max={maximo}
            allowDecimal={false}
            value={quantidade}
            onChange={setQuantidade}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 6, sm: 3 }}>
          <TextInput
            label="Primeiro vencimento"
            type="date"
            value={primeiro}
            onChange={(e) => setPrimeiro(e.currentTarget.value)}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 8, sm: 3 }}>
          <Select
            label="Intervalo"
            allowDeselect={false}
            value={intervalo}
            onChange={(v) => v && setIntervalo(v as IntervaloGerador)}
            data={[
              { value: 'mensal', label: 'Mensal (mesmo dia)' },
              ...(semQuinzenal ? [] : [{ value: 'quinzenal', label: `Quinzenal (${DIAS_QUINZENA} dias)` }]),
              { value: 'dias', label: 'A cada N dias' },
            ]}
          />
        </Grid.Col>
        {intervalo === 'dias' && (
          <Grid.Col span={{ base: 4, sm: 1 }}>
            <NumberInput
              label="Dias"
              min={1}
              max={365}
              allowDecimal={false}
              value={dias}
              onChange={setDias}
            />
          </Grid.Col>
        )}
        {!somenteTotal && (
          <>
            <Grid.Col span={{ base: 12, sm: 3 }}>
              <SegmentedControl
                fullWidth
                value={modo}
                onChange={(v) => setModo(v as 'total' | 'parcela')}
                data={[
                  { value: 'total', label: 'Total a dividir' },
                  { value: 'parcela', label: 'Por parcela' },
                ]}
              />
            </Grid.Col>
            <Grid.Col span={{ base: 6, sm: 2 }}>
              <TextInput
                label={modo === 'total' ? 'Valor total' : 'Valor da parcela'}
                inputMode="decimal"
                value={valor}
                onChange={(e) => setValor(e.currentTarget.value)}
              />
            </Grid.Col>
          </>
        )}
        {somenteTotal && rotuloTotal && (
          <Grid.Col span={{ base: 6, sm: 'content' }}>
            <Text size="sm" pb={8}>
              {rotuloTotal}
            </Text>
          </Grid.Col>
        )}
        <Grid.Col span={{ base: 6, sm: 'content' }}>
          <Button variant="light" onClick={gerar}>
            Gerar parcelas
          </Button>
        </Grid.Col>
      </Grid>
      {erro && (
        <Text c="red" size="sm" mt="xs">
          {erro}
        </Text>
      )}
    </Paper>
  );
}
