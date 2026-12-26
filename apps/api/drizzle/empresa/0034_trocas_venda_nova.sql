-- A venda nova da troca imediata (F3-B43; SYNC 9.16; MD 3.13.1; README da API › decisão 269): a `trocas.venda_nova_id`
-- é a primeira venda v3 **não cancelada** que paga com o vale da troca. A 0029 a deixava ser preenchida uma vez só (de
-- nulo para a venda), e o resultado dependia da ordem de chegada: no "Cancelar e refazer" (PDV 18.3, decisão 268), a
-- venda ligada era cancelada e a refeita, que paga com o mesmo vale, não entrava mais no lugar dela. Agora a coluna
-- troca de venda só quando a ligada está cancelada (quem troca é o `vincularTrocasImediatas`, `sync/handlers/vales.ts`);
-- de uma venda não cancelada para outra, e de volta a nulo, continua `DOCUMENTO_IMUTAVEL`. O resto da função é o da 0029.
--
-- Compatibilidade: nenhuma coluna nova e nenhuma tabela nova (o `Esquema.g.cs` não muda); o PDV instalado não grava
-- troca (o `troca.registrada` fica fora de `versoes_schema` até o F3-B53). Nenhum dado muda; o `create or replace` só
-- troca o corpo da função, sem travar tabela.
create or replace function fn_trocas_transicao() returns trigger language plpgsql as $$
begin
  if old.venda_nova_id is not null and new.venda_nova_id is distinct from old.venda_nova_id
     and (new.venda_nova_id is null
          or not exists (select 1 from vendas v where v.id = old.venda_nova_id and v.status = 'cancelada')) then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = 'trocas.venda_nova_id já preenchida';
  end if;
  if old.status = 'registrada' and new.status = 'cancelada' then
    return new;
  end if;
  if new.status is distinct from old.status
     or new.cancelada_em is distinct from old.cancelada_em
     or new.motivo_cancelamento is distinct from old.motivo_cancelamento then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = format('trocas.status: %s → %s', old.status, new.status);
  end if;
  return new;
end $$;
