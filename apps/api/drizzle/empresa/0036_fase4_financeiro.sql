-- Esquema do financeiro da nuvem (Fase 4, F4-B1 e F4-B1b; MD 3.9.3 a 3.9.7; ERP 14.1, 14.4, 14.7; README da API ›
-- decisões 304 a 307): as contas a pagar e a receber, as parcelas, as baixas, os movimentos das contas correntes e as
-- cobranças recorrentes, com as chaves de idempotência da integração (plano da Fase 4 › Padrões). Só o esquema: o
-- núcleo (F4-B3), as telas e a integração com as vendas e o caixa vêm nos blocos seguintes.
--
-- Compatibilidade: nenhuma tabela nova desce ao PDV (`fn_versao_local`), e as duas colunas novas de `notas_entrada` não
-- descem; o `Esquema.g.cs` não muda e o PDV instalado não vê diferença. As FKs das colunas-gancho que as Fases 1 a 3
-- deixaram sem FK (`pagamentos_venda.conta_financeira_id`, `movimentos_caixa.movimento_conta_corrente_id`,
-- `conferencias_caixa.conta_financeira_id`, `recebimentos.conta_financeira_id`, `notas_entrada.conta_financeira_id` e
-- `parcelas_credito_pessoas.parcela_financeira_id`) entram `not valid`: valem para toda gravação nova, sem ler nem
-- travar as linhas que já existem (o `validate constraint` é da preparação da migração seguinte, F4-B21). Nenhuma é
-- gravada pelo caixa (só pela nuvem), e todas estão nulas nas linhas da Fase 3, menos a `parcela_financeira_id`, que não
-- tem linha nenhuma (o crediário entra na Fase 4). Os quatro triggers de imutabilidade recriados (`drop` e `create` na
-- transação da migração, como a 0035) só ganham colunas livres. O único dado que muda é o `financeiro.multa_pct` acima
-- de 2 %, que vira 2 (passo de dados no fim; a preparação relata as linhas na `auditoria_plataforma`).
--
-- A trava de ordenação das versões primeiro (como a 0031), antes de qualquer trava de tabela ou linha: a migração roda
-- com a API anterior no ar, e o push dos caixas pega a 7300001 antes de gravar `pagamentos_venda` e `movimentos_caixa`.
-- Sem ela aqui, a migração seguraria as travas dos `drop trigger` e das FKs novas e só pediria a 7300001 no passo da
-- multa (o `fn_versao` de `configuracoes`): a ordem contrária à do push, e um deadlock (ou o `lock_timeout`) que
-- derrubaria a migração e poria a empresa em manutenção.
select fn_trava_versao();
--> statement-breakpoint
-- A sequência do `codigo` da conta vem antes das tabelas (o default usa nextval).
create sequence if not exists seq_codigo_contas_financeiras as integer start 1 cache 1 no cycle;
--> statement-breakpoint
CREATE TABLE "baixas_financeiras" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"criado_por_id" uuid,
	"atualizado_por_id" uuid,
	"parcela_id" uuid NOT NULL,
	"data_pagamento" date NOT NULL,
	"valor_pago" numeric(15, 2) NOT NULL,
	"juros" numeric(15, 2) DEFAULT '0' NOT NULL,
	"multa" numeric(15, 2) DEFAULT '0' NOT NULL,
	"desconto" numeric(15, 2) DEFAULT '0' NOT NULL,
	"valor_abatido" numeric(15, 2) GENERATED ALWAYS AS (valor_pago - juros - multa + desconto) STORED NOT NULL,
	"conta_corrente_id" uuid,
	"forma_pagamento_id" uuid,
	"origem" varchar(20) DEFAULT 'manual' NOT NULL,
	"observacao" varchar(255),
	"movimento_conta_corrente_id" uuid,
	"estorno_de_id" uuid,
	"estornada" boolean DEFAULT false NOT NULL,
	"estornada_em" timestamp with time zone,
	"motivo_estorno" varchar(255),
	CONSTRAINT "pk_baixas_financeiras" PRIMARY KEY("id"),
	CONSTRAINT "ck_baixas_financeiras_valores" CHECK ((estorno_de_id is null and valor_pago > 0 and juros >= 0 and multa >= 0 and desconto >= 0) or (estorno_de_id is not null and valor_pago < 0 and juros <= 0 and multa <= 0 and desconto <= 0)),
	CONSTRAINT "ck_baixas_financeiras_abatido" CHECK ((estorno_de_id is null and valor_abatido >= 0) or (estorno_de_id is not null and valor_abatido <= 0)),
	CONSTRAINT "ck_baixas_financeiras_origem" CHECK (origem in ('manual','lote','venda','fechamento','crediario_caixa','compensacao','importacao')),
	CONSTRAINT "ck_baixas_financeiras_estornada" CHECK (estornada = (estornada_em is not null) and (not estornada or motivo_estorno is not null) and (estorno_de_id is null or not estornada)),
	CONSTRAINT "ck_baixas_financeiras_conta" CHECK (movimento_conta_corrente_id is null or conta_corrente_id is not null)
);
--> statement-breakpoint
CREATE TABLE "cobrancas_recorrentes" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"criado_por_id" uuid,
	"atualizado_por_id" uuid,
	"tipo" varchar(7) DEFAULT 'receber' NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"descricao_modelo" varchar(150) NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"dia_vencimento" smallint NOT NULL,
	"primeiro_mes" date NOT NULL,
	"termino_tipo" varchar(14) DEFAULT 'apos_n_meses' NOT NULL,
	"termino_meses" smallint,
	"termino_data" date,
	"plano_contas_id" uuid NOT NULL,
	"loja_id" uuid NOT NULL,
	"forma_pagamento_id" uuid,
	"enviar_cobranca_auto" boolean DEFAULT false NOT NULL,
	"dias_antes_envio" smallint,
	"status" varchar(10) DEFAULT 'ativa' NOT NULL,
	"ultima_competencia_gerada" date,
	CONSTRAINT "pk_cobrancas_recorrentes" PRIMARY KEY("id"),
	CONSTRAINT "ck_cobrancas_recorrentes_tipo" CHECK (tipo in ('pagar','receber')),
	CONSTRAINT "ck_cobrancas_recorrentes_valor" CHECK (valor > 0),
	CONSTRAINT "ck_cobrancas_recorrentes_dia_vencimento" CHECK (dia_vencimento between 1 and 31),
	CONSTRAINT "ck_cobrancas_recorrentes_primeiro_mes" CHECK (extract(day from primeiro_mes) = 1),
	CONSTRAINT "ck_cobrancas_recorrentes_termino" CHECK ((termino_tipo = 'apos_n_meses' and termino_meses is not null and termino_meses > 0) or (termino_tipo = 'em_data' and termino_data is not null) or termino_tipo = 'indeterminado'),
	CONSTRAINT "ck_cobrancas_recorrentes_status" CHECK (status in ('ativa','encerrada'))
);
--> statement-breakpoint
CREATE TABLE "contas_financeiras" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"criado_por_id" uuid,
	"atualizado_por_id" uuid,
	"codigo" integer DEFAULT nextval('seq_codigo_contas_financeiras') NOT NULL,
	"tipo" varchar(7) NOT NULL,
	"origem" varchar(30) DEFAULT 'manual' NOT NULL,
	"origem_id" uuid,
	"origem_item" varchar(60) DEFAULT '' NOT NULL,
	"pessoa_id" uuid,
	"descricao" varchar(150) NOT NULL,
	"documento" varchar(40),
	"loja_id" uuid NOT NULL,
	"plano_contas_id" uuid NOT NULL,
	"data_lancamento" date DEFAULT current_date NOT NULL,
	"competencia" date NOT NULL,
	"forma_pagamento_id" uuid,
	"conta_corrente_prevista_id" uuid,
	"taxa_pct" numeric(7, 4),
	"dias_recebimento" smallint,
	"valor_total" numeric(15, 2) NOT NULL,
	"cobranca_recorrente_id" uuid,
	"venda_id" uuid,
	"observacoes" text,
	CONSTRAINT "pk_contas_financeiras" PRIMARY KEY("id"),
	CONSTRAINT "ck_contas_financeiras_tipo" CHECK (tipo in ('pagar','receber')),
	CONSTRAINT "ck_contas_financeiras_origem" CHECK (origem in ('manual','recebimento','nota_entrada','venda','sessao_caixa','fechamento_caixa','baixa_interna','estorno_venda','devolucao','recebimento_crediario','recorrencia','renegociacao','importacao','credito_cliente','integracao')),
	CONSTRAINT "ck_contas_financeiras_competencia" CHECK (extract(day from competencia) = 1),
	CONSTRAINT "ck_contas_financeiras_pessoa" CHECK (pessoa_id is not null or origem in ('venda','sessao_caixa','fechamento_caixa','baixa_interna','estorno_venda','devolucao','recebimento_crediario')),
	CONSTRAINT "ck_contas_financeiras_valor" CHECK (valor_total > 0),
	CONSTRAINT "ck_contas_financeiras_snapshot" CHECK ((taxa_pct is null or taxa_pct between 0 and 100) and (dias_recebimento is null or dias_recebimento >= 0))
);
--> statement-breakpoint
CREATE TABLE "movimentos_conta_corrente" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"conta_corrente_id" uuid NOT NULL,
	"data_movimento" date NOT NULL,
	"natureza" varchar(7) NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"descricao" varchar(150) NOT NULL,
	"plano_contas_id" uuid,
	"loja_id" uuid,
	"origem" varchar(20) NOT NULL,
	"origem_id" uuid,
	"transferencia_par_id" uuid,
	"estorno_de_id" uuid,
	"usuario_id" uuid,
	"conciliado" boolean DEFAULT false NOT NULL,
	CONSTRAINT "pk_movimentos_conta_corrente" PRIMARY KEY("id"),
	CONSTRAINT "ck_movimentos_conta_corrente_natureza" CHECK (natureza in ('entrada','saida')),
	CONSTRAINT "ck_movimentos_conta_corrente_valor" CHECK (valor > 0),
	CONSTRAINT "ck_movimentos_conta_corrente_origem" CHECK (origem in ('baixa','manual','transferencia','sangria','reforco','abertura','estorno','devolucao'))
);
--> statement-breakpoint
CREATE TABLE "parcelas_financeiras" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"criado_por_id" uuid,
	"atualizado_por_id" uuid,
	"conta_id" uuid NOT NULL,
	"numero" smallint NOT NULL,
	"quantidade_parcelas" smallint NOT NULL,
	"vencimento" date NOT NULL,
	"valor" numeric(15, 2) NOT NULL,
	"acrescimo" numeric(15, 2) DEFAULT '0' NOT NULL,
	"desconto" numeric(15, 2) DEFAULT '0' NOT NULL,
	"valor_liquido" numeric(15, 2) GENERATED ALWAYS AS (valor + acrescimo - desconto) STORED NOT NULL,
	"valor_pago" numeric(15, 2) DEFAULT '0' NOT NULL,
	"forma_pagamento_id" uuid,
	"pagamento_venda_id" uuid,
	"codigo_barras_pix" text,
	"observacao" varchar(255),
	"situacao" varchar(14) DEFAULT 'em_aberto' NOT NULL,
	"data_pagamento" date,
	"cancelada_em" timestamp with time zone,
	"motivo_cancelamento" varchar(255),
	"renegociada_em_conta_id" uuid,
	CONSTRAINT "pk_parcelas_financeiras" PRIMARY KEY("id"),
	CONSTRAINT "ck_parcelas_financeiras_valores" CHECK (valor > 0 and acrescimo >= 0 and desconto >= 0 and desconto <= valor + acrescimo and valor_pago >= 0),
	CONSTRAINT "ck_parcelas_financeiras_situacao" CHECK (situacao in ('em_aberto','parcial','quitada','boleto_enviado','renegociada','cancelada')),
	CONSTRAINT "ck_parcelas_financeiras_numero" CHECK (numero between 1 and quantidade_parcelas and quantidade_parcelas <= 120),
	CONSTRAINT "ck_parcelas_financeiras_cancelada" CHECK ((situacao = 'cancelada') = (cancelada_em is not null) and (situacao <> 'cancelada' or motivo_cancelamento is not null)),
	CONSTRAINT "ck_parcelas_financeiras_renegociada" CHECK ((situacao = 'renegociada') = (renegociada_em_conta_id is not null))
);
--> statement-breakpoint
ALTER TABLE "notas_entrada" ADD COLUMN "financeiro_forma_pagamento_id" uuid;--> statement-breakpoint
ALTER TABLE "notas_entrada" ADD COLUMN "financeiro_parcelas" jsonb;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_parcela_id" FOREIGN KEY ("parcela_id") REFERENCES "public"."parcelas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_conta_corrente_id" FOREIGN KEY ("conta_corrente_id") REFERENCES "public"."contas_correntes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_forma_pagamento_id" FOREIGN KEY ("forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_movimento_conta_corrente_id" FOREIGN KEY ("movimento_conta_corrente_id") REFERENCES "public"."movimentos_conta_corrente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_estorno_de_id" FOREIGN KEY ("estorno_de_id") REFERENCES "public"."baixas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas_recorrentes" ADD CONSTRAINT "fk_cobrancas_recorrentes_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas_recorrentes" ADD CONSTRAINT "fk_cobrancas_recorrentes_plano_contas_id" FOREIGN KEY ("plano_contas_id") REFERENCES "public"."planos_contas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas_recorrentes" ADD CONSTRAINT "fk_cobrancas_recorrentes_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cobrancas_recorrentes" ADD CONSTRAINT "fk_cobrancas_recorrentes_forma_pagamento_id" FOREIGN KEY ("forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_plano_contas_id" FOREIGN KEY ("plano_contas_id") REFERENCES "public"."planos_contas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_forma_pagamento_id" FOREIGN KEY ("forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_conta_corrente_prevista_id" FOREIGN KEY ("conta_corrente_prevista_id") REFERENCES "public"."contas_correntes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_cobranca_recorrente_id" FOREIGN KEY ("cobranca_recorrente_id") REFERENCES "public"."cobrancas_recorrentes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contas_financeiras" ADD CONSTRAINT "fk_contas_financeiras_venda_id" FOREIGN KEY ("venda_id") REFERENCES "public"."vendas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_conta_corrente_id" FOREIGN KEY ("conta_corrente_id") REFERENCES "public"."contas_correntes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_plano_contas_id" FOREIGN KEY ("plano_contas_id") REFERENCES "public"."planos_contas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_transferencia_par_id" FOREIGN KEY ("transferencia_par_id") REFERENCES "public"."movimentos_conta_corrente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_estorno_de_id" FOREIGN KEY ("estorno_de_id") REFERENCES "public"."movimentos_conta_corrente"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_conta_corrente" ADD CONSTRAINT "fk_movimentos_conta_corrente_usuario_id" FOREIGN KEY ("usuario_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parcelas_financeiras" ADD CONSTRAINT "fk_parcelas_financeiras_conta_id" FOREIGN KEY ("conta_id") REFERENCES "public"."contas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parcelas_financeiras" ADD CONSTRAINT "fk_parcelas_financeiras_forma_pagamento_id" FOREIGN KEY ("forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parcelas_financeiras" ADD CONSTRAINT "fk_parcelas_financeiras_pagamento_venda_id" FOREIGN KEY ("pagamento_venda_id") REFERENCES "public"."pagamentos_venda"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parcelas_financeiras" ADD CONSTRAINT "fk_parcelas_financeiras_renegociada_em_conta_id" FOREIGN KEY ("renegociada_em_conta_id") REFERENCES "public"."contas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_baixas_financeiras_parcela_id" ON "baixas_financeiras" USING btree ("parcela_id");--> statement-breakpoint
CREATE INDEX "ix_baixas_financeiras_data_pagamento" ON "baixas_financeiras" USING btree ("data_pagamento");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_baixas_financeiras_estorno" ON "baixas_financeiras" USING btree ("estorno_de_id") WHERE estorno_de_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_baixas_financeiras_movimento" ON "baixas_financeiras" USING btree ("movimento_conta_corrente_id") WHERE movimento_conta_corrente_id is not null;--> statement-breakpoint
CREATE INDEX "ix_baixas_financeiras_conta_corrente_id" ON "baixas_financeiras" USING btree ("conta_corrente_id");--> statement-breakpoint
CREATE INDEX "ix_baixas_financeiras_forma_pagamento_id" ON "baixas_financeiras" USING btree ("forma_pagamento_id");--> statement-breakpoint
CREATE INDEX "ix_cobrancas_recorrentes_status" ON "cobrancas_recorrentes" USING btree ("status");--> statement-breakpoint
CREATE INDEX "ix_cobrancas_recorrentes_pessoa_id" ON "cobrancas_recorrentes" USING btree ("pessoa_id");--> statement-breakpoint
CREATE INDEX "ix_cobrancas_recorrentes_plano_contas_id" ON "cobrancas_recorrentes" USING btree ("plano_contas_id");--> statement-breakpoint
CREATE INDEX "ix_cobrancas_recorrentes_loja_id" ON "cobrancas_recorrentes" USING btree ("loja_id");--> statement-breakpoint
CREATE INDEX "ix_cobrancas_recorrentes_forma_pagamento_id" ON "cobrancas_recorrentes" USING btree ("forma_pagamento_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_contas_financeiras_codigo" ON "contas_financeiras" USING btree ("codigo");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_contas_financeiras_origem" ON "contas_financeiras" USING btree ("origem","origem_id","origem_item") WHERE excluido_em is null;--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_tipo_loja" ON "contas_financeiras" USING btree ("tipo","loja_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_pessoa_id" ON "contas_financeiras" USING btree ("pessoa_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_venda_id" ON "contas_financeiras" USING btree ("venda_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_loja_id" ON "contas_financeiras" USING btree ("loja_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_plano_contas_id" ON "contas_financeiras" USING btree ("plano_contas_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_forma_pagamento_id" ON "contas_financeiras" USING btree ("forma_pagamento_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_conta_corrente_prevista_id" ON "contas_financeiras" USING btree ("conta_corrente_prevista_id");--> statement-breakpoint
CREATE INDEX "ix_contas_financeiras_cobranca_recorrente_id" ON "contas_financeiras" USING btree ("cobranca_recorrente_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_conta_corrente_conta_data" ON "movimentos_conta_corrente" USING btree ("conta_corrente_id","data_movimento");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_movimentos_conta_corrente_origem" ON "movimentos_conta_corrente" USING btree ("origem","origem_id","natureza") WHERE origem_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_movimentos_conta_corrente_par" ON "movimentos_conta_corrente" USING btree ("transferencia_par_id") WHERE transferencia_par_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_movimentos_conta_corrente_estorno" ON "movimentos_conta_corrente" USING btree ("estorno_de_id") WHERE estorno_de_id is not null;--> statement-breakpoint
CREATE INDEX "ix_movimentos_conta_corrente_plano_contas_id" ON "movimentos_conta_corrente" USING btree ("plano_contas_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_conta_corrente_loja_id" ON "movimentos_conta_corrente" USING btree ("loja_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_conta_corrente_usuario_id" ON "movimentos_conta_corrente" USING btree ("usuario_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_parcelas_financeiras_conta_numero" ON "parcelas_financeiras" USING btree ("conta_id","numero");--> statement-breakpoint
CREATE INDEX "ix_parcelas_financeiras_vencimento_situacao" ON "parcelas_financeiras" USING btree ("vencimento","situacao");--> statement-breakpoint
CREATE INDEX "ix_parcelas_financeiras_forma_pagamento_id" ON "parcelas_financeiras" USING btree ("forma_pagamento_id");--> statement-breakpoint
CREATE INDEX "ix_parcelas_financeiras_data_pagamento" ON "parcelas_financeiras" USING btree ("data_pagamento");--> statement-breakpoint
CREATE INDEX "ix_parcelas_financeiras_pagamento_venda_id" ON "parcelas_financeiras" USING btree ("pagamento_venda_id");--> statement-breakpoint
CREATE INDEX "ix_parcelas_financeiras_renegociada_em_conta_id" ON "parcelas_financeiras" USING btree ("renegociada_em_conta_id");--> statement-breakpoint
ALTER TABLE "notas_entrada" ADD CONSTRAINT "fk_notas_entrada_financeiro_forma_pagamento_id" FOREIGN KEY ("financeiro_forma_pagamento_id") REFERENCES "public"."formas_pagamento"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_notas_entrada_financeiro_forma_pagamento_id" ON "notas_entrada" USING btree ("financeiro_forma_pagamento_id");--> statement-breakpoint
-- Versão (MD 1.5): nada do financeiro desce ao caixa nem sobe por evento. As colunas geradas ficam fora da comparação
-- (o BEFORE UPDATE ainda não as calculou), como a `diferenca` dos fechamentos (0012).
create trigger tg_movimentos_conta_corrente_versao before insert or update on movimentos_conta_corrente
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_cobrancas_recorrentes_versao before insert or update on cobrancas_recorrentes
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_contas_financeiras_versao before insert or update on contas_financeiras
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_parcelas_financeiras_versao before insert or update on parcelas_financeiras
  for each row execute function fn_versao_local('valor_liquido');
--> statement-breakpoint
create trigger tg_baixas_financeiras_versao before insert or update on baixas_financeiras
  for each row execute function fn_versao_local('valor_abatido');
--> statement-breakpoint
-- Autoria (MD 1.3 AU): FK e índice de `criado_por_id` e `atualizado_por_id`. O movimento tem só o `usuario_id`.
alter table cobrancas_recorrentes add constraint fk_cobrancas_recorrentes_criado_por_id foreign key (criado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_cobrancas_recorrentes_criado_por_id on cobrancas_recorrentes (criado_por_id);
--> statement-breakpoint
alter table cobrancas_recorrentes add constraint fk_cobrancas_recorrentes_atualizado_por_id foreign key (atualizado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_cobrancas_recorrentes_atualizado_por_id on cobrancas_recorrentes (atualizado_por_id);
--> statement-breakpoint
alter table contas_financeiras add constraint fk_contas_financeiras_criado_por_id foreign key (criado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_contas_financeiras_criado_por_id on contas_financeiras (criado_por_id);
--> statement-breakpoint
alter table contas_financeiras add constraint fk_contas_financeiras_atualizado_por_id foreign key (atualizado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_contas_financeiras_atualizado_por_id on contas_financeiras (atualizado_por_id);
--> statement-breakpoint
alter table parcelas_financeiras add constraint fk_parcelas_financeiras_criado_por_id foreign key (criado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_parcelas_financeiras_criado_por_id on parcelas_financeiras (criado_por_id);
--> statement-breakpoint
alter table parcelas_financeiras add constraint fk_parcelas_financeiras_atualizado_por_id foreign key (atualizado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_parcelas_financeiras_atualizado_por_id on parcelas_financeiras (atualizado_por_id);
--> statement-breakpoint
alter table baixas_financeiras add constraint fk_baixas_financeiras_criado_por_id foreign key (criado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_baixas_financeiras_criado_por_id on baixas_financeiras (criado_por_id);
--> statement-breakpoint
alter table baixas_financeiras add constraint fk_baixas_financeiras_atualizado_por_id foreign key (atualizado_por_id) references usuarios (id);
--> statement-breakpoint
create index ix_baixas_financeiras_atualizado_por_id on baixas_financeiras (atualizado_por_id);
--> statement-breakpoint
-- MD 3.9.3: o movimento é o registro do dinheiro que entrou ou saiu; corrigir é estornar (um movimento novo com
-- `estorno_de_id`). Só a conciliação (Fase 8) muda depois de gravado.
create trigger tg_movimentos_conta_corrente_imutavel before update on movimentos_conta_corrente
  for each row execute function fn_protege_imutavel('', '', 'conciliado,versao,atualizado_em');
--> statement-breakpoint
-- MD 3.9.6: a baixa é imutável; o estorno grava uma baixa nova (negativa) e marca a original nas três colunas do
-- estorno (e na autoria). A coluna gerada fica livre porque o BEFORE UPDATE ainda não a calculou.
create trigger tg_baixas_financeiras_imutavel before update on baixas_financeiras
  for each row execute function fn_protege_imutavel('', '',
    'estornada,estornada_em,motivo_estorno,valor_abatido,versao,atualizado_em,atualizado_por_id');
--> statement-breakpoint
-- O estorno é de mão única: a baixa estornada não volta a valer (a parcela e o movimento já foram desfeitos), e as
-- colunas do estorno não mudam depois de gravadas.
create or replace function fn_baixas_financeiras_estorno() returns trigger language plpgsql as $$
begin
  if old.estornada and (new.estornada is distinct from old.estornada
                        or new.estornada_em is distinct from old.estornada_em
                        or new.motivo_estorno is distinct from old.motivo_estorno) then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = 'baixas_financeiras: o estorno não se desfaz';
  end if;
  return new;
end $$;
--> statement-breakpoint
create trigger tg_baixas_financeiras_estorno before update on baixas_financeiras
  for each row execute function fn_baixas_financeiras_estorno();
--> statement-breakpoint
-- MD 3.9.5 e ERP 14.1: a parcela nunca troca de conta, e o vencimento, o acréscimo, o desconto, o código de barras, a
-- observação e o valor só mudam com a parcela em aberto e sem baixa válida; o valor, só nas contas lançadas pela mão
-- (`ORIGENS_CONTA_VALOR_EDITAVEL`: a manual, a recorrência, com o "Alterar valor a partir de <mês>" do F4-B10, e a
-- renegociação). O das outras é o do documento ou da integração que as gerou (recebimento, NF-e, venda, caixa,
-- importação, crédito do cliente, integrações): muda-se o documento ou estorna-se. A situação, o valor pago, a data de
-- pagamento, o cancelamento e a renegociação são do núcleo (F4-B3) e ficam livres aqui.
create or replace function fn_parcelas_financeiras_edicao() returns trigger language plpgsql as $$
begin
  if new.conta_id is distinct from old.conta_id then
    raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
      detail = 'parcelas_financeiras.conta_id';
  end if;
  if new.vencimento is distinct from old.vencimento
     or new.acrescimo is distinct from old.acrescimo
     or new.desconto is distinct from old.desconto
     or new.codigo_barras_pix is distinct from old.codigo_barras_pix
     or new.observacao is distinct from old.observacao
     or new.valor is distinct from old.valor then
    if old.situacao <> 'em_aberto'
       or exists (select 1 from baixas_financeiras b
                   where b.parcela_id = old.id and b.estorno_de_id is null and not b.estornada) then
      raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
        detail = format('parcelas_financeiras: situação %s ou com baixa', old.situacao);
    end if;
    if new.valor is distinct from old.valor
       and not exists (select 1 from contas_financeiras c
                        where c.id = old.conta_id and c.origem in ('manual', 'recorrencia', 'renegociacao')) then
      raise exception using errcode = 'P0001', message = 'DOCUMENTO_IMUTAVEL',
        detail = 'parcelas_financeiras.valor: só na conta manual, de recorrência ou de renegociação';
    end if;
  end if;
  return new;
end $$;
--> statement-breakpoint
create trigger tg_parcelas_financeiras_edicao before update on parcelas_financeiras
  for each row execute function fn_parcelas_financeiras_edicao();
--> statement-breakpoint
-- Exclusão física proibida (a função da 0028) no movimento e na baixa: são o registro do dinheiro. A conta, a parcela
-- e a recorrência são excluídas logicamente (`excluido_em`) pelo núcleo, e o papel da aplicação não tem DELETE.
create trigger tg_movimentos_conta_corrente_sem_delete before delete on movimentos_conta_corrente
  for each row execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_movimentos_conta_corrente_sem_truncate before truncate on movimentos_conta_corrente
  for each statement execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_baixas_financeiras_sem_delete before delete on baixas_financeiras
  for each row execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_baixas_financeiras_sem_truncate before truncate on baixas_financeiras
  for each statement execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
-- Liberação dos ganchos (F4-B1b): os triggers de imutabilidade das Fases 2 e 3 recusariam a nuvem gravar o vínculo com
-- o financeiro no documento já fechado. Recriados com as mesmas colunas e estados de antes, mais as colunas-gancho:
-- o movimento de caixa ganha o movimento da conta corrente (a sangria, o reforço e a abertura, F4-B16), e o recebimento
-- e a nota, o "Gerar financeiro" e a conta gerada (F4-B13 e F4-B14). Os `tg_*_estornado_final` (0024) ficam como
-- estão: o documento estornado continua sem mudar nada.
drop trigger tg_movimentos_caixa_imutavel on movimentos_caixa;
--> statement-breakpoint
create trigger tg_movimentos_caixa_imutavel before update on movimentos_caixa
  for each row execute function fn_protege_imutavel('', '',
    'cancelado,cancelado_em,cancelado_por_id,autorizado_cancelamento_por_id,motivo_cancelamento,versao,atualizado_em,movimento_conta_corrente_id');
--> statement-breakpoint
drop trigger tg_recebimentos_imutavel on recebimentos;
--> statement-breakpoint
create trigger tg_recebimentos_imutavel before update on recebimentos
  for each row execute function fn_protege_imutavel('status', 'rascunho',
    'status,estornado_em,estornado_por_id,motivo_estorno,versao,atualizado_em,atualizado_por_id,gerar_financeiro,financeiro_plano_contas_id,financeiro_forma_pagamento_id,financeiro_parcelas,conta_financeira_id');
--> statement-breakpoint
drop trigger tg_notas_entrada_imutavel on notas_entrada;
--> statement-breakpoint
create trigger tg_notas_entrada_imutavel before update on notas_entrada
  for each row execute function fn_protege_imutavel('status', 'pendente,pronta,ignorada',
    'status,estornada_em,estornada_por_id,motivo_estorno,versao,atualizado_em,atualizado_por_id,gerar_financeiro,financeiro_plano_contas_id,financeiro_forma_pagamento_id,financeiro_parcelas,conta_financeira_id');
--> statement-breakpoint
-- O que veio do XML continua sem mudar; as duas colunas novas do financeiro entram na lista livre (já tinha as outras).
drop trigger tg_notas_entrada_xml_imutavel on notas_entrada;
--> statement-breakpoint
create trigger tg_notas_entrada_xml_imutavel before update on notas_entrada
  for each row execute function fn_protege_imutavel('', '',
    'loja_id,estoque_id,tipo_estoque_id,fornecedor_id,status,motivo_ignorada,data_movimentacao,movimentada_por_id,estornada_em,estornada_por_id,motivo_estorno,gerar_financeiro,financeiro_plano_contas_id,financeiro_forma_pagamento_id,financeiro_parcelas,conta_financeira_id,excluido_em,versao,atualizado_em,atualizado_por_id');
--> statement-breakpoint
-- FKs das colunas-gancho (plano da Fase 4 › Padrões), `not valid`: conferem toda gravação nova sem ler as linhas que já
-- existem (o `validate constraint`, que lê a tabela sem bloquear a escrita, é da preparação da migração seguinte,
-- F4-B21). Sem índice na coluna: a busca é sempre pelo lado do financeiro (o documento guarda o `origem_id`), e um
-- índice novo em `pagamentos_venda` e `movimentos_caixa` seria criado em tabela grande dentro da transação.
alter table pagamentos_venda add constraint fk_pagamentos_venda_conta_financeira_id foreign key (conta_financeira_id) references contas_financeiras (id) not valid;
--> statement-breakpoint
alter table movimentos_caixa add constraint fk_movimentos_caixa_movimento_conta_corrente_id foreign key (movimento_conta_corrente_id) references movimentos_conta_corrente (id) not valid;
--> statement-breakpoint
alter table conferencias_caixa add constraint fk_conferencias_caixa_conta_financeira_id foreign key (conta_financeira_id) references contas_financeiras (id) not valid;
--> statement-breakpoint
alter table recebimentos add constraint fk_recebimentos_conta_financeira_id foreign key (conta_financeira_id) references contas_financeiras (id) not valid;
--> statement-breakpoint
alter table notas_entrada add constraint fk_notas_entrada_conta_financeira_id foreign key (conta_financeira_id) references contas_financeiras (id) not valid;
--> statement-breakpoint
alter table parcelas_credito_pessoas add constraint fk_parcelas_credito_pessoas_parcela_financeira_id foreign key (parcela_financeira_id) references parcelas_financeiras (id) not valid;
--> statement-breakpoint
-- Passo de dados (F4-B1b; ERP 14.4): a multa por atraso passa a ter o teto de 2 % (CDC, art. 52, § 1º). O valor gravado
-- acima disso (na empresa ou numa loja) vira 2; o regex da chave muda no F4-B6. A preparação desta migração relata
-- antes as linhas que mudam (`auditoria_plataforma`). Um valor que não é número (não deveria existir: a API valida
-- pelo regex) fica como está; o número gravado sem aspas também é corrigido (vira o texto "2", o formato da API).
update configuracoes set valor = '"2"'::jsonb
  where chave = 'financeiro.multa_pct'
    and jsonb_typeof(valor) in ('string', 'number')
    and (valor #>> '{}') ~ '^[0-9]+(\.[0-9]+)?$'
    and (valor #>> '{}')::numeric > 2;
