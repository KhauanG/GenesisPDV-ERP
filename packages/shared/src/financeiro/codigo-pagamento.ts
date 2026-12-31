/**
 * A leitura do código de pagamento da parcela (ERP 14.5; Fase 4, F4-B2; README da API › decisão 309): o que o usuário
 * cola ou o leitor lê no campo "Código de barras/PIX" da conta a pagar. Só confere e extrai, sem rede e sem nada fiscal:
 *
 * - **boleto bancário**: a linha digitável de 47 dígitos (os três DVs de campo pelo módulo 10 e o DV geral pelo
 *   módulo 11) ou o código de barras de 44 dígitos do leitor (convertido para a linha); extrai o banco, o **valor** e o
 *   **vencimento** pelo fator, com o **reinício do fator em 22/02/2025** (FEBRABAN: o fator 9999 foi 21/02/2025 e o
 *   1000 voltou em 22/02/2025);
 * - **arrecadação/convênio** (concessionárias, tributos): a linha de 48 dígitos ou o código de 44, começando com 8; o
 *   módulo 10 ou 11 pelo identificador de valor (3º dígito: 6 e 7 no 10, 8 e 9 no 11); o valor quando é efetivo;
 * - **PIX copia e cola** (BR Code, EMV QRCPS-MPM): o CRC16 do fim, a chave ou a URL (o PIX dinâmico), o beneficiário, a
 *   cidade, o valor (quando há) e o txid.
 *
 * Os casos dos testes são sempre **inventados** (boletos e chaves que não existem), nunca de uma conta real.
 */
import { decTexto } from '../decimal.js';
import { diaValido, diasEntre, somarDias } from './datas.js';

export interface BoletoLido {
  tipo: 'boleto';
  linhaDigitavel: string;
  codigoBarras: string;
  /** Código do banco (3 dígitos). */
  banco: string;
  /** Moeda (9 = Real). */
  moeda: string;
  /** Valor do documento; nulo quando o boleto não traz valor (zeros). */
  valor: string | null;
  /** Vencimento pelo fator; nulo com o fator 0000 (sem vencimento). */
  vencimento: string | null;
  /** O fator de vencimento (4 dígitos), para conferência. */
  fatorVencimento: string;
}

export interface ArrecadacaoLida {
  tipo: 'arrecadacao';
  linhaDigitavel: string;
  codigoBarras: string;
  /** Segmento (2º dígito): 1 prefeituras, 2 saneamento, 3 energia e gás, 4 telecomunicações, 5 órgãos governamentais… */
  segmento: string;
  /** O valor efetivo; nulo quando o código traz a referência (identificador 7 ou 9) e não o valor em reais. */
  valor: string | null;
}

export interface PixLido {
  tipo: 'pix';
  /** O texto inteiro, como veio (sem os espaços das pontas). */
  copiaCola: string;
  /** A chave PIX (o PIX estático); nula no dinâmico. */
  chave: string | null;
  /** A URL do payload (o PIX dinâmico, sem `https://`); nula no estático. */
  url: string | null;
  beneficiario: string;
  cidade: string;
  /** O valor fixo do QR; nulo quando quem paga digita. */
  valor: string | null;
  /** O identificador da transação; nulo quando ausente ou `***`. */
  txid: string | null;
}

export interface CodigoInvalido {
  tipo: 'invalido';
  motivo: string;
}

export type CodigoPagamentoLido = BoletoLido | ArrecadacaoLida | PixLido | CodigoInvalido;

const invalido = (motivo: string): CodigoInvalido => ({ tipo: 'invalido', motivo });

// ---------------------------------------------------------------------------------------------------------------
// Módulos

/** Módulo 10 (FEBRABAN): pesos 2, 1, 2… da direita para a esquerda; o produto acima de 9 soma os dígitos. */
export function modulo10(digitos: string): number {
  let soma = 0;
  let peso = 2;
  for (let i = digitos.length - 1; i >= 0; i--) {
    const p = Number(digitos[i]) * peso;
    soma += p > 9 ? Math.floor(p / 10) + (p % 10) : p;
    peso = peso === 2 ? 1 : 2;
  }
  const resto = soma % 10;
  return resto === 0 ? 0 : 10 - resto;
}

function soma11(digitos: string): number {
  let soma = 0;
  let peso = 2;
  for (let i = digitos.length - 1; i >= 0; i--) {
    soma += Number(digitos[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  return soma % 11;
}

/** DV geral do boleto bancário (módulo 11, pesos 2 a 9): resto 0, 1 ou 10 → 1. */
export function modulo11Boleto(digitos: string): number {
  const dv = 11 - soma11(digitos);
  return dv === 0 || dv === 10 || dv === 11 ? 1 : dv;
}

/** Módulo 11 da arrecadação (pesos 2 a 9): resto 0 ou 1 → 0; senão 11 − resto. */
export function modulo11Arrecadacao(digitos: string): number {
  const resto = soma11(digitos);
  return resto <= 1 ? 0 : 11 - resto;
}

// ---------------------------------------------------------------------------------------------------------------
// Boleto bancário

/**
 * O primeiro ciclo conta os dias desde 07/10/1997 (o fator 1000 foi 03/07/2000 e o 9999, 21/02/2025); o segundo
 * recomeça no 1000 em 22/02/2025.
 */
const BASE_FATOR_ANTIGA = '1997-10-07';
const INICIO_CICLO_NOVO = '2025-02-22';

/**
 * O vencimento do fator (4 dígitos; 0000 = sem vencimento). Desde 22/02/2025 o fator recomeçou em 1000, então cada
 * fator de 1000 a 9999 serve a dois dias, um em cada ciclo (com 9.000 dias, quase 25 anos, entre eles): vale o mais
 * perto de `hoje`. Um boleto de janeiro de 2025 (fator perto de 9999) lido em 2026 é do ciclo antigo; um de 2027 (fator
 * perto de 1700), do novo. O fator abaixo de 1000 só existe no ciclo antigo (antes de 03/07/2000).
 */
export function vencimentoDoFator(fator: string, hoje: string): string | null {
  const f = Number(fator);
  if (f === 0) return null;
  const antigo = somarDias(BASE_FATOR_ANTIGA, f);
  if (f < 1000) return antigo;
  const novo = somarDias(INICIO_CICLO_NOVO, f - 1000);
  return Math.abs(diasEntre(hoje, antigo)) <= Math.abs(diasEntre(hoje, novo)) ? antigo : novo;
}

/** Linha digitável (47) → código de barras (44). */
function linhaParaBarras(l: string): string {
  return (
    l.slice(0, 4) + l.slice(32, 33) + l.slice(33, 47) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31)
  );
}

/** Código de barras (44) → linha digitável (47), com os DVs de campo. */
function barrasParaLinha(b: string): string {
  const c1 = b.slice(0, 4) + b.slice(19, 24);
  const c2 = b.slice(24, 34);
  const c3 = b.slice(34, 44);
  return `${c1}${modulo10(c1)}${c2}${modulo10(c2)}${c3}${modulo10(c3)}${b.slice(4, 5)}${b.slice(5, 19)}`;
}

function valorDosCentavos(digitos: string): string | null {
  const centavos = BigInt(digitos);
  if (centavos === 0n) return null;
  return decTexto(`${centavos / 100n}.${String(centavos % 100n).padStart(2, '0')}`, 2);
}

function lerBoletoBarras(barras: string, hoje: string, linha: string | null): CodigoPagamentoLido {
  const dv = Number(barras[4]);
  const semDv = barras.slice(0, 4) + barras.slice(5);
  if (modulo11Boleto(semDv) !== dv) return invalido('O dígito verificador geral do boleto não confere');
  const fator = barras.slice(5, 9);
  return {
    tipo: 'boleto',
    linhaDigitavel: linha ?? barrasParaLinha(barras),
    codigoBarras: barras,
    banco: barras.slice(0, 3),
    moeda: barras.slice(3, 4),
    valor: valorDosCentavos(barras.slice(9, 19)),
    vencimento: vencimentoDoFator(fator, hoje),
    fatorVencimento: fator,
  };
}

function lerBoletoLinha(linha: string, hoje: string): CodigoPagamentoLido {
  const campos: [string, number, number][] = [
    ['1', 0, 9],
    ['2', 10, 20],
    ['3', 21, 31],
  ];
  for (const [nome, inicio, fim] of campos) {
    if (modulo10(linha.slice(inicio, fim)) !== Number(linha[fim])) {
      return invalido(`O dígito verificador do campo ${nome} do boleto não confere`);
    }
  }
  return lerBoletoBarras(linhaParaBarras(linha), hoje, linha);
}

// ---------------------------------------------------------------------------------------------------------------
// Arrecadação

function dvArrecadacao(identificador: string): ((d: string) => number) | null {
  if (identificador === '6' || identificador === '7') return modulo10;
  if (identificador === '8' || identificador === '9') return modulo11Arrecadacao;
  return null;
}

function lerArrecadacaoBarras(barras: string, linha: string | null): CodigoPagamentoLido {
  const modulo = dvArrecadacao(barras[2]!);
  if (!modulo) return invalido('Identificador de valor da arrecadação inválido (3º dígito)');
  if (modulo(barras.slice(0, 3) + barras.slice(4)) !== Number(barras[3])) {
    return invalido('O dígito verificador geral da arrecadação não confere');
  }
  const linhaCalculada = [0, 11, 22, 33]
    .map((i) => {
      const bloco = barras.slice(i, i + 11);
      return `${bloco}${modulo(bloco)}`;
    })
    .join('');
  const efetivo = barras[2] === '6' || barras[2] === '8';
  return {
    tipo: 'arrecadacao',
    linhaDigitavel: linha ?? linhaCalculada,
    codigoBarras: barras,
    segmento: barras[1]!,
    valor: efetivo ? valorDosCentavos(barras.slice(4, 15)) : null,
  };
}

function lerArrecadacaoLinha(linha: string): CodigoPagamentoLido {
  const modulo = dvArrecadacao(linha[2]!);
  if (!modulo) return invalido('Identificador de valor da arrecadação inválido (3º dígito)');
  let barras = '';
  for (let b = 0; b < 4; b++) {
    const bloco = linha.slice(b * 12, b * 12 + 11);
    if (modulo(bloco) !== Number(linha[b * 12 + 11])) {
      return invalido(`O dígito verificador do bloco ${b + 1} da arrecadação não confere`);
    }
    barras += bloco;
  }
  return lerArrecadacaoBarras(barras, linha);
}

// ---------------------------------------------------------------------------------------------------------------
// PIX (BR Code)

/** Os bytes UTF-8 do texto (sem o `TextEncoder`, que o build do shared não tipa: ele roda no Node e no navegador). */
function bytesUtf8(texto: string): number[] {
  const bytes: number[] = [];
  for (const caractere of texto) {
    const c = caractere.codePointAt(0)!;
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
  }
  return bytes;
}

/** CRC16/CCITT-FALSE (polinômio 0x1021, início 0xFFFF) dos bytes UTF-8, em 4 hexadecimais maiúsculos. */
export function crc16Pix(texto: string): string {
  let crc = 0xffff;
  for (const byte of bytesUtf8(texto)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** Lê os campos TLV (id de 2 dígitos, tamanho de 2 dígitos, valor); nulo se não fecha exatamente no fim. */
function lerTlv(texto: string): Map<string, string> | null {
  const campos = new Map<string, string>();
  let i = 0;
  while (i < texto.length) {
    const cabecalho = texto.slice(i, i + 4);
    if (!/^\d{4}$/.test(cabecalho)) return null;
    const tamanho = Number(cabecalho.slice(2));
    const valor = texto.slice(i + 4, i + 4 + tamanho);
    if (valor.length !== tamanho) return null;
    if (!campos.has(cabecalho.slice(0, 2))) campos.set(cabecalho.slice(0, 2), valor);
    i += 4 + tamanho;
  }
  return campos;
}

const GUI_PIX = 'br.gov.bcb.pix';

function lerPix(texto: string): CodigoPagamentoLido {
  const fim = texto.slice(-8);
  if (!/^6304[0-9A-Fa-f]{4}$/.test(fim)) return invalido('PIX sem o CRC no fim (campo 63)');
  if (crc16Pix(texto.slice(0, -4)) !== fim.slice(4).toUpperCase())
    return invalido('O CRC do PIX não confere');
  const campos = lerTlv(texto);
  if (!campos) return invalido('PIX com campo malformado');
  if (!texto.startsWith('000201')) return invalido('PIX sem o indicador de formato (campo 00)');
  let chave: string | null = null;
  let url: string | null = null;
  let achouPix = false;
  for (let id = 26; id <= 51; id++) {
    const conta = campos.get(String(id));
    if (conta === undefined) continue;
    const sub = lerTlv(conta);
    if (!sub || sub.get('00')?.toLowerCase() !== GUI_PIX) continue;
    achouPix = true;
    chave = sub.get('01') ?? null;
    url = sub.get('25') ?? null;
    break;
  }
  if (!achouPix) return invalido('O código não é um PIX (sem br.gov.bcb.pix)');
  if (!chave && !url) return invalido('PIX sem a chave nem a URL');
  const moeda = campos.get('53');
  if (moeda !== undefined && moeda !== '986') return invalido('PIX em moeda que não é o Real');
  const beneficiario = campos.get('59');
  const cidade = campos.get('60');
  if (!beneficiario || !cidade) return invalido('PIX sem o beneficiário ou a cidade');
  const valorTexto = campos.get('54');
  if (valorTexto !== undefined && !/^\d{1,13}(\.\d{1,2})?$/.test(valorTexto))
    return invalido('Valor do PIX inválido');
  const adicionais = campos.has('62') ? lerTlv(campos.get('62')!) : null;
  const txid = adicionais?.get('05') ?? null;
  return {
    tipo: 'pix',
    copiaCola: texto,
    chave,
    url,
    beneficiario,
    cidade,
    valor: valorTexto === undefined ? null : decTexto(valorTexto, 2),
    txid: txid === null || txid === '***' ? null : txid,
  };
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * Lê o código colado ou bipado (ERP 14.5). `hoje` (o dia no fuso da loja) decide o ciclo do fator de vencimento do
 * boleto; sem ele, o dia de hoje em UTC. Pontos, espaços e hífens da linha digitável são ignorados; o PIX é lido como
 * veio (sem os espaços das pontas). Devolve o tipo e os dados, ou `invalido` com o motivo.
 */
export function lerCodigoPagamento(texto: string, hoje?: string): CodigoPagamentoLido {
  const referencia = hoje ?? new Date().toISOString().slice(0, 10);
  if (!diaValido(referencia)) return invalido('Data de referência inválida');
  const limpo = texto.trim();
  if (limpo === '') return invalido('Código vazio');
  if (limpo.startsWith('000201')) return lerPix(limpo);
  if (!/^[\d\s.-]+$/.test(limpo)) return invalido('Código com caracteres que não são dígitos');
  const digitos = limpo.replace(/\D/g, '');
  const arrecadacao = digitos.startsWith('8');
  if (digitos.length === 44) {
    return arrecadacao ? lerArrecadacaoBarras(digitos, null) : lerBoletoBarras(digitos, referencia, null);
  }
  if (digitos.length === 47 && !arrecadacao) return lerBoletoLinha(digitos, referencia);
  if (digitos.length === 48 && arrecadacao) return lerArrecadacaoLinha(digitos);
  return invalido(
    'Código com tamanho inválido: a linha do boleto tem 47 dígitos, o código de barras 44 e a conta de consumo 48',
  );
}
