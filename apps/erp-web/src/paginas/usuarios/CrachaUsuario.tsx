import {
  type ConferenciaCracha,
  conteudoCracha,
  modulosCode128B,
  SILENCIO_CODE128,
  type UsuarioDetalhe,
} from '@genesis/shared';
import { Alert, Box, Button, Group, Loader, Stack, Text } from '@mantine/core';
import { IconPrinter } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { useEu } from '../../auth/sessao';

/** O crachá impresso pelo navegador (aba nova), aberto pelo formulário do usuário. */
export const urlCracha = (id: string) => `/cadastros/usuarios/${id}/cracha?imprimir=1`;

/** Largura do módulo do código de barras no papel (0,33 mm: lido por qualquer leitor, cabe no cartão). */
const MODULO_MM = 0.33;

/**
 * O Code128 do crachá em SVG: um retângulo por barra, com a zona de silêncio de cada lado. O desenho é em módulos
 * (`viewBox`), e a largura no papel é fixa em milímetros (a impressão do navegador não o estica).
 */
export function CodigoBarras({ texto, alturaMm = 12 }: { texto: string; alturaMm?: number }) {
  const modulos = modulosCode128B(texto);
  const total = modulos.length + 2 * SILENCIO_CODE128;
  const barras: { x: number; largura: number }[] = [];
  for (let i = 0; i < modulos.length; i++) {
    if (modulos[i] !== '1') continue;
    let fim = i;
    while (modulos[fim + 1] === '1') fim++;
    barras.push({ x: SILENCIO_CODE128 + i, largura: fim - i + 1 });
    i = fim;
  }
  return (
    <svg
      role="img"
      aria-label={`Código de barras ${texto}`}
      data-testid="codigo-barras"
      data-modulos={modulos}
      viewBox={`0 0 ${total} 10`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      style={{ width: `${(total * MODULO_MM).toFixed(2)}mm`, height: `${alturaMm}mm`, background: '#fff' }}
    >
      {barras.map((b) => (
        <rect key={b.x} x={b.x} y={0} width={b.largura} height={10} fill="#000" />
      ))}
    </svg>
  );
}

/**
 * "Imprimir crachá" do usuário (PDV 31.3; Fase 3, F3-B27; README do ERP › decisão 95): um cartão do tamanho de um
 * cartão de crédito (85,6 × 54 mm) numa folha A4, com a empresa, o nome, o código e o Code128 `U` + código, que o caixa
 * aceita no campo Usuário do login e da liberação do supervisor. O crachá só identifica: o PIN continua obrigatório.
 * Avisa quando o usuário está inativo (o caixa não o deixa entrar) e quando outro usuário tem o login igual ao texto do
 * crachá (o caixa procura o login antes do crachá e entenderia o crachá como esse outro usuário). O conflito vem da API
 * (`GET /usuarios/:id/cracha`, decisão 240 da API), que confere entre todos os usuários da empresa, como o caixa: a
 * listagem esconde de quem tem lojas restritas o Master e os usuários só de outras lojas. Aberto em aba nova com
 * `imprimir=1`, chama a impressão assim que os dados chegam e a conferência não acha conflito (com o conflito, ou sem
 * conseguir conferir, o aviso fica na tela e o botão "Imprimir" continua); o cabeçalho e o menu do ERP não saem no papel.
 */
export function CrachaUsuarioImpressao() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const eu = useEu();
  const usuario = useQuery({
    queryKey: ['usuario', id],
    queryFn: () => apiErp.get<UsuarioDetalhe>(`/usuarios/${segmento(id)}`),
    enabled: !!id,
  });
  const conteudo = usuario.data ? conteudoCracha(usuario.data.codigo) : null;
  // O conflito é o login de outro usuário igual ao texto do crachá, sem maiúsculas, entre todos os da empresa.
  const conferencia = useQuery({
    queryKey: ['usuario', id, 'cracha'],
    queryFn: () => apiErp.get<ConferenciaCracha>(`/usuarios/${segmento(id)}/cracha`),
    enabled: !!id,
  });
  const conflito = conferencia.data?.conflito ?? null;
  // A impressão automática só sem conflito: com ele, o aviso (fora do papel) ficaria atrás do diálogo de impressão.
  const pronto = !!usuario.data && conferencia.isSuccess && !conflito;
  const impresso = useRef(false);
  useEffect(() => {
    if (!pronto || impresso.current || params.get('imprimir') !== '1') return;
    impresso.current = true;
    // jsdom não implementa a impressão; o navegador abre a caixa de diálogo depois de desenhar o crachá.
    if (typeof window.print === 'function') setTimeout(() => window.print(), 300);
  }, [pronto, params]);

  if (usuario.isPending) return <Loader />;
  if (usuario.error) return <Alert color="red">{(usuario.error as Error).message}</Alert>;
  const u = usuario.data;
  return (
    <Stack gap="sm" className="cracha-usuario">
      <Stack gap="xs" className="nao-imprimir">
        <Group justify="space-between">
          <Text size="sm" c="dimmed">
            Use a impressão do navegador (escala 100%). Recorte na linha e plastifique ou cole num cartão.
          </Text>
          <Button leftSection={<IconPrinter size={16} />} onClick={() => window.print()}>
            Imprimir
          </Button>
        </Group>
        {!u.ativo && (
          <Alert color="yellow" data-testid="cracha-inativo">
            Usuário inativo: o caixa não deixa ele entrar nem liberar, com ou sem o crachá.
          </Alert>
        )}
        {conflito?.visivel && (
          <Alert color="red" data-testid="cracha-conflito">
            O login de {conflito.nome} ({conflito.login}) é igual ao texto deste crachá: o caixa entenderia o
            crachá como {conflito.nome}. Troque o login de {conflito.nome} antes de usar o crachá.
          </Alert>
        )}
        {conflito && !conflito.visivel && (
          <Alert color="red" data-testid="cracha-conflito">
            Outro usuário da empresa tem o login igual ao texto deste crachá: o caixa entenderia o crachá como
            esse outro usuário. Peça ao administrador para trocar o login dele antes de usar o crachá.
          </Alert>
        )}
        {conferencia.error && (
          <Alert color="yellow" data-testid="cracha-sem-conferencia">
            Não foi possível conferir se outro usuário tem o login igual ao texto deste crachá:{' '}
            {(conferencia.error as Error).message}
          </Alert>
        )}
      </Stack>
      <Box
        data-testid="cracha"
        style={{
          width: '85.6mm',
          height: '54mm',
          border: '1px dashed #888',
          borderRadius: '3mm',
          padding: '3mm 4mm',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          background: '#fff',
          color: '#000',
        }}
      >
        <Text size="xs" fw={600} ta="center" lineClamp={1}>
          {eu.empresa.nome}
        </Text>
        <Stack gap={0} align="center">
          <Text fw={700} size="lg" ta="center" lineClamp={1}>
            {u.nome}
          </Text>
          <Text size="xs">
            Código {u.codigo}
            {u.perfilNome ? ` · ${u.perfilNome}` : ''}
          </Text>
        </Stack>
        <Stack gap={0} align="center">
          <CodigoBarras texto={conteudo!} />
          <Text size="xs" ff="monospace">
            {conteudo}
          </Text>
        </Stack>
        <Text size="8px" ta="center">
          Crachá do caixa: passe no login ou na liberação e digite o PIN.
        </Text>
      </Box>
    </Stack>
  );
}
