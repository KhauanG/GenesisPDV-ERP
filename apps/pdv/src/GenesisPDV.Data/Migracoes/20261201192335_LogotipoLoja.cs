using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 3, F3-B25 (README › decisão 112; SYNC 6.12): o logotipo da loja no cupom. O espelho <c>lojas</c> ganha os
    /// campos calculados <c>logotipo_url</c>/<c>logotipo_sha256</c> (a variante <c>cupom_mono</c>). Vai na mesma release
    /// 0.14.0 da <c>FaseTres</c> (as duas rodam juntas na atualização, antes de qualquer pull): na prática a volta do
    /// cursor do <c>configuracao</c> continua uma só.
    /// </summary>
    public partial class LogotipoLoja : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "logotipo_sha256",
                table: "lojas",
                type: "TEXT",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "logotipo_url",
                table: "lojas",
                type: "TEXT",
                nullable: true);

            // A API com os campos vai para a produção antes deste PDV, e o anterior descarta a coluna desconhecida sem
            // travar o cursor (SYNC 17.4.2): a linha da loja que ele já tem não ganha versão nova só pelo campo novo. O
            // cursor do `configuracao` volta a 0 e a versão local da loja também, senão a mesma versão da nuvem, agora com
            // o logotipo, seria ignorada (`excluded.versao > versao`), como a `FaseDois` fez com as marcas. O fluxo é
            // pequeno, nada local é apagado e a venda segue; a carga inicial continua concluída.
            migrationBuilder.Sql("update lojas set versao = 0;");
            migrationBuilder.Sql("update estado_sincronizacao set cursor = 0 where fluxo = 'configuracao';");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "logotipo_sha256",
                table: "lojas");

            migrationBuilder.DropColumn(
                name: "logotipo_url",
                table: "lojas");
        }
    }
}
