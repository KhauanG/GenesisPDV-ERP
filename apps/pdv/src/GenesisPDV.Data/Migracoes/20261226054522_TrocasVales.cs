using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B46 (README › decisão 132; MD 4.3, 4.4.12, 4.4.16): só local, sem volta de cursor. Cria as tabelas de
    /// movimento <c>trocas</c>, <c>itens_troca</c> e <c>movimentos_vale</c> (as colunas e os CHECKs da migração 0029 da
    /// nuvem; o <c>movimentos_vale.evento_id</c> liga o movimento ao evento do outbox que o leva) e as locais
    /// <c>alteracoes_adiadas</c> (a linha de <c>vales</c> do pull guardada enquanto o vale tem evento local pendente) e
    /// <c>vales_tentativas</c> (os erros dos 4 dígitos de conferência; o bloqueio de 15 minutos resiste à reabertura).
    /// Nenhum dado existente muda: as tabelas nascem vazias, a venda pendente na fila de um banco 0.13/0.14 continua
    /// como está (sem pagamento em vale) e o espelho de <c>vales</c> não é tocado.
    /// </summary>
    public partial class TrocasVales : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "alteracoes_adiadas",
                columns: table => new
                {
                    tabela = table.Column<string>(type: "TEXT", nullable: false),
                    registro_id = table.Column<string>(type: "TEXT", nullable: false),
                    versao = table.Column<long>(type: "INTEGER", nullable: false),
                    linha = table.Column<string>(type: "TEXT", nullable: false),
                    criado_em = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_alteracoes_adiadas", x => new { x.tabela, x.registro_id });
                    table.CheckConstraint("ck_alteracoes_adiadas_linha", "json_valid(linha)");
                });

            migrationBuilder.CreateTable(
                name: "movimentos_vale",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    vale_id = table.Column<string>(type: "TEXT", nullable: false),
                    tipo = table.Column<string>(type: "TEXT", maxLength: 20, nullable: false),
                    valor = table.Column<long>(type: "INTEGER", nullable: false),
                    venda_id = table.Column<string>(type: "TEXT", nullable: true),
                    pagamento_venda_id = table.Column<string>(type: "TEXT", nullable: true),
                    troca_id = table.Column<string>(type: "TEXT", nullable: true),
                    terminal_id = table.Column<string>(type: "TEXT", nullable: true),
                    usuario_id = table.Column<string>(type: "TEXT", nullable: true),
                    ocorrido_em = table.Column<string>(type: "TEXT", nullable: false),
                    evento_id = table.Column<string>(type: "TEXT", nullable: true),
                    criado_em = table.Column<string>(type: "TEXT", nullable: false),
                    atualizado_em = table.Column<string>(type: "TEXT", nullable: false),
                    excluido_em = table.Column<string>(type: "TEXT", nullable: true),
                    versao = table.Column<long>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_movimentos_vale", x => x.id);
                    table.CheckConstraint("ck_movimentos_vale_id_uuid", "length(id) = 36");
                    table.CheckConstraint("ck_movimentos_vale_sinal", "(tipo not in ('emissao','estorno_utilizacao') or valor > 0) and (tipo <> 'utilizacao' or valor < 0)");
                    table.CheckConstraint("ck_movimentos_vale_tipo", "tipo in ('emissao','utilizacao','estorno_utilizacao','cancelamento','expiracao','ajuste')");
                    table.CheckConstraint("ck_movimentos_vale_valor", "valor <> 0");
                });

            migrationBuilder.CreateTable(
                name: "trocas",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    codigo = table.Column<int>(type: "INTEGER", nullable: true),
                    origem = table.Column<string>(type: "TEXT", maxLength: 4, nullable: false),
                    loja_id = table.Column<string>(type: "TEXT", nullable: false),
                    caixa_id = table.Column<string>(type: "TEXT", nullable: false),
                    terminal_id = table.Column<string>(type: "TEXT", nullable: true),
                    sessao_caixa_id = table.Column<string>(type: "TEXT", nullable: true),
                    numero_caixa = table.Column<short>(type: "INTEGER", nullable: false),
                    venda_origem_id = table.Column<string>(type: "TEXT", nullable: true),
                    sem_venda_origem = table.Column<bool>(type: "INTEGER", nullable: false),
                    cliente_id = table.Column<string>(type: "TEXT", nullable: true),
                    operador_id = table.Column<string>(type: "TEXT", nullable: false),
                    autorizado_por_id = table.Column<string>(type: "TEXT", nullable: true),
                    motivo = table.Column<string>(type: "TEXT", maxLength: 255, nullable: false),
                    resolucao = table.Column<string>(type: "TEXT", maxLength: 14, nullable: false),
                    valor_total = table.Column<long>(type: "INTEGER", nullable: false),
                    vale_id = table.Column<string>(type: "TEXT", nullable: true),
                    venda_nova_id = table.Column<string>(type: "TEXT", nullable: true),
                    movimento_caixa_id = table.Column<string>(type: "TEXT", nullable: true),
                    documento_fiscal_id = table.Column<string>(type: "TEXT", nullable: true),
                    ocorrida_em = table.Column<string>(type: "TEXT", nullable: false),
                    status = table.Column<string>(type: "TEXT", maxLength: 10, nullable: false),
                    cancelada_em = table.Column<string>(type: "TEXT", nullable: true),
                    motivo_cancelamento = table.Column<string>(type: "TEXT", maxLength: 255, nullable: true),
                    criado_em = table.Column<string>(type: "TEXT", nullable: false),
                    atualizado_em = table.Column<string>(type: "TEXT", nullable: false),
                    excluido_em = table.Column<string>(type: "TEXT", nullable: true),
                    versao = table.Column<long>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_trocas", x => x.id);
                    table.CheckConstraint("ck_trocas_cancelada", "status <> 'cancelada' or cancelada_em is not null");
                    table.CheckConstraint("ck_trocas_erp", "origem = 'pdv' or (venda_origem_id is not null and resolucao <> 'troca_imediata')");
                    table.CheckConstraint("ck_trocas_id_uuid", "length(id) = 36");
                    table.CheckConstraint("ck_trocas_origem", "origem in ('pdv','erp')");
                    table.CheckConstraint("ck_trocas_pdv", "origem = 'erp' or (terminal_id is not null and sessao_caixa_id is not null)");
                    table.CheckConstraint("ck_trocas_resolucao", "resolucao in ('troca_imediata','vale_troca','dinheiro')");
                    table.CheckConstraint("ck_trocas_sem_venda_origem", "sem_venda_origem in (0,1)");
                    table.CheckConstraint("ck_trocas_status", "status in ('registrada','cancelada')");
                    table.CheckConstraint("ck_trocas_valor", "valor_total >= 0");
                    table.CheckConstraint("ck_trocas_venda_origem", "venda_origem_id is not null or sem_venda_origem");
                });

            migrationBuilder.CreateTable(
                name: "vales_tentativas",
                columns: table => new
                {
                    vale_id = table.Column<string>(type: "TEXT", nullable: false),
                    erros = table.Column<int>(type: "INTEGER", nullable: false),
                    bloqueado_ate = table.Column<string>(type: "TEXT", nullable: true),
                    atualizado_em = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_vales_tentativas", x => x.vale_id);
                    table.CheckConstraint("ck_vales_tentativas_erros", "erros >= 0");
                });

            migrationBuilder.CreateTable(
                name: "itens_troca",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    troca_id = table.Column<string>(type: "TEXT", nullable: false),
                    sequencia = table.Column<int>(type: "INTEGER", nullable: false),
                    item_venda_origem_id = table.Column<string>(type: "TEXT", nullable: true),
                    produto_id = table.Column<string>(type: "TEXT", nullable: false),
                    variacao_id = table.Column<string>(type: "TEXT", nullable: true),
                    lote_id = table.Column<string>(type: "TEXT", nullable: true),
                    quantidade = table.Column<long>(type: "INTEGER", nullable: false),
                    valor_unitario = table.Column<long>(type: "INTEGER", nullable: false),
                    valor_total = table.Column<long>(type: "INTEGER", nullable: false),
                    destino = table.Column<string>(type: "TEXT", maxLength: 8, nullable: false),
                    motivo = table.Column<string>(type: "TEXT", maxLength: 255, nullable: true),
                    criado_em = table.Column<string>(type: "TEXT", nullable: false),
                    atualizado_em = table.Column<string>(type: "TEXT", nullable: false),
                    excluido_em = table.Column<string>(type: "TEXT", nullable: true),
                    versao = table.Column<long>(type: "INTEGER", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_itens_troca", x => x.id);
                    table.CheckConstraint("ck_itens_troca_destino", "destino in ('estoque','avaria')");
                    table.CheckConstraint("ck_itens_troca_id_uuid", "length(id) = 36");
                    table.CheckConstraint("ck_itens_troca_quantidade", "quantidade > 0");
                    table.CheckConstraint("ck_itens_troca_valores", "valor_unitario >= 0 and valor_total >= 0");
                    table.ForeignKey(
                        name: "fk_itens_troca_troca_id",
                        column: x => x.troca_id,
                        principalTable: "trocas",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "uq_itens_troca_sequencia",
                table: "itens_troca",
                columns: new[] { "troca_id", "sequencia" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_movimentos_vale_evento_id",
                table: "movimentos_vale",
                column: "evento_id");

            migrationBuilder.CreateIndex(
                name: "ix_movimentos_vale_vale_id",
                table: "movimentos_vale",
                column: "vale_id");

            migrationBuilder.CreateIndex(
                name: "uq_movimentos_vale_pagamento",
                table: "movimentos_vale",
                columns: new[] { "pagamento_venda_id", "tipo" },
                unique: true,
                filter: "pagamento_venda_id is not null");

            migrationBuilder.CreateIndex(
                name: "ix_trocas_sessao_caixa_id",
                table: "trocas",
                column: "sessao_caixa_id");

            migrationBuilder.CreateIndex(
                name: "ix_trocas_venda_origem_id",
                table: "trocas",
                column: "venda_origem_id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "alteracoes_adiadas");

            migrationBuilder.DropTable(
                name: "itens_troca");

            migrationBuilder.DropTable(
                name: "movimentos_vale");

            migrationBuilder.DropTable(
                name: "vales_tentativas");

            migrationBuilder.DropTable(
                name: "trocas");
        }
    }
}
