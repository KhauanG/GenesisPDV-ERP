-- Comodato na nuvem (F3-B39; MD 3.5.4, 3.5.6, 3.5.7; SYNC 9.26, 10.2, 10.4; D200 a D204; README da API › decisão 265):
-- o registro de cada empréstimo, baixa e estorno de casco em comodato (`movimentos_comodato`), de que o saldo do cliente
-- (`saldos_vasilhame_pessoas`) é a soma, e o motivo `comodato` da relevância (quem deve cascos continua descendo ao
-- caixa, em todas as lojas). Leve: uma tabela vazia e um CHECK trocado.
--
-- Compatibilidade: a tabela nova não está em nenhum fluxo do pull nem em `TABELAS_MOVIMENTO_PDV` (`fn_versao_local`):
-- fica fora do `Esquema.g.cs`. Lá muda só o texto do `ck_pessoas_relevancia_loja_motivo` (regenerado), que o PDV não
-- aplica: o espelho não tem CHECK do motivo da relevância, então o caixa instalado (0.13.0, 0.14.0, 0.14.1) aceita a
-- linha `comodato` que descer. Nenhum dado existente muda: nenhum comodato foi aceito antes
-- desta versão (o `venda.finalizada` com `emprestados > 0` e a `baixa_comodato` eram recusados), então não há saldo a
-- refazer nem relevância `comodato` a criar (a regra nova do `recalcularRelevancia` não precisa de migração de dados).
CREATE TABLE "movimentos_comodato" (
	"id" uuid DEFAULT fn_uuid_v7() NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"excluido_em" timestamp with time zone,
	"versao" bigint NOT NULL,
	"pessoa_id" uuid NOT NULL,
	"produto_vasilhame_id" uuid NOT NULL,
	"loja_id" uuid NOT NULL,
	"quantidade" numeric(15, 3) NOT NULL,
	"tipo" varchar(20) NOT NULL,
	"documento_tipo" varchar(20) NOT NULL,
	"documento_id" uuid NOT NULL,
	"terminal_id" uuid,
	"operador_id" uuid,
	"evento_id" uuid,
	"ocorrido_em" timestamp with time zone NOT NULL,
	"estorno_de_id" uuid,
	CONSTRAINT "pk_movimentos_comodato" PRIMARY KEY("id"),
	CONSTRAINT "ck_movimentos_comodato_tipo" CHECK (tipo in ('emprestimo','baixa','estorno_emprestimo')),
	CONSTRAINT "ck_movimentos_comodato_documento_tipo" CHECK (documento_tipo in ('venda','vasilhame')),
	CONSTRAINT "ck_movimentos_comodato_quantidade" CHECK (quantidade <> 0),
	CONSTRAINT "ck_movimentos_comodato_sinal" CHECK ((tipo = 'emprestimo') = (quantidade > 0)),
	CONSTRAINT "ck_movimentos_comodato_estorno" CHECK ((tipo = 'estorno_emprestimo') = (estorno_de_id is not null))
);
--> statement-breakpoint
ALTER TABLE "pessoas_relevancia_loja" DROP CONSTRAINT "ck_pessoas_relevancia_loja_motivo";--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_pessoa_id" FOREIGN KEY ("pessoa_id") REFERENCES "public"."pessoas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_produto_vasilhame_id" FOREIGN KEY ("produto_vasilhame_id") REFERENCES "public"."produtos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_loja_id" FOREIGN KEY ("loja_id") REFERENCES "public"."lojas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_terminal_id" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminais"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_operador_id" FOREIGN KEY ("operador_id") REFERENCES "public"."usuarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "movimentos_comodato" ADD CONSTRAINT "fk_movimentos_comodato_estorno_de_id" FOREIGN KEY ("estorno_de_id") REFERENCES "public"."movimentos_comodato"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_movimentos_comodato_documento" ON "movimentos_comodato" USING btree ("documento_tipo","documento_id","pessoa_id","produto_vasilhame_id","tipo");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_movimentos_comodato_estorno" ON "movimentos_comodato" USING btree ("estorno_de_id") WHERE estorno_de_id is not null;--> statement-breakpoint
CREATE INDEX "ix_movimentos_comodato_pessoa_casco" ON "movimentos_comodato" USING btree ("pessoa_id","produto_vasilhame_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_comodato_produto_vasilhame_id" ON "movimentos_comodato" USING btree ("produto_vasilhame_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_comodato_loja_id" ON "movimentos_comodato" USING btree ("loja_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_comodato_terminal_id" ON "movimentos_comodato" USING btree ("terminal_id");--> statement-breakpoint
CREATE INDEX "ix_movimentos_comodato_operador_id" ON "movimentos_comodato" USING btree ("operador_id");--> statement-breakpoint
ALTER TABLE "pessoas_relevancia_loja" ADD CONSTRAINT "ck_pessoas_relevancia_loja_motivo" CHECK (motivo in ('crediario','funcionario','compra','delivery','manual','comodato'));--> statement-breakpoint
-- Objetos que o drizzle-kit não gera (MD 1.5, 1.6): a tabela não sai da nuvem (fn_versao_local); o lançamento é fato
-- consumado (o estorno é outro lançamento, com `estorno_de_id`), imutável e sem exclusão física.
create trigger tg_movimentos_comodato_versao before insert or update on movimentos_comodato
  for each row execute function fn_versao_local();
--> statement-breakpoint
create trigger tg_movimentos_comodato_imutavel before update on movimentos_comodato
  for each row execute function fn_protege_imutavel('', '', 'versao,atualizado_em');
--> statement-breakpoint
create trigger tg_movimentos_comodato_sem_delete before delete on movimentos_comodato
  for each row execute function fn_exclusao_fisica_proibida();
--> statement-breakpoint
create trigger tg_movimentos_comodato_sem_truncate before truncate on movimentos_comodato
  for each statement execute function fn_exclusao_fisica_proibida();
