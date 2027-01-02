-- O crédito do cliente no caixa (Fase 4, F4-B21; MD 3.5.5, 3.9.9 e 3.12.5; SYNC 9.25 e 14.1; PDV 16.13; README da API ›
-- decisão 331): a reserva de limite do caixa online (`reservas_credito`, só da nuvem), o recebimento de crediário no
-- caixa e os pagamentos dele (`recebimentos_crediario`, `pagamentos_recebimento_crediario`, do `crediario.recebido`) e,
-- no espelho `parcelas_credito_pessoas`, a base dos juros e da multa que o caixa precisa para alocar o recebimento
-- (`inicio_juros`, `juros_pagos_periodo`, `multa_paga`: a pendência do F4-B2, decisão 308; calculadas pela nuvem no
-- F4-B22). Só o esquema e os contratos: os handlers e as rotas vêm nos blocos seguintes, e nada é anunciado.
--
-- Compatibilidade: as tabelas novas não descem (`fn_versao_local`) e nenhum PDV instalado as grava; as duas do
-- recebimento entram no `Esquema.g.cs` como movimento, sem entidade no PDV até o F4-B28. As três colunas do espelho
-- descem no fluxo `pessoas` com nulo e zeros (o `add column` com default é só de catálogo, sem reescrever a tabela nem
-- dar versão nova às linhas): o PDV instalado descarta a coluna desconhecida (SYNC 17.4.2), e o PDV novo volta o cursor
-- do `pessoas` na migração EF dele (caso (c) do `RESSINCRONIZAR_POR_MIGRACAO`: nada a marcar aqui).
--
-- A trava de ordenação das versões primeiro (como a 0036), antes de qualquer trava de tabela: as FKs novas travam
-- `sessoes_caixa`, `pessoas` e as outras referenciadas, e o push dos caixas pega a 7300001 antes de gravá-las. Sem ela,
-- a migração seguraria essas travas e o push a 7300001, na ordem contrária: um deadlock (ou o `lock_timeout`) que
-- derrubaria a migração e poria a empresa em manutenção. O `validate constraint` das FKs `not valid` da 0036 fica fora
-- daqui, na preparação desta migração (`validarFksGanchosFinanceiro`, fora da transação, decisão 305).
select fn_trava_versao();
--> statement-breakpoint
CREATE TABLE "pagamentos_recebimento_crediario" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"recebimento_crediario_id" uuid NOT NULL,
	"sequencia" smallint NOT NULL,
	"forma_pagamento_id" uuid NOT NULL,
	"descricao_forma" varchar(40) NOT NULL,
	"meio_pagamento_fiscal" varchar(2) NOT NULL,
	"tipo_forma" varchar(20) NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"valor_recebido" numeric(15, 2),
	"troco" numeric(15, 2) DEFAULT '0' NOT NULL,
	"valor_taxa_servico" numeric(15, 2) DEFAULT '0' NOT NULL,
	"parcelas" smallint DEFAULT 1 NOT NULL,
	"status" varchar(10) DEFAULT 'aprovado' NOT NULL,
	"lanca_quitada" boolean NOT NULL,
	"taxa_pct" numeric(7, 4) DEFAULT '0' NOT NULL,
	"pessoa_id" uuid,
	"indicador_pagamento" smallint DEFAULT 0 NOT NULL,
	"data_pagamento" date,
	"cnpj_pagamento" varchar(14),
	"uf_pagamento" char(2),
	"tipo_integracao" smallint,
	"bandeira" varchar(2),
	"bandeira_nome" varchar(30),
	"adquirente" varchar(40),
	"cnpj_credenciadora" varchar(14),
	"nsu" varchar(20),
	"autorizacao" varchar(20),
	"cartao_mascarado" varchar(20),
	"cnpj_beneficiario" varchar(14),
	"id_terminal_pagamento" varchar(40),
	"tef_transacao_id" uuid,
	"pix_cobranca_id" uuid,
	"vale_id" uuid,
	"transferido_de_id" uuid,
	"autorizado_por_id" uuid,
	"conta_financeira_id" uuid,
	CONSTRAINT "pk_pagamentos_recebimento_crediario" PRIMARY KEY("id"),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_valor" CHECK (valor > 0 and troco >= 0 and valor_taxa_servico between 0 and valor),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_status" CHECK (status in ('pendente','aprovado','cancelado','estornado')),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_tipo_forma" CHECK (tipo_forma in ('dinheiro','pix','cartao_credito','cartao_debito')),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_troco" CHECK (troco = 0 or tipo_forma = 'dinheiro'),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_parcelas" CHECK (parcelas >= 1),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_tipo_integracao" CHECK (tipo_integracao is null or tipo_integracao in (1,2)),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_indicador" CHECK (indicador_pagamento in (0,1)),
	CONSTRAINT "ck_pagamentos_recebimento_crediario_uf_pagamento" CHECK ((cnpj_pagamento is null) = (uf_pagamento is null))
);
--> statement-breakpoint
CREATE TABLE "recebimentos_crediario" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"sessao_caixa_id" uuid NOT NULL,
	"loja_id" uuid NOT NULL,
	"caixa_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"operador_id" uuid NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"valor_total" numeric(15, 2) NOT NULL,
	"valor_juros" numeric(15, 2) DEFAULT '0' NOT NULL,
	"valor_multa" numeric(15, 2) DEFAULT '0' NOT NULL,
	"valor_desconto" numeric(15, 2) DEFAULT '0' NOT NULL,
	"parcelas" jsonb NOT NULL,
	"ocorrido_em" timestamp with time zone NOT NULL,
	"saldo_local_antes" numeric(15, 2),
	"excedente" numeric(15, 2) DEFAULT '0' NOT NULL,
	"cancelado" boolean DEFAULT false NOT NULL,
	"cancelado_em" timestamp with time zone,
	"cancelado_por_id" uuid,
	"motivo_cancelamento" varchar(255),
	"sessao_caixa_cancelamento_id" uuid,
	CONSTRAINT "pk_recebimentos_crediario" PRIMARY KEY("id"),
	CONSTRAINT "ck_recebimentos_crediario_valores" CHECK (valor_total > 0 and valor_juros >= 0 and valor_multa >= 0 and valor_desconto >= 0 and excedente >= 0),
	CONSTRAINT "ck_recebimentos_crediario_cancelado" CHECK (not cancelado or (cancelado_em is not null and motivo_cancelamento is not null)),
	CONSTRAINT "ck_recebimentos_crediario_sessao_cancelamento" CHECK (sessao_caixa_cancelamento_id is null or cancelado),
	CONSTRAINT "ck_recebimentos_crediario_aberto" CHECK (cancelado or (cancelado_em is null and cancelado_por_id is null and motivo_cancelamento is null)),
	CONSTRAINT "ck_recebimentos_crediario_parcelas" CHECK (jsonb_typeof(parcelas) = 'array')
);
--> statement-breakpoint
CREATE TABLE "reservas_credito" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"terminal_id" uuid NOT NULL,
	"loja_id" uuid NOT NULL,
	"venda_id" uuid NOT NULL,
	"pagamento_venda_id" uuid NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"status" varchar(10) DEFAULT 'ativa' NOT NULL,
	"expira_em" timestamp with time zone NOT NULL,
	"em_uso_desde" timestamp with time zone,
	"consumida_em" timestamp with time zone,
	"liberada_em" timestamp with time zone,
	"requisicao_id" uuid NOT NULL,
	CONSTRAINT "pk_reservas_credito" PRIMARY KEY("id"),
	CONSTRAINT "ck_reservas_credito_status" CHECK (status in ('ativa','consumida','liberada','expirada')),
	CONSTRAINT "ck_reservas_credito_valor" CHECK (valor > 0)
);
--> statement-breakpoint
ALTER TABLE "parcelas_credito_pessoas" ADD COLUMN "inicio_juros" date;--> statement-breakpoint
ALTER TABLE "parcelas_credito_pessoas" ADD COLUMN "juros_pagos_periodo" numeric(15, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "parcelas_credito_pessoas" ADD COLUMN "multa_paga" numeric(15, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_recebimento_crediario_id" FOREIGN KEY ("recebimento_crediario_id") REFERENCES "public"."recebimentos_crediario"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_forma_pagamento_id" FOREIGN KEY ("forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_transferido_de_id" FOREIGN KEY ("transferido_de_id") REFERENCES "public"."pagamentos_recebimento_crediario"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_autorizado_por_id" FOREIGN KEY ("autorizado_por_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pagamentos_recebimento_crediario" ADD CONSTRAINT "fk_pagamentos_recebimento_crediario_conta_financeira_id" FOREIGN KEY ("conta_financeira_id") REFERENCES "public"."contas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_sessao_caixa_id" FOREIGN KEY ("sessao_caixa_id") REFERENCES "public"."sessoes_caixa"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_caixa_id" FOREIGN KEY ("caixa_id") REFERENCES "public"."caixas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_terminal_id" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminais"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_operador_id" FOREIGN KEY ("operador_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_cancelado_por_id" FOREIGN KEY ("cancelado_por_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recebimentos_crediario" ADD CONSTRAINT "fk_recebimentos_crediario_sessao_caixa_cancelamento_id" FOREIGN KEY ("sessao_caixa_cancelamento_id") REFERENCES "public"."sessoes_caixa"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_credito" ADD CONSTRAINT "fk_reservas_credito_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_credito" ADD CONSTRAINT "fk_reservas_credito_terminal_id" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminais"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservas_credito" ADD CONSTRAINT "fk_reservas_credito_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_pagamentos_recebimento_crediario_sequencia" ON "pagamentos_recebimento_crediario" USING btree ("recebimento_crediario_id","sequencia");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_forma_pagamento_id" ON "pagamentos_recebimento_crediario" USING btree ("forma_pagamento_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_nsu" ON "pagamentos_recebimento_crediario" USING btree ("nsu");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_pessoa_id" ON "pagamentos_recebimento_crediario" USING btree ("pessoa_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_tef_transacao_id" ON "pagamentos_recebimento_crediario" USING btree ("tef_transacao_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_pix_cobranca_id" ON "pagamentos_recebimento_crediario" USING btree ("pix_cobranca_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_transferido_de_id" ON "pagamentos_recebimento_crediario" USING btree ("transferido_de_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_autorizado_por_id" ON "pagamentos_recebimento_crediario" USING btree ("autorizado_por_id");--> statement-breakpoint
CREATE INDEX "ix_pagamentos_recebimento_crediario_conta_financeira_id" ON "pagamentos_recebimento_crediario" USING btree ("conta_financeira_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_sessao_caixa_id" ON "recebimentos_crediario" USING btree ("sessao_caixa_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_pessoa_id" ON "recebimentos_crediario" USING btree ("pessoa_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_loja_ocorrido" ON "recebimentos_crediario" USING btree ("loja_id","ocorrido_em");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_caixa_id" ON "recebimentos_crediario" USING btree ("caixa_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_terminal_id" ON "recebimentos_crediario" USING btree ("terminal_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_operador_id" ON "recebimentos_crediario" USING btree ("operador_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_cancelado_por_id" ON "recebimentos_crediario" USING btree ("cancelado_por_id");--> statement-breakpoint
CREATE INDEX "ix_recebimentos_crediario_sessao_caixa_cancelamento_id" ON "recebimentos_crediario" USING btree ("sessao_caixa_cancelamento_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_reservas_credito_pagamento" ON "reservas_credito" USING btree ("pagamento_venda_id");--> statement-breakpoint
CREATE INDEX "ix_reservas_credito_pessoa_id_status" ON "reservas_credito" USING btree ("pessoa_id","status");--> statement-breakpoint
CREATE INDEX "ix_reservas_credito_terminal_id" ON "reservas_credito" USING btree ("terminal_id");--> statement-breakpoint
CREATE INDEX "ix_reservas_credito_loja_id" ON "reservas_credito" USING btree ("loja_id");--> statement-breakpoint
-- Objetos que o drizzle-kit não gera. Versão (MD 1.5): nenhuma das três desce, `fn_versao_local`.
create trigger tg_reservas_credito_versao before insert or update on reservas_credito
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_recebimentos_crediario_versao before insert or update on recebimentos_crediario
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_pagamentos_recebimento_crediario_versao before insert or update on pagamentos_recebimento_crediario
  for each row execute function fn_versao_local();
--> statement-breakpoint
-- Imutabilidade (molde do `tg_movimentos_caixa_imutavel`): o recebimento é um fato do caixa e só ganha o cancelamento
-- (do `crediario.recebimento_cancelado`) e o `excedente` (a nuvem, ao aplicar); o pagamento só muda de `status` (o
-- estorno do cancelamento) e ganha a conta a receber da credenciadora ou do PSP (`conta_financeira_id`, F4-B25).
create trigger tg_recebimentos_crediario_imutavel before update on recebimentos_crediario
  for each row execute function fn_protege_imutavel('', '',
    'cancelado,cancelado_em,cancelado_por_id,motivo_cancelamento,sessao_caixa_cancelamento_id,excedente,versao,atualizado_em');
--> statement-breakpoint
create trigger tg_pagamentos_recebimento_crediario_imutavel before update on pagamentos_recebimento_crediario
  for each row execute function fn_protege_imutavel('', '', 'status,conta_financeira_id,versao,atualizado_em');
--> statement-breakpoint
-- O cancelamento (PDV 16.13 item 10; SYNC 9.25): de mão única (o cancelado não volta, e as colunas dele não mudam
-- depois de gravadas) e só numa sessão do mesmo terminal do recebimento (o PDV cancela na sessão aberta dele; a sessão
-- pode ser outra que a do recebimento, depois de uma troca de turno). A sessão do cancelamento só entra com ele (CHECK
-- `ck_recebimentos_crediario_sessao_cancelamento`) e é obrigatória nele. O CHECK `ck_recebimentos_crediario_cancelado`
-- cobre a data e o motivo.
create or replace function fn_recebimentos_crediario_cancelamento() returns trigger language plpgsql as $$
begin
  if old.cancelado and (new.cancelado is distinct from old.cancelado
                        or new.cancelado_em is distinct from old.cancelado_em
                        or new.cancelado_por_id is distinct from old.cancelado_por_id
                        or new.motivo_cancelamento is distinct from old.motivo_cancelamento
                        or new.sessao_caixa_cancelamento_id is distinct from old.sessao_caixa_cancelamento_id) then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = 'recebimentos_crediario: o cancelamento não se desfaz';
  end if;
  if new.cancelado and not old.cancelado then
    if new.sessao_caixa_cancelamento_id is null then
      raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
        detail = 'recebimentos_crediario: o cancelamento leva a sessão em que aconteceu';
    end if;
    if not exists (select 1 from sessoes_caixa s
                    where s.id = new.sessao_caixa_cancelamento_id and s.terminal_id = old.terminal_id) then
      raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
        detail = 'recebimentos_crediario: o cancelamento é numa sessão do mesmo terminal';
    end if;
  end if;
  return new;
end $$;
--> statement-breakpoint
create trigger tg_recebimentos_crediario_cancelamento before update on recebimentos_crediario
  for each row execute function fn_recebimentos_crediario_cancelamento();
--> statement-breakpoint
-- O recebimento nasce sem cancelamento: o cancelamento sobe no evento próprio (o contrato do `crediario.recebido`
-- também recusa), e a sessão dele é conferida só na transição acima. A data, o autor e o motivo do cancelamento num
-- recebimento aberto o CHECK `ck_recebimentos_crediario_aberto` recusa, no insert e no update antes do cancelamento.
create or replace function fn_recebimentos_crediario_nasce_aberto() returns trigger language plpgsql as $$
begin
  if new.cancelado or new.sessao_caixa_cancelamento_id is not null then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = 'recebimentos_crediario: nasce sem cancelamento';
  end if;
  return new;
end $$;
--> statement-breakpoint
create trigger tg_recebimentos_crediario_nasce_aberto before insert on recebimentos_crediario
  for each row execute function fn_recebimentos_crediario_nasce_aberto();
--> statement-breakpoint
-- Exclusão física proibida (a função da 0028) no recebimento e nos pagamentos: são o registro do dinheiro do caixa.
create trigger tg_recebimentos_crediario_sem_delete before delete on recebimentos_crediario
  for each row execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_recebimentos_crediario_sem_truncate before truncate on recebimentos_crediario
  for each statement execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_pagamentos_recebimento_crediario_sem_delete before delete on pagamentos_recebimento_crediario
  for each row execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_pagamentos_recebimento_crediario_sem_truncate before truncate on pagamentos_recebimento_crediario
  for each statement execute function fn_exclusao_fisica_proibida();
