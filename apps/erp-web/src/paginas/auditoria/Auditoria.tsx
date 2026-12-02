import {
  ACOES_AUDITORIA,
  FUSO_AUDITORIA,
  hojeNoFuso,
  ORIGENS_AUDITORIA,
  PERIODO_MAXIMO_DIAS_AUDITORIA,
  RELATORIO_AUDITORIA,
  ROTULOS_ENTIDADE_AUDITORIA,
  rotuloAcaoAuditoria,
  rotuloEntidadeAuditoria,
  rotuloOrigemAuditoria,
  type LinhaAuditoria,
  type RespostaAuditoria,
} from '@genesis/shared';
import { Anchor, Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { SeletorUsuario } from '../../componentes/seletores/SeletorUsuario';
import { formatarDataHora } from '../../util/formato';
import { useOpcoesLojas } from '../vendas/comum';
import { rotaDoRegistro } from './entidades';

export { ROTA_AUDITORIA } from './entidades';
import { GavetaAuditoria } from './GavetaAuditoria';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Os filtros da tela → os da API: o campo Registro aceita o id (UUID) ou o código (o código interno do produto, da
 * pessoa e do usuário, ou o número da venda `L01-C02-000123`); o código vai como `registro_codigo`, que a API troca
 * pelo id (com a entidade escolhida).
 */
export function filtrosParaApi(p: Record<string, string>): Record<string, string> {
  const { registro_id: registro, ...resto } = p;
  if (!registro) return resto;
  return UUID.test(registro) ? { ...resto, registro_id: registro } : { ...resto, registro_codigo: registro };
}

/** Com o registro **e** a entidade, o período não vale: o histórico inteiro do registro (como o do formulário). */
const comRegistro = (v: Record<string, string>) => !!v.registro_id && !!v.entidade;

export const NOTA_AUDITORIA =
  'Quem fez o quê, quando e onde, da mais recente para a mais antiga. Você vê as linhas das suas lojas e as dos ' +
  'cadastros da empresa (sem loja); as de usuário, login e sessão só dos usuários que você pode ver, e o antes e o ' +
  'depois sem o salário, o custo ou as outras lojas quando você não tem a permissão de vê-los. O período vai até ' +
  `${PERIODO_MAXIMO_DIAS_AUDITORIA} dias; com o Registro e a Entidade, ele não vale (o histórico inteiro do registro). ` +
  'A venda com o Registro (o id ou o número, como L01-C02-000123), em Vendas ou em Venda (caixa), traz as linhas do ' +
  'ERP e as do caixa. O Excel sai com as mesmas linhas e textos, sem o antes e o depois.';

/** As entidades conhecidas pelo rótulo (as tabelas e as que o caixa grava com nome próprio), em ordem alfabética. */
const OPCOES_ENTIDADE = Object.entries(ROTULOS_ENTIDADE_AUDITORIA)
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));

/**
 * **Auditoria** (Administração; ERP 17.3; MD 3.1.7; PR "Relatórios do dia a dia", REL-B9; README do ERP › decisão
 * 106): a trilha de quem fez o quê, sobre a casca `<Relatorio>` (o nome `auditoria` é só a chave do cache). Abre no dia
 * de hoje (no fuso de Brasília) já gerada; filtros da 17.3 (período, usuário com `usuarios.ver`, entidade, ação, origem,
 * loja, registro pelo id ou pelo código, texto da descrição), todos na URL. A **Data/hora** abre a gaveta com o antes ×
 * depois (`GavetaAuditoria`), e o **Registro** leva ao formulário quando a entidade tem um e o usuário pode abri-lo
 * (`entidades.ts`). Exportação pela API (Excel/CSV, `relatorios.exportar`), sem o antes/depois.
 */
export function Auditoria() {
  const pode = usePode();
  const verUsuarios = pode('usuarios.ver');
  const lojas = useOpcoesLojas();
  const [aberta, setAberta] = useState<LinhaAuditoria | null>(null);
  const hoje = hojeNoFuso(new Date(), FUSO_AUDITORIA);

  const config = useMemo<ConfigRelatorio<LinhaAuditoria>>(() => {
    const filtros: FiltroListagem[] = [
      { campo: 'de', rotulo: 'Data inicial', tipo: 'data', padrao: hoje, desabilitado: comRegistro },
      { campo: 'ate', rotulo: 'Data final', tipo: 'data', padrao: hoje, desabilitado: comRegistro },
    ];
    if (verUsuarios)
      filtros.push({
        campo: 'usuario_id',
        rotulo: 'Usuário',
        tipo: 'componente',
        renderizar: ({ filtro, valor, aoMudar }) => (
          <SeletorUsuario
            label={filtro.rotulo}
            placeholder="Todos"
            situacao="todos"
            value={valor || null}
            onChange={(id) => aoMudar(id ?? '')}
            comboboxProps={{ withinPortal: true }}
          />
        ),
      });
    filtros.push(
      {
        campo: 'entidade',
        rotulo: 'Entidade',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: OPCOES_ENTIDADE,
      },
      {
        campo: 'acao',
        rotulo: 'Ação',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: ACOES_AUDITORIA.map((a) => ({ value: a, label: rotuloAcaoAuditoria(a) })).sort((a, b) =>
          a.label.localeCompare(b.label, 'pt-BR'),
        ),
      },
      {
        campo: 'origem',
        rotulo: 'Origem',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: ORIGENS_AUDITORIA.map((o) => ({ value: o, label: rotuloOrigemAuditoria(o) })),
      },
      { campo: 'loja_id', rotulo: 'Loja', tipo: 'selecao', placeholder: 'Todas', opcoes: lojas },
      {
        campo: 'registro_id',
        rotulo: 'Registro (id ou código)',
        tipo: 'texto',
        placeholder: 'Com a entidade: código ou nº da venda',
      },
      { campo: 'texto', rotulo: 'Texto (na descrição)', tipo: 'texto' },
    );

    const colunas: ColunaRelatorio<LinhaAuditoria>[] = [
      {
        campo: 'ocorridoEm',
        rotulo: 'Data/hora',
        formato: (l) => (
          <Anchor component="button" type="button" size="sm" onClick={() => setAberta(l)}>
            {formatarDataHora(l.ocorridoEm)}
          </Anchor>
        ),
      },
      {
        campo: 'usuario',
        rotulo: 'Usuário',
        formato: (l) => l.usuarioNome ?? rotuloOrigemAuditoria(l.origem),
      },
      { campo: 'liberadoPor', rotulo: 'Liberado por', formato: (l) => l.autorizadoPorNome ?? '' },
      { campo: 'origem', rotulo: 'Origem', formato: (l) => rotuloOrigemAuditoria(l.origem) },
      { campo: 'localizacao', rotulo: 'Localização', formato: (l) => l.localizacao ?? '' },
      {
        campo: 'loja',
        rotulo: 'Loja',
        formato: (l) => (l.lojaNome ? `${l.lojaCodigo} - ${l.lojaNome}` : ''),
      },
      { campo: 'entidade', rotulo: 'Entidade', formato: (l) => rotuloEntidadeAuditoria(l.entidade) },
      {
        campo: 'registro',
        rotulo: 'Registro',
        formato: (l) => {
          if (!l.registroId) return '';
          const curto = `${l.registroId.slice(0, 8)}…`;
          const rota = rotaDoRegistro(l.entidade, l.registroId, pode);
          return rota ? (
            <Anchor component={Link} to={rota} size="sm" title={l.registroId}>
              {curto}
            </Anchor>
          ) : (
            <Text span size="sm" title={l.registroId}>
              {curto}
            </Text>
          );
        },
      },
      { campo: 'acao', rotulo: 'Ação', formato: (l) => rotuloAcaoAuditoria(l.acao) },
      { campo: 'descricao', rotulo: 'Descrição', formato: (l) => l.descricao ?? '' },
    ];

    const exportar = exportarPelaApi(RELATORIO_AUDITORIA);
    return {
      nome: RELATORIO_AUDITORIA,
      titulo: 'Auditoria',
      filtros,
      colunas,
      chaveLinha: (l) => l.id,
      paginacao: 'pagina',
      gerarAoAbrir: true,
      exportar: (params, formato) => exportar(filtrosParaApi(params), formato),
      nota: NOTA_AUDITORIA,
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaAuditoria>(`/auditoria${query(filtrosParaApi(p))}`, { sinal });
        return { total: r.total, linhas: r.itens };
      },
    };
  }, [hoje, verUsuarios, lojas, pode]);

  return (
    <>
      <Relatorio config={config} />
      <GavetaAuditoria linha={aberta} aoFechar={() => setAberta(null)} />
    </>
  );
}
