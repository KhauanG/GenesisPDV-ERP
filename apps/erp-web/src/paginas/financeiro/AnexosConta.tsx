import {
  ANEXOS_MAXIMO_CONTA,
  formatarTamanhoArquivo,
  type AnexoConta,
  type ArquivoInfo,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { ActionIcon, Button, FileButton, Group, Stack, Table, Text, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconDownload, IconTrash, IconUpload } from '@tabler/icons-react';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao, query } from '../../api/http';
import { problemaDoArquivo, tiposELimiteArquivo } from '../../componentes/campos/UploadArquivo';
import { salvarArquivo } from '../../util/arquivos';
import { formatarDataHora } from '../../util/formato';

/** O destino do envio de cada tipo (PDF ou imagem até 10 MB, da loja da conta; F4-B7). */
const DESTINO = { pagar: 'conta_pagar_anexo', receber: 'conta_receber_anexo' } as const;

/**
 * Os anexos da conta (Fase 4, F4-B9; ERP 14.2 "Anexos"; README do ERP › decisão 142): o boleto, a nota, o
 * comprovante. Escolher o arquivo já o envia (`POST /arquivos` com o destino do tipo e a loja da conta) e põe na lista;
 * a lista inteira vai com a conta no Gravar (`anexoIds`: o que sai é desvinculado). Baixar pede o conteúdo pela API
 * autenticada. Até 20 por conta.
 */
export function AnexosConta(p: {
  tipo: TipoContaFinanceira;
  lojaId: string | null;
  anexos: AnexoConta[];
  aoMudar: (anexos: AnexoConta[]) => void;
  somenteLeitura?: boolean;
}) {
  const destino = DESTINO[p.tipo];
  const [problema, setProblema] = useState<string | null>(null);
  const envio = useMutation({
    mutationFn: (f: File) => {
      const corpo = new FormData();
      corpo.append('arquivo', f);
      return apiErp.enviar<ArquivoInfo>(
        `/arquivos${query({ destino, lojaId: p.lojaId ?? undefined })}`,
        corpo,
      );
    },
    onSuccess: (a) => {
      setProblema(null);
      p.aoMudar([
        ...p.anexos,
        {
          id: a.id,
          nomeOriginal: a.nomeOriginal,
          tipoMime: a.tipoMime,
          tamanhoBytes: a.tamanhoBytes,
          criadoEm: a.criadoEm,
        },
      ]);
    },
    onError: (e) =>
      setProblema(
        e instanceof ErroRequisicao ? e.message : 'Não foi possível enviar o arquivo. Tente de novo.',
      ),
  });
  async function escolher(f: File | null) {
    if (!f) return;
    const erro = await problemaDoArquivo(f, destino);
    setProblema(erro);
    if (!erro) envio.mutate(f);
  }
  async function baixar(a: AnexoConta) {
    try {
      const r = await apiErp.baixar(`/arquivos/${segmento(a.id)}/conteudo`);
      salvarArquivo(r.blob, a.nomeOriginal);
    } catch (e) {
      notifications.show({ color: 'red', message: (e as Error).message });
    }
  }
  const cheio = p.anexos.length >= ANEXOS_MAXIMO_CONTA;
  return (
    <Stack gap="sm">
      {!p.somenteLeitura && (
        <Group gap="sm">
          <FileButton
            onChange={(f) => void escolher(f)}
            accept="application/pdf,image/png,image/jpeg,image/webp"
          >
            {(props) => (
              <Button
                {...props}
                variant="default"
                leftSection={<IconUpload size={16} />}
                loading={envio.isPending}
                disabled={!p.lojaId || cheio}
              >
                Anexar arquivo
              </Button>
            )}
          </FileButton>
          <Text size="xs" c="dimmed">
            {!p.lojaId
              ? 'Escolha a loja da conta antes de anexar'
              : cheio
                ? `Até ${ANEXOS_MAXIMO_CONTA} anexos por conta`
                : `${tiposELimiteArquivo(destino)}. Grave a conta para guardar os anexos.`}
          </Text>
        </Group>
      )}
      {problema && (
        <Text c="red" size="sm">
          {problema}
        </Text>
      )}
      {p.anexos.length === 0 ? (
        <Text c="dimmed" size="sm">
          Nenhum anexo.
        </Text>
      ) : (
        <Table striped withTableBorder>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Arquivo</Table.Th>
              <Table.Th>Tamanho</Table.Th>
              <Table.Th>Enviado em</Table.Th>
              <Table.Th w={90} />
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {p.anexos.map((a) => (
              <Table.Tr key={a.id}>
                <Table.Td>{a.nomeOriginal}</Table.Td>
                <Table.Td>{formatarTamanhoArquivo(a.tamanhoBytes)}</Table.Td>
                <Table.Td>{formatarDataHora(a.criadoEm)}</Table.Td>
                <Table.Td>
                  <Group gap={2} wrap="nowrap">
                    <Tooltip label="Baixar" withArrow>
                      <ActionIcon
                        variant="subtle"
                        aria-label={`Baixar ${a.nomeOriginal}`}
                        onClick={() => void baixar(a)}
                      >
                        <IconDownload size={16} />
                      </ActionIcon>
                    </Tooltip>
                    {!p.somenteLeitura && (
                      <Tooltip label="Remover da conta" withArrow>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={`Remover ${a.nomeOriginal}`}
                          onClick={() => p.aoMudar(p.anexos.filter((x) => x.id !== a.id))}
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </Group>
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      )}
    </Stack>
  );
}
