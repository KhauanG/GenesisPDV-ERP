using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B63 (README › decisão 140; PDV 24.1): só local, sem volta de cursor e fora do <c>Esquema.g.cs</c>. Cria
    /// <c>vendas_orcamento_locais</c> (o orçamento importado na venda: o código, a parcela do desconto no total e a base) e
    /// <c>itens_venda_orcamento_locais</c> (cada linha que veio do orçamento: o orçamento e o item de onde veio, a
    /// quantidade, o preço e o desconto dele, as quantidades do orçamento inteiro por produto e por grupo e a parte do
    /// desconto do orçamento). Nenhuma coluna nova em <c>vendas</c> nem em <c>itens_venda</c>.
    /// </summary>
    public partial class OrcamentosCaixa : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "itens_venda_orcamento_locais",
                columns: table => new
                {
                    item_venda_id = table.Column<string>(type: "TEXT", nullable: false),
                    venda_id = table.Column<string>(type: "TEXT", nullable: false),
                    orcamento_id = table.Column<string>(type: "TEXT", nullable: false),
                    item_orcamento_id = table.Column<string>(type: "TEXT", nullable: false),
                    quantidade = table.Column<long>(type: "INTEGER", nullable: false),
                    preco_unitario = table.Column<long>(type: "INTEGER", nullable: false),
                    desconto_item = table.Column<long>(type: "INTEGER", nullable: false),
                    valor_total = table.Column<long>(type: "INTEGER", nullable: false),
                    mantem_preco = table.Column<bool>(type: "INTEGER", nullable: false),
                    desconto_item_orcamento = table.Column<long>(type: "INTEGER", nullable: false),
                    quantidade_produto_orcamento = table.Column<long>(type: "INTEGER", nullable: true),
                    quantidade_grupo_orcamento = table.Column<long>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_itens_venda_orcamento_locais", x => x.item_venda_id);
                    table.CheckConstraint("ck_itens_venda_orcamento_locais_desconto", "desconto_item >= 0 and desconto_item_orcamento >= 0");
                    table.CheckConstraint("ck_itens_venda_orcamento_locais_mantem_preco", "mantem_preco in (0,1)");
                    table.CheckConstraint("ck_itens_venda_orcamento_locais_quantidade", "quantidade > 0");
                    table.CheckConstraint("ck_itens_venda_orcamento_locais_quantidades_orcamento", "(quantidade_produto_orcamento is null or quantidade_produto_orcamento > 0) and (quantidade_grupo_orcamento is null or quantidade_grupo_orcamento > 0)");
                    table.ForeignKey(
                        name: "fk_itens_venda_orcamento_locais_item_venda_id",
                        column: x => x.item_venda_id,
                        principalTable: "itens_venda",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                    table.ForeignKey(
                        name: "fk_itens_venda_orcamento_locais_venda_id",
                        column: x => x.venda_id,
                        principalTable: "vendas",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateTable(
                name: "vendas_orcamento_locais",
                columns: table => new
                {
                    venda_id = table.Column<string>(type: "TEXT", nullable: false),
                    orcamento_id = table.Column<string>(type: "TEXT", nullable: false),
                    codigo = table.Column<string>(type: "TEXT", nullable: false),
                    desconto_valor = table.Column<long>(type: "INTEGER", nullable: false),
                    base_valor_total = table.Column<long>(type: "INTEGER", nullable: false),
                    vencido = table.Column<bool>(type: "INTEGER", nullable: false),
                    desconto_orcamento = table.Column<long>(type: "INTEGER", nullable: false),
                    registrado_em = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_vendas_orcamento_locais", x => x.venda_id);
                    table.CheckConstraint("ck_vendas_orcamento_locais_desconto", "desconto_valor >= 0 and base_valor_total >= 0 and desconto_orcamento >= 0");
                    table.CheckConstraint("ck_vendas_orcamento_locais_vencido", "vencido in (0,1)");
                    table.ForeignKey(
                        name: "fk_vendas_orcamento_locais_venda_id",
                        column: x => x.venda_id,
                        principalTable: "vendas",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_itens_venda_orcamento_locais_venda_id",
                table: "itens_venda_orcamento_locais",
                column: "venda_id");

            migrationBuilder.CreateIndex(
                name: "ix_vendas_orcamento_locais_orcamento_id",
                table: "vendas_orcamento_locais",
                column: "orcamento_id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "itens_venda_orcamento_locais");

            migrationBuilder.DropTable(
                name: "vendas_orcamento_locais");
        }
    }
}
