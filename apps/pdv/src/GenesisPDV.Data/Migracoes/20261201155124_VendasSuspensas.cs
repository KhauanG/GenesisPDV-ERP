using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B23 (README › decisão 110): só local, sem volta de cursor. Cria <c>vendas_suspensas_locais</c>, quando e
    /// por quem a venda foi suspensa (PDV 22.3). Não sobe nem desce, e nenhum dado existente muda (a tabela nasce vazia; o
    /// status <c>suspensa</c> já estava no <c>ck_vendas_status</c> desde a migração inicial).
    /// </summary>
    public partial class VendasSuspensas : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "vendas_suspensas_locais",
                columns: table => new
                {
                    venda_id = table.Column<string>(type: "TEXT", nullable: false),
                    suspensa_em = table.Column<string>(type: "TEXT", nullable: false),
                    suspensa_por_id = table.Column<string>(type: "TEXT", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_vendas_suspensas_locais", x => x.venda_id);
                    table.ForeignKey(
                        name: "fk_vendas_suspensas_locais_venda_id",
                        column: x => x.venda_id,
                        principalTable: "vendas",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Cascade);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "vendas_suspensas_locais");
        }
    }
}
