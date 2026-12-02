import {
  diferencaCampos,
  rotuloAcaoAuditoria,
  rotuloEntidadeAuditoria,
  rotuloOrigemAuditoria,
  type CampoAuditoria,
  type LinhaAuditoria,
  type SituacaoCampoAuditoria,
} from '@genesis/shared';
import { Anchor, Badge, Drawer, Group, SimpleGrid, Stack, Switch, Table, Text, Title } from '@mantine/core';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { usePode } from '../../auth/permissoes';
import { formatarDataHora } from '../../util/formato';
import { rotaDoRegistro } from './entidades';

/** O destaque de cada situação do campo (a legenda da gaveta). */
const SITUACOES: Record<SituacaoCampoAuditoria, { rotulo: string; cor: string; fundo?: string }> = {
  alterado: { rotulo: 'Alterado', cor: 'yellow', fundo: 'var(--mantine-color-yellow-light)' },
  incluido: { rotulo: 'Incluído', cor: 'green', fundo: 'var(--mantine-color-green-light)' },
  removido: { rotulo: 'Removido', cor: 'red', fundo: 'var(--mantine-color-red-light)' },
  igual: { rotulo: 'Igual', cor: 'gray' },
};

/** O valor de um lado: "—" quando o campo não existia, "(vazio)" no nulo, o texto como está e o resto em JSON. */
export function valorAuditoria(v: unknown): string {
  if (v === undefined) return '—';
  if (v === null) return '(vazio)';
  if (typeof v === 'string') return v === '' ? '(texto vazio)' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function Campo({ rotulo, children }: { rotulo: string; children: ReactNode }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {rotulo}
      </Text>
      <Text size="sm" style={{ wordBreak: 'break-word' }}>
        {children}
      </Text>
    </div>
  );
}

/**
 * O detalhe de uma linha da auditoria (ERP 17.3; REL-B9; README do ERP › decisão 106): o cabeçalho (quem, quando,
 * onde, o quê), o **antes × depois lado a lado** pela `diferencaCampos` do shared, com os campos alterados, incluídos e
 * removidos destacados (por padrão só os que mudaram; "Mostrar os campos iguais" traz o resto), e os dados técnicos
 * (IP, navegador, evento do caixa, requisição), que só aparecem aqui. O `antes`/`depois` chega redigido pela API para
 * quem consulta (sem salário, custo ou linhas de outras lojas sem a permissão); o `***` é um valor protegido.
 */
export function GavetaAuditoria({ linha, aoFechar }: { linha: LinhaAuditoria | null; aoFechar: () => void }) {
  const pode = usePode();
  const [iguais, setIguais] = useState(false);
  const campos: CampoAuditoria[] = linha ? diferencaCampos(linha.antes, linha.depois, { iguais }) : [];
  const rota = linha ? rotaDoRegistro(linha.entidade, linha.registroId, pode) : null;
  const temDados = !!linha && (linha.antes != null || linha.depois != null);
  return (
    <Drawer
      opened={!!linha}
      onClose={aoFechar}
      position="right"
      size="xl"
      title={<Title order={3}>Detalhe da auditoria</Title>}
    >
      {linha && (
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Campo rotulo="Data/hora">{formatarDataHora(linha.ocorridoEm)}</Campo>
            <Campo rotulo="Usuário">{linha.usuarioNome ?? rotuloOrigemAuditoria(linha.origem)}</Campo>
            <Campo rotulo="Liberado por">{linha.autorizadoPorNome ?? '—'}</Campo>
            <Campo rotulo="Origem">{rotuloOrigemAuditoria(linha.origem)}</Campo>
            <Campo rotulo="Localização">{linha.localizacao ?? '—'}</Campo>
            <Campo rotulo="Loja">{linha.lojaNome ? `${linha.lojaCodigo} - ${linha.lojaNome}` : '—'}</Campo>
            <Campo rotulo="Entidade">{rotuloEntidadeAuditoria(linha.entidade)}</Campo>
            <Campo rotulo="Registro">
              {rota ? (
                <Anchor component={Link} to={rota} size="sm">
                  {linha.registroId}
                </Anchor>
              ) : (
                (linha.registroId ?? '—')
              )}
            </Campo>
            <Campo rotulo="Ação">{rotuloAcaoAuditoria(linha.acao)}</Campo>
            <Campo rotulo="Descrição">{linha.descricao ?? '—'}</Campo>
          </SimpleGrid>

          <Group justify="space-between" align="center">
            <Title order={4}>Antes × depois</Title>
            {temDados && (
              <Switch
                label="Mostrar os campos iguais"
                checked={iguais}
                onChange={(e) => setIguais(e.currentTarget.checked)}
              />
            )}
          </Group>
          {!temDados ? (
            <Text size="sm" c="dimmed">
              Esta ação não guardou o antes e o depois.
            </Text>
          ) : campos.length ? (
            <Table withTableBorder aria-label="Antes e depois">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Campo</Table.Th>
                  <Table.Th>Antes</Table.Th>
                  <Table.Th>Depois</Table.Th>
                  <Table.Th>Situação</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {campos.map((c) => {
                  const s = SITUACOES[c.situacao];
                  return (
                    <Table.Tr
                      key={c.caminho}
                      data-situacao={c.situacao}
                      style={s.fundo ? { backgroundColor: s.fundo } : undefined}
                    >
                      <Table.Td>{c.caminho || '(valor)'}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-word' }}>{valorAuditoria(c.antes)}</Table.Td>
                      <Table.Td style={{ wordBreak: 'break-word' }}>{valorAuditoria(c.depois)}</Table.Td>
                      <Table.Td>
                        <Badge size="sm" variant="light" color={s.cor}>
                          {s.rotulo}
                        </Badge>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          ) : (
            <Text size="sm" c="dimmed">
              Nenhum campo mudou.
            </Text>
          )}
          {temDados && (
            <Text size="xs" c="dimmed">
              "***" é um valor protegido (senha, token, chave), que nunca é gravado em claro. Sem a permissão
              de ver salário, custo ou outras lojas, esses campos não aparecem.
            </Text>
          )}

          <Title order={4}>Dados técnicos</Title>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Campo rotulo="IP">{linha.ip ?? '—'}</Campo>
            <Campo rotulo="Navegador (user agent)">{linha.userAgent ?? '—'}</Campo>
            <Campo rotulo="Evento do caixa">{linha.eventoId ?? '—'}</Campo>
            <Campo rotulo="Requisição">{linha.requisicaoId ?? '—'}</Campo>
          </SimpleGrid>
        </Stack>
      )}
    </Drawer>
  );
}
