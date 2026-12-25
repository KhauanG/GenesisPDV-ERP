using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B38 (README › decisão 129): só local, sem volta de cursor. Cria <c>pessoas_locais</c> (MD 4.4.9), o cliente
    /// do cadastro rápido do caixa (F5 › Ins, PDV 14.3), com o <c>nascimento</c>, o status <c>pendente</c>/<c>incorporada</c>
    /// e o <c>pessoa_id_final</c> do resultado do push, o <c>no_espelho_em</c> (a pessoa definitiva já chegou ao espelho: a
    /// linha sai da busca de vez) e o documento único (<c>uq_pessoas_locais_cpf_cnpj</c>). Não desce: sobe pelo
    /// <c>pessoa.criada_no_caixa</c>. Nenhum dado existente muda (a tabela nasce vazia).
    /// </summary>
    public partial class PessoasLocais : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "pessoas_locais",
                columns: table => new
                {
                    id = table.Column<string>(type: "TEXT", nullable: false),
                    tipo = table.Column<string>(type: "TEXT", nullable: false),
                    nome = table.Column<string>(type: "TEXT", maxLength: 60, nullable: false),
                    cpf_cnpj = table.Column<string>(type: "TEXT", nullable: true),
                    ddd = table.Column<string>(type: "TEXT", nullable: true),
                    telefone = table.Column<string>(type: "TEXT", nullable: true),
                    email = table.Column<string>(type: "TEXT", nullable: true),
                    nascimento = table.Column<string>(type: "TEXT", nullable: true),
                    endereco = table.Column<string>(type: "TEXT", nullable: true),
                    criado_em = table.Column<string>(type: "TEXT", nullable: false),
                    criado_por_id = table.Column<string>(type: "TEXT", nullable: false),
                    status = table.Column<string>(type: "TEXT", nullable: false),
                    pessoa_id_final = table.Column<string>(type: "TEXT", nullable: true),
                    no_espelho_em = table.Column<string>(type: "TEXT", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_pessoas_locais", x => x.id);
                    table.CheckConstraint("ck_pessoas_locais_endereco", "endereco is null or json_valid(endereco)");
                    table.CheckConstraint("ck_pessoas_locais_id_uuid", "length(id) = 36");
                    table.CheckConstraint("ck_pessoas_locais_incorporada", "status = 'pendente' or pessoa_id_final is not null");
                    table.CheckConstraint("ck_pessoas_locais_status", "status in ('pendente','incorporada')");
                    table.CheckConstraint("ck_pessoas_locais_tipo", "tipo in ('PF','PJ')");
                });

            migrationBuilder.CreateIndex(
                name: "uq_pessoas_locais_cpf_cnpj",
                table: "pessoas_locais",
                column: "cpf_cnpj",
                unique: true,
                filter: "cpf_cnpj is not null");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "pessoas_locais");
        }
    }
}
