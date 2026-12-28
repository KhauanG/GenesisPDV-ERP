-- A aba Complementos da venda do ERP (F3-B56; ERP 15.4.2; D247; README da API › decisão 283): depois de finalizada, a
-- venda do ERP ainda deixa mudar a data de entrega, as observações, a modalidade e o tipo do frete, os volumes e a
-- transportadora (`PUT /vendas/:id/complementos`). O `tg_vendas_imutavel` da 0012 recusaria a gravação com
-- `DOCUMENTO_IMUTAVEL` (um trigger novo sozinho não libera nada), e por isso é recriado com essas sete colunas na lista
-- livre; os estados abertos (o argumento conferido pelo teste `vendas-schema` contra `STATUS_VENDA_ABERTOS`) e as demais
-- colunas livres são os da 0012. O `valor_frete` fica de fora: entra no total e não muda depois de finalizada.
--
-- Liberar as colunas no `tg_vendas_imutavel` vale para toda venda fechada; o `fn_vendas_complementos_erp` devolve a
-- recusa onde ela continua valendo: a venda do caixa (e das integrações) finalizada continua imutável nessas colunas, e a
-- cancelada (de qualquer canal) não muda mais nada. Com a venda em estado aberto (o rascunho do ERP), tudo segue livre.
--
-- Compatibilidade: nenhuma coluna nova e nenhuma tabela nova (o `Esquema.g.cs` não muda); `vendas` não desce ao PDV
-- (`fn_versao_local`), e nenhuma gravação do caixa muda essas colunas depois de finalizada. Nenhum dado muda; o `drop` e
-- o `create` do trigger rodam na mesma transação da migração.
drop trigger tg_vendas_imutavel on vendas;
--> statement-breakpoint
create trigger tg_vendas_imutavel before update on vendas
  for each row execute function fn_protege_imutavel('status', 'rascunho,em_andamento,em_pagamento,suspensa,pedido_pendente',
    'status,status_fiscal,devolucao,custo_total,cancelada_em,cancelada_por_id,cancelamento_autorizado_por_id,motivo_cancelamento,cancelamento_origem,versao,atualizado_em,atualizado_por_id,data_entrega,observacao,observacao_nfe,frete_modalidade,frete_tipo,volumes,transportadora_id');
--> statement-breakpoint
create or replace function fn_vendas_complementos_erp() returns trigger language plpgsql as $$
begin
  -- Pelos dois estados fechados (os que o `vendas-schema` fixa e o `tg_vendas_transicao` conhece), não pela lista dos
  -- abertos: um estado aberto novo fica livre sem mexer aqui.
  if old.status not in ('finalizada', 'cancelada') then
    return new;
  end if;
  if (old.canal <> 'erp' or old.status = 'cancelada')
     and (new.data_entrega is distinct from old.data_entrega
          or new.observacao is distinct from old.observacao
          or new.observacao_nfe is distinct from old.observacao_nfe
          or new.frete_modalidade is distinct from old.frete_modalidade
          or new.frete_tipo is distinct from old.frete_tipo
          or new.volumes is distinct from old.volumes
          or new.transportadora_id is distinct from old.transportadora_id) then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = format('vendas.complementos: canal %s, status %s', old.canal, old.status);
  end if;
  return new;
end $$;
--> statement-breakpoint
create trigger tg_vendas_complementos_erp before update on vendas
  for each row execute function fn_vendas_complementos_erp();
