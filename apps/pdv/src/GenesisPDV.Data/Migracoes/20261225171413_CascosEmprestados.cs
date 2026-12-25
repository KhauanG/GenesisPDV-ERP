using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B40 (README › decisão 129): só local, sem volta de cursor. Cria <c>cascos_emprestados_venda</c> (MD
    /// 4.4.16), os cascos emprestados em comodato num item cheio da venda (um por item cheio; o item nulo na venda
    /// reidratada da nuvem), com o valor de referência do termo e o saldo até o qual o supervisor liberou. Não sobe como
    /// tabela: vira os <c>emprestados</c> do bloco <c>vasilhames</c> do <c>venda.finalizada</c> v3. Nenhum dado existente
    /// muda (a tabela nasce vazia; as vendas de antes nunca tiveram empréstimo).
    /// </summary>
    public partial class CascosEmprestados : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "cascos_emprestados_venda",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    venda_id = table.Column<string>(type: "TEXT", nullable: false),
                    item_venda_id = table.Column<string>(type: "TEXT", nullable: true),
                    produto_vasilhame_id = table.Column<string>(type: "TEXT", nullable: false),
                    quantidade = table.Column<int>(type: "INTEGER", nullable: false),
                    valor_referencia = table.Column<long>(type: "INTEGER", nullable: false),
                    saldo_liberado_ate = table.Column<int>(type: "INTEGER", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_cascos_emprestados_venda", x => x.id);
                    table.CheckConstraint("ck_cascos_emprestados_venda_id_uuid", "length(id) = 36");
                    table.CheckConstraint("ck_cascos_emprestados_venda_quantidade", "quantidade between 1 and 9999");
                    table.CheckConstraint("ck_cascos_emprestados_venda_saldo_liberado", "saldo_liberado_ate is null or saldo_liberado_ate >= 0");
                    table.CheckConstraint("ck_cascos_emprestados_venda_valor", "valor_referencia >= 0");
                    table.ForeignKey(
                        name: "fk_cascos_emprestados_venda_venda_id",
                        column: x => x.venda_id,
                        principalTable: "vendas",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });

            migrationBuilder.CreateIndex(
                name: "ix_cascos_emprestados_venda_venda_id",
                table: "cascos_emprestados_venda",
                column: "venda_id");

            migrationBuilder.CreateIndex(
                name: "uq_cascos_emprestados_venda_item_venda_id",
                table: "cascos_emprestados_venda",
                column: "item_venda_id",
                unique: true,
                filter: "item_venda_id is not null");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "cascos_emprestados_venda");
        }
    }
}
