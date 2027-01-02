using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace GenesisPDV.Data.Migracoes
{
    /// <summary>
    /// Fase 4, F4-B21 (README da API › decisão 331; MD 3.5.5): o espelho <c>parcelas_credito_pessoas</c> ganha o início do
    /// período dos juros, os juros já pagos nele e a multa já paga (a D309), que o recebimento de crediário no caixa (PDV
    /// 16.13, F4-B28) usa para não cobrar de novo os juros e a multa da parcela que já teve baixa parcial. Só colunas: o
    /// caixa ainda não as lê, e a nuvem as calcula das baixas no F4-B22.
    /// </summary>
    public partial class CreditoParcelas : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "inicio_juros",
                table: "parcelas_credito_pessoas",
                type: "TEXT",
                nullable: true);

            migrationBuilder.AddColumn<long>(
                name: "juros_pagos_periodo",
                table: "parcelas_credito_pessoas",
                type: "INTEGER",
                nullable: false,
                defaultValue: 0L);

            migrationBuilder.AddColumn<long>(
                name: "multa_paga",
                table: "parcelas_credito_pessoas",
                type: "INTEGER",
                nullable: false,
                defaultValue: 0L);

            // A API com as colunas vai para a produção antes deste PDV, e o anterior descarta a coluna desconhecida sem
            // travar o cursor (SYNC 17.4.2): a parcela que ele já tem não ganha versão nova só pela coluna nova. O cursor
            // do `pessoas` volta a 0 e a versão local das parcelas também, senão a mesma versão da nuvem, agora com os
            // valores, seria ignorada (`excluded.versao > versao`), como a `LogotipoLoja` fez com a loja. Nada local é
            // apagado e a venda segue; a carga inicial continua concluída.
            migrationBuilder.Sql("update parcelas_credito_pessoas set versao = 0;");
            migrationBuilder.Sql("update estado_sincronizacao set cursor = 0 where fluxo = 'pessoas';");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "inicio_juros",
                table: "parcelas_credito_pessoas");

            migrationBuilder.DropColumn(
                name: "juros_pagos_periodo",
                table: "parcelas_credito_pessoas");

            migrationBuilder.DropColumn(
                name: "multa_paga",
                table: "parcelas_credito_pessoas");
        }
    }
}
