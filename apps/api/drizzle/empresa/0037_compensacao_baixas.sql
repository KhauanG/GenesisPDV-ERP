-- A baixa por compensação (F4-B8; ERP 14.4; F4-Q10 = D303; README da API › decisão 315): o crédito do cliente (a
-- parcela a pagar de origem `credito_cliente`) abate uma parcela a receber da mesma pessoa, sem dinheiro na conta
-- corrente. São duas baixas de origem `compensacao`, uma em cada parcela, que nascem juntas e se estornam juntas: a do
-- crédito aponta a compensada (`compensacao_de_id`), uma por baixa (`uq_baixas_financeiras_compensacao`), só na baixa
-- normal sem conta corrente (`ck_baixas_financeiras_compensacao`; o estorno de cada uma aponta a original pelo
-- `estorno_de_id`, como as outras). A coluna entra imutável sem mudar o `tg_baixas_financeiras_imutavel` da 0036 (o
-- `fn_protege_imutavel` protege toda coluna fora da lista livre).
--
-- Compatibilidade: `baixas_financeiras` não desce ao PDV (o `Esquema.g.cs` não muda) e nasceu na 0036, vazia até as
-- baixas pela tela deste bloco: a FK, o índice único e o CHECK conferem uma tabela sem linhas, na transação da
-- migração (sem preparação nem índice concorrente). O `validate constraint` das FKs das colunas-gancho da 0036 continua
-- do F4-B21, na chave da migração dele (decisão 305).
ALTER TABLE "baixas_financeiras" ADD COLUMN "compensacao_de_id" uuid;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "fk_baixas_financeiras_compensacao_de_id" FOREIGN KEY ("compensacao_de_id") REFERENCES "public"."baixas_financeiras"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_baixas_financeiras_compensacao" ON "baixas_financeiras" USING btree ("compensacao_de_id") WHERE compensacao_de_id is not null;--> statement-breakpoint
ALTER TABLE "baixas_financeiras" ADD CONSTRAINT "ck_baixas_financeiras_compensacao" CHECK (compensacao_de_id is null or (origem = 'compensacao' and estorno_de_id is null and conta_corrente_id is null));